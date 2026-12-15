// In-browser stand-in for server.mjs so the real UI can run as a static page. Same routes, same mock LLM logic, data lives in memory.
(() => {
    const STATUSES = ['submitted', 'in_review', 'shortlisted', 'interview', 'rejected', 'hired'];
  const db = { companies: [], users: [], jobs: [], candidates: [], resumes: [], apps: [] };
  let session = null, seq = 1;
  const id = () => 'id' + seq++ + Math.random().toString(36).slice(2, 8);
  class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const now = () => new Date().toISOString();

  // ---- AI step: the demo has no API key and cannot call LangChain from a web page, so it always uses the keyword fallback.
  // The real app (server.mjs + llm.mjs) reads and scores resumes with Gemini or ChatGPT through LangChain. ----
  let queue = Promise.resolve();
  function process(app) {
    app.processing = { state: 'pending' };
    queue = queue.then(() => {
      const job = db.jobs.find((j) => j.id === app.jobId), r = db.resumes.find((x) => x.id === app.resumeId), c = db.candidates.find((x) => x.id === app.candidateId);
      const s = mockSummarize(job, r.text), sc = mockScore(job, anonymize(s, c?.name)), model = 'keyword fallback (demo)';
      app.summaryData = { ...s, model, createdAt: now() }; app.scoreData = { ...sc, model, createdAt: now() };
      app.filter = applyFilters(job.filters, s); app.processing = { state: 'done' };
    }).catch(() => { app.processing = { state: 'error', message: 'AI step failed' }; });
  }

  // ---- helpers ----
  const str = (v, max, f, req = true) => { if (v == null || v === '') { if (req) throw new HttpError(400, `${f} is required`); return ''; } if (typeof v !== 'string') throw new HttpError(400, `${f} must be text`); if (v.length > max) throw new HttpError(400, `${f} is too long (max ${max})`); if (req && !v.trim()) throw new HttpError(400, `${f} is required`); return v.trim(); };
  const optNum = (v, f, lo, hi) => { if (v == null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `${f} must be a number between ${lo} and ${hi}`); return n; };
  const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
  const parseFilters = (f = {}) => { const minDegree = f.minDegree || null; if (minDegree && !DEGREES.includes(minDegree)) throw new HttpError(400, 'invalid minDegree'); const o = { minYearsExperience: optNum(f.minYearsExperience, 'minYearsExperience', 0, 60), minDegree, ageMin: optNum(f.ageMin, 'ageMin', 14, 90), ageMax: optNum(f.ageMax, 'ageMax', 14, 90) }; if (o.ageMin != null && o.ageMax != null && o.ageMin > o.ageMax) throw new HttpError(400, 'ageMin must be <= ageMax'); return o; };
  const code = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from({ length: 10 }, () => A[Math.floor(Math.random() * A.length)]).join(''); };
  const needHr = () => { if (!session) throw new HttpError(401, 'Please log in'); return session; };
  const ownJob = (jid) => { const j = db.jobs.find((x) => x.id === jid); if (!j || j.companyId !== needHr().companyId) throw new HttpError(404, 'Job not found'); return j; };
  const ownApp = (aid) => { const a = db.apps.find((x) => x.id === aid), j = a && db.jobs.find((x) => x.id === a.jobId); if (!a || !j || j.companyId !== needHr().companyId) throw new HttpError(404, 'Application not found'); return a; };
  const coName = (cid) => db.companies.find((c) => c.id === cid)?.name || '';

  function handle(method, p, b) {
    const key = `${method} /${p.map((x, i) => (i === 2 ? ':id' : x)).join('/')}`;
    switch (key) {
      case 'GET /status': return [200, { mode: 'demo', modelId: 'keyword fallback (demo)', storage: 'in this browser tab', files: 'not stored in demo', statuses: STATUSES, degrees: DEGREES }];
      case 'GET /public/jobs': return [200, db.jobs.filter((j) => j.status === 'open').map((j) => ({ id: j.id, title: j.title, description: j.description, company: coName(j.companyId) }))];
      case 'GET /public/jobs/:id': { const j = db.jobs.find((x) => x.id === p[2]); if (!j || j.status !== 'open') throw new HttpError(404, 'Job not found'); return [200, { id: j.id, title: j.title, description: j.description, resumeLanguage: j.resumeLanguage || null, company: coName(j.companyId) }]; }
      case 'POST /public/jobs/:id/apply': {
        const job = db.jobs.find((x) => x.id === p[2]); if (!job || job.status !== 'open') throw new HttpError(404, 'Job not found');
        const name = str(b.name, 200, 'name'), email = str(b.email, 254, 'email').toLowerCase(); if (!EMAIL.test(email)) throw new HttpError(400, 'email is not valid');
        let text = str(b.resumeText, 60000, 'resumeText', false);
        if (b.fileBase64) {
          if (/\.docx$/i.test(b.fileName || '')) throw new HttpError(400, 'The demo cannot read .docx files. Paste the text, or upload a PDF or TXT. The real server reads .docx.');
          if (!/\.pdf$/i.test(b.fileName || '')) { try { text = new TextDecoder().decode(Uint8Array.from(atob(b.fileBase64), (c) => c.charCodeAt(0))).slice(0, 60000); } catch { /* keep pasted text */ } }
        }
        if (text.length < 20) throw new HttpError(400, 'No readable text found in the resume. Please paste the text instead.');
        let cand = db.candidates.find((c) => c.email === email); if (!cand) db.candidates.push((cand = { id: id(), email, name }));
        if (db.apps.some((a) => a.jobId === job.id && a.candidateId === cand.id)) throw new HttpError(409, 'You have already applied to this job. Use "Check status" with your tracking code.');
        const r = { id: id(), text }; db.resumes.push(r);
        const app = { id: code(), jobId: job.id, candidateId: cand.id, resumeId: r.id, status: 'submitted', notes: [], createdAt: now(), updatedAt: now() }; db.apps.push(app); process(app);
        return [201, { trackingCode: app.id }];
      }
      case 'POST /public/status': {
        const a = db.apps.find((x) => x.id === str(b.trackingCode, 20, 'trackingCode').toUpperCase()), c = a && db.candidates.find((x) => x.id === a.candidateId);
        if (!a || c.email !== str(b.email, 254, 'email').toLowerCase()) throw new HttpError(404, 'No application found for that code and email');
        const j = db.jobs.find((x) => x.id === a.jobId); return [200, { jobTitle: j.title, company: coName(j.companyId), status: a.status, appliedAt: a.createdAt, updatedAt: a.updatedAt }];
      }
      case 'POST /hr/register': {
        const email = str(b.email, 254, 'email').toLowerCase(), pw = str(b.password, 200, 'password'); if (!EMAIL.test(email)) throw new HttpError(400, 'email is not valid'); if (pw.length < 10) throw new HttpError(400, 'password must be at least 10 characters');
        if (db.users.some((u) => u.email === email)) throw new HttpError(409, 'That email is already registered');
        const co = { id: id(), name: str(b.companyName, 200, 'companyName') }; db.companies.push(co);
        const u = { id: id(), companyId: co.id, name: str(b.name, 200, 'name'), email, pw }; db.users.push(u); session = u; return [201, { name: u.name, company: co.name }];
      }
      case 'POST /hr/login': { const u = db.users.find((x) => x.email === String(b.email || '').toLowerCase()); if (!u || u.pw !== b.password) throw new HttpError(401, 'Wrong email or password'); session = u; return [200, { name: u.name, company: coName(u.companyId) }]; }
      case 'POST /hr/logout': session = null; return [200, { ok: true }];
      case 'GET /hr/me': return [200, session ? { name: session.name, email: session.email, company: coName(session.companyId) } : { loggedIn: false }];
      case 'GET /hr/jobs': return [200, db.jobs.filter((j) => j.companyId === needHr().companyId).map((j) => ({ ...j, applicants: db.apps.filter((a) => a.jobId === j.id).length })).reverse()];
      case 'POST /hr/jobs': { const s = needHr(), j = { id: id(), companyId: s.companyId, title: str(b.title, 200, 'title'), description: str(b.description, 10000, 'description'), idealResume: str(b.idealResume, 10000, 'idealResume', false), filters: parseFilters(b.filters), weights: b.weights || null, summaryLanguage: b.summaryLanguage || null, resumeLanguage: b.resumeLanguage || null, status: 'open', createdAt: now(), updatedAt: now() }; db.jobs.push(j); return [201, j]; }
      case 'PATCH /hr/jobs/:id': { const j = ownJob(p[2]); if (b.status !== undefined) { if (!['open', 'closed'].includes(b.status)) throw new HttpError(400, 'invalid status'); j.status = b.status; } for (const k of ['weights', 'summaryLanguage', 'resumeLanguage']) if (b[k] !== undefined) j[k] = b[k] || null; return [200, j]; }
      case 'GET /hr/jobs/:id/applications': {
        const job = ownJob(p[2]);
        const rows = db.apps.filter((a) => a.jobId === job.id).map((a) => { const c = db.candidates.find((x) => x.id === a.candidateId);
          return { id: a.id, status: a.status, createdAt: a.createdAt, processing: a.processing, filter: a.filter || null, notes: a.notes.length, candidate: { name: c.name, email: c.email }, summary: a.summaryData || null, score: a.scoreData || null, rank: null }; });
        rows.filter((r) => r.score && r.filter?.passed).sort((x, y) => y.score.score - x.score.score).forEach((r, i) => (r.rank = i + 1));
        rows.sort((x, y) => (x.rank ?? 1e9) - (y.rank ?? 1e9) || y.createdAt.localeCompare(x.createdAt)); return [200, rows];
      }
      case 'GET /hr/applications/:id': { const a = ownApp(p[2]); return [200, { id: a.id, notes: a.notes, resumeText: db.resumes.find((r) => r.id === a.resumeId)?.text || '', hasFile: false }]; }
      case 'PATCH /hr/applications/:id': { const a = ownApp(p[2]); if (!STATUSES.includes(b.status)) throw new HttpError(400, 'invalid status'); a.status = b.status; a.updatedAt = now(); return [200, { status: a.status }]; }
      case 'POST /hr/applications/:id/notes': { const a = ownApp(p[2]); a.notes.push({ by: session.name, at: now(), text: str(b.text, 2000, 'text') }); return [201, { notes: a.notes }]; }
      case 'POST /hr/applications/:id/reprocess': { process(ownApp(p[2])); return [202, { ok: true }]; }
      default: throw new HttpError(404, 'Not found');
    }
  }

  // ---- example data (clearly fictional) ----
  const co = { id: id(), name: 'Example Co., Ltd.' }; db.companies.push(co);
  db.users.push({ id: id(), companyId: co.id, name: 'Demo HR', email: 'demo@example.com', pw: 'demo-password-1' });
  const job = { id: id(), companyId: co.id, title: 'Junior Cloud Engineer', status: 'open', createdAt: now(), updatedAt: now(),
    description: 'Help us run web applications on AWS.\nYou will work with Lambda, S3, DynamoDB and IAM, write Python, and use Linux every day.\nBachelor degree in computer engineering or similar, 1+ years of hands-on experience.',
    idealResume: 'Bachelor in computer engineering. 2 years building AWS projects with Lambda, S3, DynamoDB, IAM, Python and Linux.', filters: { minYearsExperience: 1, minDegree: 'bachelor', ageMin: null, ageMax: null } };
  db.jobs.push(job);
  [['Example Applicant A', 'a@example.com', 'Bachelor of Engineering in computer engineering. 3 years building AWS projects: Lambda, S3, DynamoDB, IAM, written in Python and run on Linux.'],
   ['Example Applicant B', 'b@example.com', 'Bachelor of Science in Computer Science, 2017 - 2021.\nWeb Developer, Foo Co. (Mar 2022 - present): built Python services deployed on Linux servers, moving file storage to AWS S3 and running small jobs on Lambda.'],
   ['Example Applicant C', 'c@example.com', 'Diploma in graphic design. 1 year at a design studio. Photoshop, Illustrator and Figma.'],
   ['Example Applicant D', 'd@example.com', 'Master of Engineering. 4 years of cloud work: AWS Lambda, DynamoDB, S3, IAM, Python, Linux and Docker.']].forEach(([name, email, text], i) => {
    const c = { id: id(), name, email }, r = { id: id(), text }; db.candidates.push(c); db.resumes.push(r);
    const a = { id: 'EXAMPLE' + (i + 1) + 'XX', jobId: job.id, candidateId: c.id, resumeId: r.id, status: 'submitted', notes: [], createdAt: now(), updatedAt: now() }; db.apps.push(a); process(a);
  });
  db.apps[3].status = 'shortlisted';

  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    if (!String(url).startsWith('/api/')) return realFetch(url, opts);
    await new Promise((r) => setTimeout(r, 60));
    try {
      const u = new URL(url, 'http://x'); const [status, body] = handle((opts.method || 'GET').toUpperCase(), u.pathname.split('/').filter(Boolean).slice(1), opts.body ? JSON.parse(opts.body) : {});
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    } catch (e) { return new Response(JSON.stringify({ error: e.message }), { status: e.code || 500, headers: { 'content-type': 'application/json' } }); }
  };
})();
