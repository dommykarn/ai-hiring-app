// End-to-end tests in mock-LLM mode: node test.mjs
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hire-'));
Object.assign(process.env, { MOCK_LLM: '1', STORE_FILE: path.join(tmp, 'store.json'), UPLOAD_DIR: path.join(tmp, 'up'), SESSION_SECRET: 'test-secret' });
const { server } = await import('./server.mjs');
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;

function jar() { let cookie = ''; return async (p, method = 'GET', body, raw) => {
  const r = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  if (raw) return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), headers: r.headers };
  return { status: r.status, data: await r.json().catch(() => null) };
}; }
const anon = jar(), hrA = jar(), hrB = jar();
const wait = async (fn) => { for (let i = 0; i < 50; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timeout'); };

function makeDocx(lines) { // minimal .docx (zip with one deflated entry)
  const xml = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${lines.map((l) => `<w:p><w:r><w:t>${l}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
  const name = Buffer.from('word/document.xml'), raw = Buffer.from(xml), def = zlib.deflateRawSync(raw), crc = zlib.crc32(raw);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(def.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const off = lh.length + name.length + def.length, cdLen = cd.length + name.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cdLen, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([lh, name, def, cd, name, end]);
}

// --- experience from date ranges (keyword fallback) ---
const { yearsFromRanges, applyFilters } = await import('./logic.mjs');
const ref = new Date('2026-10-26');
assert.equal(yearsFromRanges('Backend Developer, Acme  Jan 2021 - Mar 2024\nCloud Engineer, Beta  Apr 2024 - present\nB.Eng. Computer Engineering 2016 - 2020', ref).years, 5.7, 'adds roles, skips education');
assert.equal(yearsFromRanges('Dev 2020-2023\nFreelance 2021-2022', ref).years, 3, 'overlaps count once');
assert.ok(yearsFromRanges('นักพัฒนา 2564 - ปัจจุบัน', ref).years > 5, 'Buddhist Era years and ปัจจุบัน');
assert.equal(applyFilters({ minYearsExperience: 3 }, { yearsExperience: null }).review[0], 'Experience not stated');

// --- HR side: registration, login, tenant isolation ---
let r = await hrA('/api/hr/jobs'); assert.equal(r.status, 401, 'HR endpoints need login');
r = await hrA('/api/hr/register', 'POST', { companyName: 'Acme', name: 'Ann', email: 'ann@acme.test', password: 'short' }); assert.equal(r.status, 400);
r = await hrA('/api/hr/register', 'POST', { companyName: 'Acme', name: 'Ann', email: 'ann@acme.test', password: 'correct-horse-battery' }); assert.equal(r.status, 201);
r = await hrA('/api/hr/register', 'POST', { companyName: 'Dup', name: 'Ann2', email: 'ANN@acme.test', password: 'correct-horse-battery' }); assert.equal(r.status, 409, 'duplicate email');
r = await hrB('/api/hr/register', 'POST', { companyName: 'Other Co', name: 'Bob', email: 'bob@other.test', password: 'another-long-password' }); assert.equal(r.status, 201);
r = await anon('/api/hr/login', 'POST', { email: 'ann@acme.test', password: 'wrong-password-123' }); assert.equal(r.status, 401);
r = await anon('/api/hr/login', 'POST', { email: 'ann@acme.test', password: 'correct-horse-battery' }); assert.equal(r.status, 200);

r = await hrA('/api/hr/jobs', 'POST', { title: 'Cloud Engineer', description: 'Needs AWS Lambda, DynamoDB, Python and Linux skills.', idealResume: 'Bachelor in computer engineering, 3 years AWS Lambda DynamoDB Python Linux IAM S3',
  filters: { minYearsExperience: 2, minDegree: 'bachelor' } });
assert.equal(r.status, 201); const job = r.data;
r = await hrA('/api/hr/jobs', 'POST', { title: 'x', description: 'y', filters: { minDegree: 'wizard' } }); assert.equal(r.status, 400, 'bad filter rejected');
// per-job score weights
assert.equal(job.weights, null, 'no weights sent = default weights');
r = await hrA('/api/hr/jobs', 'POST', { title: 'x', description: 'y', weights: { skills: 50, experience: 30, education: 10, extras: 5 } }); assert.equal(r.status, 400, 'weights must add up to 100');
r = await hrA('/api/hr/jobs', 'POST', { title: 'x', description: 'y', weights: { skills: 50.5, experience: 29.5, education: 10, extras: 10 } }); assert.equal(r.status, 400, 'weights must be whole numbers');
r = await hrA('/api/hr/jobs/' + job.id, 'PATCH', { weights: { skills: 25, experience: 25, education: 25, extras: 25 } }); assert.deepEqual(r.data.weights, { skills: 25, experience: 25, education: 25, extras: 25 }, 'HR can change weights later');
r = await hrA('/api/hr/jobs/' + job.id, 'PATCH', { weights: null }); assert.equal(r.data.weights, null, 'back to the default weights');
// per-job languages: summary language for the AI, resume language only as a note for candidates
assert.equal(job.summaryLanguage, null, 'no language sent = same as the resume');
r = await hrA('/api/hr/jobs', 'POST', { title: 'x', description: 'y', summaryLanguage: 'fr' }); assert.equal(r.status, 400, 'unknown summary language');
r = await hrA('/api/hr/jobs', 'POST', { title: 'x', description: 'y', resumeLanguage: 'toString' }); assert.equal(r.status, 400, 'only own keys count as languages');
r = await hrA('/api/hr/jobs/' + job.id, 'PATCH', { summaryLanguage: 'th', resumeLanguage: 'en' }); assert.equal(r.data.summaryLanguage, 'th');
r = await anon('/api/public/jobs/' + job.id); assert.equal(r.data.resumeLanguage, 'en', 'candidates see the resume language note'); assert.equal(r.data.summaryLanguage, undefined, 'summary setting stays HR-only');
r = await hrA('/api/hr/jobs/' + job.id, 'PATCH', { summaryLanguage: null, resumeLanguage: '' }); assert.equal(r.data.summaryLanguage, null); assert.equal(r.data.resumeLanguage, null);
{
  const { rescore, secondLook, combineBreakdown } = await import('./logic.mjs');
  const b = (s, e, ed, x) => ({ skills: { score: s }, experience: { score: e }, education: { score: ed }, extras: { score: x } });
  assert.equal(combineBreakdown(b(8, 7, 9, 8)), 78, 'default 40/35/10/15');
  const re = rescore({ score: 78, breakdown: b(8, 7, 9, 8) }, { skills: 25, experience: 25, education: 25, extras: 25 });
  assert.equal(re.score, 80); assert.equal(re.breakdown.education.weight, 25, 'rescored with the job weights');
  assert.equal(rescore({ score: 55, breakdown: null }, { skills: 100, experience: 0, education: 0, extras: 0 }).score, 55, 'keyword scores without a breakdown stay as they are');
  const out = { passed: false, reasons: ['Degree'], review: [] };
  assert.equal(secondLook({ score: 85, breakdown: b(9, 9, 4, 8) }, out), true, '3 of 4 strong, 70+, filtered out');
  assert.equal(secondLook({ score: 85, breakdown: b(9, 9, 4, 8) }, { passed: true, reasons: [], review: [] }), false, 'passed candidates stay ranked');
  assert.equal(secondLook({ score: 69, breakdown: b(9, 9, 4, 8) }, out), false, 'below 70');
  assert.equal(secondLook({ score: 90, breakdown: b(9, 9, 9, 9) }, out), false, 'all 4 strong is not "1 did not pass"');
  assert.equal(secondLook({ score: 72, breakdown: b(9, 9, 4, 5) }, out), false, 'two weak criteria');
  assert.equal(secondLook({ score: 85, breakdown: b(9, 9, 4, 8) }, { passed: false, reasons: ['Degree', 'Age'], review: [] }), false, 'two failed filters');
}

// --- candidate side ---
r = await anon('/api/public/jobs'); assert.equal(r.data.length, 1); assert.equal(r.data[0].company, 'Acme');
assert.ok(!('idealResume' in r.data[0]) && !('filters' in r.data[0]), 'candidates must not see ideal resume or filters');
const apply = (name, email, extra) => anon(`/api/public/jobs/${job.id}/apply`, 'POST', { name, email, ...extra });
r = await apply('Strong', 'strong@x.test', { resumeText: 'Bachelor of Engineering. 5 years building AWS Lambda and DynamoDB services in Python on Linux with IAM and S3.' });
assert.equal(r.status, 201); const strong = r.data.trackingCode; assert.match(strong, /^[A-Z2-9]{10}$/);
r = await apply('Weak', 'weak@x.test', { resumeText: 'Painter with 1 year experience in a gallery. High school graduate.' }); const weak = r.data.trackingCode;
r = await apply('Docx', 'docx@x.test', { fileName: 'cv.docx', fileBase64: makeDocx(['Master of Science', '4 years AWS Lambda DynamoDB Python Linux']).toString('base64') }); assert.equal(r.status, 201); const docx = r.data.trackingCode;
r = await apply('Strong again', 'STRONG@x.test', { resumeText: 'another long enough resume text here' }); assert.equal(r.status, 409, 'duplicate application');
r = await apply('Bad', 'not-an-email', { resumeText: 'long enough text long enough' }); assert.equal(r.status, 400);
r = await apply('Empty', 'e@x.test', { resumeText: 'hi' }); assert.equal(r.status, 400);
r = await apply('Big', 'big@x.test', { fileBase64: Buffer.alloc(5_000_001, 65).toString('base64') }); assert.equal(r.status, 413);
const job2 = (await hrA('/api/hr/jobs', 'POST', { title: 'Second job', description: 'Anything' })).data;
r = await anon(`/api/public/jobs/${job2.id}/apply`, 'POST', { name: 'Impostor', email: 'strong@x.test', resumeText: 'another long enough resume text here' }); assert.equal(r.status, 201, 'same email may apply to another job'); await hrA(`/api/hr/jobs/${job2.id}`, 'PATCH', { status: 'closed' });

// --- pipeline results, ranking, filters ---
const rows = await wait(async () => { const x = (await hrA(`/api/hr/jobs/${job.id}/applications`)).data; return x.length === 3 && x.every((a) => a.processing.state === 'done') && x; });
const by = (n) => rows.find((x) => x.candidate.name === n);
assert.ok(by('Strong') && !by('Impostor'), 'a later application with the same email does not rename the candidate');
assert.ok(by('Strong').score.score > by('Weak').score.score);
assert.equal(by('Strong').summary.highestDegree, 'bachelor'); assert.equal(by('Strong').summary.yearsExperience, 5);
assert.equal(by('Docx').summary.highestDegree, 'master', 'docx text was extracted');
assert.equal(by('Weak').filter.passed, false, 'weak fails experience/degree filter'); assert.equal(by('Weak').rank, null);
assert.deepEqual(rows.filter((x) => x.rank).map((x) => x.candidate.name).sort(), ['Docx', 'Strong']);
assert.equal(Math.min(...rows.filter((x) => x.rank).map((x) => x.rank)), 1);
{ const d = (await hrA('/api/hr/jobs')).data.find((j) => j.id === job.id);
  assert.deepEqual(d.counts, { toReview: 3, working: 0, failed: 0, secondLook: 0 }, 'dashboard counts what needs attention'); }

// --- status tracking (candidate) ---
r = await hrA(`/api/hr/applications/${strong}`, 'PATCH', { status: 'shortlisted' }); assert.equal(r.data.status, 'shortlisted');
r = await hrA(`/api/hr/applications/${strong}`, 'PATCH', { status: 'hacked' }); assert.equal(r.status, 400);
r = await anon('/api/public/status', 'POST', { trackingCode: strong.toLowerCase(), email: 'strong@x.test' }); assert.equal(r.data.status, 'shortlisted'); assert.equal(r.data.jobTitle, 'Cloud Engineer');
assert.ok(!('score' in r.data), 'candidate never sees the AI score');
r = await anon('/api/public/status', 'POST', { trackingCode: strong, email: 'weak@x.test' }); assert.equal(r.status, 404, 'code + matching email required');

// --- notes, resume download ---
r = await hrA(`/api/hr/applications/${strong}/notes`, 'POST', { text: 'Strong AWS background, call on Monday.' }); assert.equal(r.status, 201);
r = await hrA(`/api/hr/applications/${strong}`); assert.equal(r.data.notes.length, 1); assert.ok(r.data.resumeText.includes('Lambda'));
r = await hrA(`/api/hr/applications/${docx}/resume`, 'GET', undefined, true); assert.equal(r.status, 200); assert.equal(r.buf[0], 0x50); assert.match(r.headers.get('content-disposition'), /attachment/);

// --- tenant isolation (other company must not see or touch anything) ---
r = await hrB('/api/hr/jobs'); assert.equal(r.data.length, 0);
for (const [m, p, b] of [['GET', `/api/hr/jobs/${job.id}/applications`], ['PATCH', `/api/hr/jobs/${job.id}`, { status: 'closed' }], ['GET', `/api/hr/applications/${strong}`],
  ['PATCH', `/api/hr/applications/${strong}`, { status: 'rejected' }], ['POST', `/api/hr/applications/${strong}/notes`, { text: 'x' }], ['GET', `/api/hr/applications/${strong}/resume`]]) {
  r = await hrB(p, m, b); assert.equal(r.status, 404, `${m} ${p} must be 404 for another company`);
}

// --- security basics ---
r = await fetch(`${base}/api/hr/jobs`, { method: 'POST', headers: { 'content-type': 'text/plain', cookie: 'sid=x' }, body: '{}' }); assert.ok([401, 415].includes(r.status));
r = await fetch(`${base}/api/hr/login`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }); assert.equal(r.status, 415, 'writes need application/json');
r = await jar()(`/api/hr/jobs`); assert.equal(r.status, 401, 'no cookie, no access');
const forged = await fetch(`${base}/api/hr/jobs`, { headers: { cookie: 'sid=' + Buffer.from(JSON.stringify({ uid: 'x', cid: 'x', exp: Date.now() + 1e9 })).toString('base64url') + '.AAAA' } }); assert.equal(forged.status, 401, 'forged session rejected');
assert.equal((await fetch(base + '/')).status, 200);
assert.equal((await fetch(base + '/app.js')).headers.get('cache-control'), 'no-cache', 'browsers re-check the page script after a deploy');
assert.equal((await fetch(base + '/..%2fserver.mjs')).status, 403);
assert.equal((await fetch(base + '/data/store.json')).status, 404, 'data dir is not served');

// --- closing a job hides it ---
r = await hrA(`/api/hr/jobs/${job.id}`, 'PATCH', { status: 'closed' }); assert.equal(r.data.status, 'closed');
r = await anon('/api/public/jobs'); assert.equal(r.data.length, 0);
r = await apply('Late', 'late@x.test', { resumeText: 'long enough resume text for this' }); assert.equal(r.status, 404);

server.close(); await fs.rm(tmp, { recursive: true, force: true }); console.log('all tests passed');
