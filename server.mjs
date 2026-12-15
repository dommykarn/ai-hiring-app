import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as db from './db.mjs';
import { modelInfo, DEGREES } from './llm.mjs';
import { SCORE_WEIGHTS, LANGUAGES, rescore, secondLook } from './logic.mjs';
import { processApplication } from './pipeline.mjs';
import { saveFile, loadFile, safeName, fileBackend } from './files.mjs';
import { invokeAsync } from './invoke.mjs';
import { docxToText } from './docx.mjs';
import { loadWithLangChain } from './loaders.mjs';
import { hashPassword, verifyPassword, DUMMY_HASH, makeSession, readSession, sessionCookie, clearCookie, rateLimited } from './auth.mjs';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(import.meta.dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
// On Lambda the function URL caps a request at 6 MB, and the file arrives base64-encoded (x1.37), so the template sets 4 MB
const MAX_JSON = 100_000, MAX_UPLOAD = Number(process.env.MAX_UPLOAD_BYTES || 5_000_000);
export const STATUSES = ['submitted', 'in_review', 'shortlisted', 'interview', 'rejected', 'hired'];
const SEC = {
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; worker-src blob: https://cdnjs.cloudflare.com; connect-src 'self' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
};

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const send = (res, code, obj, extra = {}) => { res.writeHead(code, { ...SEC, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(obj)); };

function readJson(req, limit = MAX_JSON) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) return Promise.reject(new HttpError(415, 'Content-Type must be application/json'));
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
    req.on('error', reject);
  });
}
const str = (v, max, field, required = true) => {
  if (v == null || v === '') { if (required) throw new HttpError(400, `${field} is required`); return ''; }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text`);
  if (v.length > max) throw new HttpError(400, `${field} is too long (max ${max})`);
  if (required && !v.trim()) throw new HttpError(400, `${field} is required`);
  return v.trim();
};
const optNum = (v, field, min, max) => {
  if (v == null || v === '') return null;
  const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${field} must be a number between ${min} and ${max}`);
  return n;
};
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const normEmail = (e) => str(e, 254, 'email').toLowerCase();
const emailId = (e) => crypto.createHash('sha256').update(e).digest('hex').slice(0, 32);
// Start the AI pipeline. Locally it runs in the background of this process. On AWS (PIPELINE_FUNCTION set) it is handed to the
// pipeline Lambda as an async invoke, and awaited, because a Lambda is frozen as soon as it returns its response.
async function kick(id) {
  if (!process.env.PIPELINE_FUNCTION) { processApplication(id).catch((e) => console.error('pipeline crashed', e)); return; }
  try { await invokeAsync(process.env.PIPELINE_FUNCTION, { applicationId: id }); }
  catch (e) {
    console.error('could not start pipeline for', id, e.message);
    const app = await db.get('applications', id);
    if (app) await db.put('applications', { ...app, processing: { state: 'error', message: 'AI screening could not start. Use Reprocess.' } });
  }
}
// Behind the Lambda function URL every request comes from the adapter on 127.0.0.1; it passes the real client IP in x-forwarded-for
const ip = (req) => (process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
const limit = (req, name, max, ms) => { if (rateLimited(`${name}:${ip(req)}`, max, ms)) throw new HttpError(429, 'Too many requests, please try again later'); };
const trackingCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(crypto.randomBytes(10), (b) => A[b % A.length]).join(''); };

// Per-job score weights: whole numbers 0-100 for each criterion, adding up to 100. null = the default weights.
function parseWeights(w) {
  if (w == null || w === '') return null;
  if (typeof w !== 'object') throw new HttpError(400, 'weights must be an object');
  const out = {};
  for (const k of Object.keys(SCORE_WEIGHTS)) {
    const n = Number(w[k]);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new HttpError(400, `weight for ${k} must be a whole number from 0 to 100`);
    out[k] = n;
  }
  if (Object.values(out).reduce((a, b) => a + b, 0) !== 100) throw new HttpError(400, 'weights must add up to 100');
  return out;
}
const lang = (v, field) => { if (v == null || v === '') return null; if (!Object.hasOwn(LANGUAGES, v)) throw new HttpError(400, `${field} must be one of: ${Object.keys(LANGUAGES).join(', ')}`); return v; };
function parseFilters(f = {}) {
  if (typeof f !== 'object' || f === null) throw new HttpError(400, 'filters must be an object');
  const minDegree = f.minDegree || null;
  if (minDegree && !DEGREES.includes(minDegree)) throw new HttpError(400, 'invalid minDegree');
  const out = { minYearsExperience: optNum(f.minYearsExperience, 'minYearsExperience', 0, 60), minDegree, ageMin: optNum(f.ageMin, 'ageMin', 14, 90), ageMax: optNum(f.ageMax, 'ageMax', 14, 90) };
  if (out.ageMin != null && out.ageMax != null && out.ageMin > out.ageMax) throw new HttpError(400, 'ageMin must be <= ageMax');
  return out;
}

// ---------------- auth helpers ----------------
function requireHr(req) {
  const s = readSession(req);
  if (!s) throw new HttpError(401, 'Please log in');
  return s;
}
async function ownJob(s, jid) {
  const job = await db.get('jobs', jid);
  if (!job || job.companyId !== s.cid) throw new HttpError(404, 'Job not found'); // 404, not 403: do not reveal other companies' ids
  return job;
}
async function ownApplication(s, aid) {
  const app = await db.get('applications', aid);
  const job = app && (await db.get('jobs', app.jobId));
  if (!app || !job || job.companyId !== s.cid) throw new HttpError(404, 'Application not found');
  return { app, job };
}

// ---------------- routes ----------------
async function api(req, res, url) {
  const p = url.pathname.split('/').filter(Boolean).slice(1), m = req.method;
  const key = `${m} /${p.map((x, i) => (i === 2 ? ':id' : x)).join('/')}`;

  if (key === 'GET /status') return send(res, 200, { ...modelInfo(), storage: db.backend, files: fileBackend, statuses: STATUSES, degrees: DEGREES, maxUploadBytes: MAX_UPLOAD, scoreWeights: SCORE_WEIGHTS });

  // ----- candidate side -----
  if (key === 'GET /public/jobs') {
    const [jobs, companies] = [await db.where('jobs', (j) => j.status === 'open'), await db.list('companies')];
    return send(res, 200, jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((j) => ({ id: j.id, title: j.title, description: j.description, company: companies.find((c) => c.id === j.companyId)?.name || '' })));
  }
  if (key === 'GET /public/jobs/:id') {
    const j = await db.get('jobs', p[2]);
    if (!j || j.status !== 'open') throw new HttpError(404, 'Job not found');
    return send(res, 200, { id: j.id, title: j.title, description: j.description, resumeLanguage: j.resumeLanguage || null, company: (await db.get('companies', j.companyId))?.name || '' });
  }
  if (key === 'POST /public/jobs/:id/apply') {
    limit(req, 'apply', 10, 3600_000);
    const job = await db.get('jobs', p[2]);
    if (!job || job.status !== 'open') throw new HttpError(404, 'Job not found');
    const b = await readJson(req, Math.ceil(MAX_UPLOAD * 1.4) + 100_000);
    const name = str(b.name, 200, 'name'), email = normEmail(b.email);
    if (!EMAIL.test(email)) throw new HttpError(400, 'email is not valid');
    let text = str(b.resumeText, 60000, 'resumeText', false), buf, ext = 'txt', ctype = 'text/plain';
    if (b.fileBase64) {
      buf = Buffer.from(String(b.fileBase64), 'base64');
      if (!buf.length || buf.length > MAX_UPLOAD) throw new HttpError(413, `File must be 1 byte to ${MAX_UPLOAD / 1e6} MB`);
      if (buf.subarray(0, 4).toString() === '%PDF') {
        ext = 'pdf'; ctype = 'application/pdf';
        text = ((await loadWithLangChain(buf, 'pdf')) || text).slice(0, 60000); // LangChain PDFLoader if installed, else the text the browser extracted (pdf.js)
      } else if (buf[0] === 0x50 && buf[1] === 0x4b) {
        ext = 'docx'; ctype = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        try { text = ((await loadWithLangChain(buf, 'docx')) || docxToText(buf)).slice(0, 60000); } catch { throw new HttpError(400, 'Could not read this .docx file'); }
      } else { text = buf.toString('utf8').slice(0, 60000); }
    } else buf = Buffer.from(text);
    if (text.length < 20) throw new HttpError(400, 'No readable text found in the resume. Please paste the text instead.');
    const cid = emailId(email), existing = await db.where('applications', (a) => a.jobId === job.id && a.candidateId === cid);
    if (existing.length) throw new HttpError(409, 'You have already applied to this job. Use "Check status" with your tracking code.');
    const code = trackingCode(), rid = db.newId();
    // emails are not verified, so a later application must not rename this person on other companies' lists
    if (!(await db.get('candidates', cid))) await db.put('candidates', { id: cid, name, email, createdAt: new Date().toISOString() });
    const fileKey = `resumes/${code}/${safeName(b.fileName || 'resume').replace(/\.(pdf|docx|txt)$/i, '')}.${ext}`;
    await saveFile(fileKey, buf, ctype);
    await db.put('resumes', { id: rid, candidateId: cid, fileKey, contentType: ctype, text, uploadedAt: new Date().toISOString() });
    const now = new Date().toISOString();
    await db.put('applications', { id: code, jobId: job.id, candidateId: cid, resumeId: rid, status: 'submitted', notes: [], processing: { state: 'pending' }, createdAt: now, updatedAt: now });
    await kick(code); // the AI runs in the background (or in the pipeline Lambda); the candidate does not wait for it
    return send(res, 201, { trackingCode: code });
  }
  if (key === 'POST /public/status') {
    limit(req, 'status', 20, 600_000);
    const b = await readJson(req), code = str(b.trackingCode, 20, 'trackingCode').toUpperCase(), email = normEmail(b.email);
    const app = await db.get('applications', code);
    const cand = app && (await db.get('candidates', app.candidateId));
    if (!app || cand?.email !== email) throw new HttpError(404, 'No application found for that code and email');
    const job = await db.get('jobs', app.jobId);
    return send(res, 200, { jobTitle: job?.title, company: (await db.get('companies', job?.companyId))?.name || '', status: app.status, appliedAt: app.createdAt, updatedAt: app.updatedAt });
  }

  // ----- HR auth -----
  if (key === 'POST /hr/register') {
    if (process.env.ALLOW_REGISTER === '0') throw new HttpError(403, 'Registration is disabled');
    limit(req, 'register', 5, 3600_000);
    const b = await readJson(req), email = normEmail(b.email), pw = str(b.password, 200, 'password');
    if (!EMAIL.test(email)) throw new HttpError(400, 'email is not valid');
    if (pw.length < 10) throw new HttpError(400, 'password must be at least 10 characters');
    const company = { id: db.newId(), name: str(b.companyName, 200, 'companyName'), createdAt: new Date().toISOString() };
    const user = { id: emailId(email), companyId: company.id, name: str(b.name, 200, 'name'), email, passwordHash: hashPassword(pw), createdAt: company.createdAt };
    if (!(await db.putIfAbsent('hr_users', user))) throw new HttpError(409, 'That email is already registered');
    await db.put('companies', company);
    return send(res, 201, { name: user.name, company: company.name }, { 'set-cookie': sessionCookie(makeSession(user)) });
  }
  if (key === 'POST /hr/login') {
    limit(req, 'login', 10, 600_000);
    const b = await readJson(req), email = normEmail(b.email), pw = str(b.password, 200, 'password');
    const user = await db.get('hr_users', emailId(email));
    const ok = verifyPassword(pw, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password');
    return send(res, 200, { name: user.name, company: (await db.get('companies', user.companyId))?.name }, { 'set-cookie': sessionCookie(makeSession(user)) });
  }
  if (key === 'POST /hr/logout') return send(res, 200, { ok: true }, { 'set-cookie': clearCookie() });
  if (key === 'GET /hr/me') {
    const s = readSession(req), u = s && (await db.get('hr_users', s.uid));
    if (!u) return send(res, 200, { loggedIn: false }); // not an error: the page asks this on every load
    return send(res, 200, { name: u.name, email: u.email, company: (await db.get('companies', u.companyId))?.name });
  }

  // ----- HR: jobs -----
  if (key === 'GET /hr/jobs') {
    const s = requireHr(req), jobs = await db.where('jobs', (j) => j.companyId === s.cid);
    const [apps, scores] = await Promise.all([db.list('applications'), db.list('scores')]), score = new Map(scores.map((x) => [x.id, x]));
    return send(res, 200, jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((j) => {
      const mine = apps.filter((a) => a.jobId === j.id), n = (fn) => mine.filter(fn).length;
      return { ...j, applicants: mine.length, counts: { toReview: n((a) => a.status === 'submitted' && a.processing?.state === 'done'), working: n((a) => a.processing?.state === 'pending'),
        failed: n((a) => a.processing?.state === 'error'), secondLook: n((a) => secondLook(rescore(score.get(a.id), j.weights || SCORE_WEIGHTS), a.filter)) } };
    }));
  }
  if (key === 'POST /hr/jobs') {
    const s = requireHr(req), b = await readJson(req), now = new Date().toISOString();
    const job = { id: db.newId(), companyId: s.cid, title: str(b.title, 200, 'title'), description: str(b.description, 10000, 'description'),
      idealResume: str(b.idealResume, 10000, 'idealResume', false), filters: parseFilters(b.filters), weights: parseWeights(b.weights),
      summaryLanguage: lang(b.summaryLanguage, 'summaryLanguage'), resumeLanguage: lang(b.resumeLanguage, 'resumeLanguage'), status: 'open', createdAt: now, updatedAt: now };
    return send(res, 201, await db.put('jobs', job));
  }
  if (key === 'PATCH /hr/jobs/:id') {
    const s = requireHr(req), job = await ownJob(s, p[2]), b = await readJson(req);
    if (b.status !== undefined) { if (!['open', 'closed'].includes(b.status)) throw new HttpError(400, 'invalid status'); job.status = b.status; }
    if (b.title !== undefined) job.title = str(b.title, 200, 'title');
    if (b.description !== undefined) job.description = str(b.description, 10000, 'description');
    if (b.idealResume !== undefined) job.idealResume = str(b.idealResume, 10000, 'idealResume', false);
    if (b.filters !== undefined) job.filters = parseFilters(b.filters);
    if (b.weights !== undefined) job.weights = parseWeights(b.weights);
    if (b.summaryLanguage !== undefined) job.summaryLanguage = lang(b.summaryLanguage, 'summaryLanguage');
    if (b.resumeLanguage !== undefined) job.resumeLanguage = lang(b.resumeLanguage, 'resumeLanguage');
    job.updatedAt = new Date().toISOString();
    return send(res, 200, await db.put('jobs', job));
  }

  // ----- HR: applications -----
  if (key === 'GET /hr/jobs/:id/applications') {
    const s = requireHr(req), job = await ownJob(s, p[2]);
    const [apps, cands, sums, scores] = await Promise.all([db.where('applications', (a) => a.jobId === job.id), db.list('candidates'), db.list('summaries'), db.list('scores')]);
    const rows = apps.map((a) => {
      const c = cands.find((x) => x.id === a.candidateId), sm = sums.find((x) => x.id === a.id), sc = rescore(scores.find((x) => x.id === a.id), job.weights || SCORE_WEIGHTS);
      return { id: a.id, status: a.status, createdAt: a.createdAt, processing: a.processing, filter: a.filter || null, notes: a.notes?.length || 0,
        candidate: { name: c?.name, email: c?.email }, summary: sm || null, score: sc || null, rank: null, secondLook: secondLook(sc, a.filter) };
    });
    rows.filter((r) => r.score && r.filter?.passed).sort((a, b) => b.score.score - a.score.score).forEach((r, i) => (r.rank = i + 1));
    rows.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || b.createdAt.localeCompare(a.createdAt));
    return send(res, 200, rows);
  }
  if (key === 'GET /hr/applications/:id') {
    const s = requireHr(req), { app } = await ownApplication(s, p[2]);
    const resume = await db.get('resumes', app.resumeId);
    return send(res, 200, { id: app.id, notes: app.notes || [], resumeText: resume?.text || '', hasFile: !!resume?.fileKey, fileType: resume?.contentType });
  }
  if (key === 'PATCH /hr/applications/:id') {
    const s = requireHr(req), { app } = await ownApplication(s, p[2]), b = await readJson(req);
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'invalid status');
    app.status = b.status; app.updatedAt = new Date().toISOString();
    await db.put('applications', app); return send(res, 200, { status: app.status });
  }
  if (key === 'POST /hr/applications/:id/notes') {
    const s = requireHr(req), { app } = await ownApplication(s, p[2]), b = await readJson(req);
    const user = await db.get('hr_users', s.uid);
    (app.notes ??= []).push({ by: user?.name || 'HR', at: new Date().toISOString(), text: str(b.text, 2000, 'text') });
    await db.put('applications', app); return send(res, 201, { notes: app.notes });
  }
  if (key === 'POST /hr/applications/:id/reprocess') {
    const s = requireHr(req), { app } = await ownApplication(s, p[2]);
    await db.put('applications', { ...app, processing: { state: 'pending' } });
    await kick(app.id); return send(res, 202, { ok: true });
  }
  if (key === 'GET /hr/applications/:id/resume') {
    const s = requireHr(req), { app } = await ownApplication(s, p[2]);
    const r = await db.get('resumes', app.resumeId);
    if (!r?.fileKey) throw new HttpError(404, 'No file');
    const data = await loadFile(r.fileKey), cand = await db.get('candidates', app.candidateId);
    const fn = safeName(cand?.name || 'resume') + '.' + r.fileKey.split('.').pop();
    res.writeHead(200, { ...SEC, 'content-type': r.contentType, 'content-disposition': `attachment; filename="${fn}"`, 'cache-control': 'no-store' });
    return res.end(data);
  }
  throw new HttpError(404, 'Not found');
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { ...SEC, 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }); // no-cache: browsers re-check, so a deploy shows at once
    res.end(data);
  } catch { res.writeHead(404, SEC); res.end('Not found'); }
}

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else { let p; try { p = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad address'); } await serveStatic(res, p); }
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.code, { error: e.message });
    console.error(e); send(res, 500, { error: 'Internal error' });
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { // pathToFileURL: works on Windows and with non-ASCII paths
  server.listen(PORT, HOST, () => console.log(`AI hiring app: http://${HOST}:${PORT}  (LLM: ${modelInfo().mode}, storage: ${db.backend}, files: ${fileBackend})`));
}
