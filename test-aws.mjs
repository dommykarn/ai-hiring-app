// Runs the app against in-memory stand-ins for DynamoDB and S3 and checks every request is SigV4-signed:  node test-aws.mjs
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const items = new Map(), objects = new Map(), seen = [];
const fake = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks); seen.push({ url: req.url, auth: req.headers.authorization, hash: req.headers['x-amz-content-sha256'] });
    const target = req.headers['x-amz-target']?.split('.')[1];
    if (!target) { // S3 (path style): /bucket/key
      if (req.method === 'PUT') { objects.set(req.url, body); res.writeHead(200); return res.end(); }
      const o = objects.get(req.url); if (!o) { res.writeHead(404); return res.end(); } res.writeHead(200); return res.end(o);
    }
    const p = JSON.parse(body), key = (k) => `${k.pk.S}|${k.sk.S}`; let out = {};
    if (target === 'PutItem') {
      if (p.ConditionExpression && items.has(key(p.Item))) { res.writeHead(400); return res.end(JSON.stringify({ __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'exists' })); }
      items.set(key(p.Item), p.Item);
    } else if (target === 'GetItem') { const i = items.get(key(p.Key)); out = i ? { Item: i } : {}; }
    else if (target === 'Query') out = { Items: [...items.values()].filter((i) => i.pk.S === p.ExpressionAttributeValues[':pk'].S) };
    res.writeHead(200, { 'content-type': 'application/x-amz-json-1.0' }); res.end(JSON.stringify(out));
  });
});
await new Promise((r) => fake.listen(0, r));
const ep = `http://localhost:${fake.address().port}`;
Object.assign(process.env, { MOCK_LLM: '1', DYNAMODB_TABLE: 'hiring', DYNAMODB_ENDPOINT: ep, S3_BUCKET: 'resumes-bkt', S3_ENDPOINT: ep, AWS_ACCESS_KEY_ID: 'AKIATEST', AWS_SECRET_ACCESS_KEY: 'secret',
  AWS_REGION: 'ap-southeast-1', SESSION_SECRET: 's', UPLOAD_DIR: await fs.mkdtemp(path.join(os.tmpdir(), 'unused-')) });
const { server } = await import('./server.mjs');
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
let cookie = '';
const call = async (p, m = 'GET', b, raw) => { const r = await fetch(base + p, { method: m, headers: { ...(b ? { 'content-type': 'application/json' } : {}), cookie }, body: b && JSON.stringify(b) });
  cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie; return raw ? { status: r.status, buf: Buffer.from(await r.arrayBuffer()) } : { status: r.status, data: await r.json() }; };
let r = await call('/api/status'); assert.equal(r.data.storage, 'dynamodb'); assert.equal(r.data.files, 's3');
await call('/api/hr/register', 'POST', { companyName: 'Acme', name: 'Ann', email: 'ann@acme.test', password: 'correct-horse-battery' });
assert.equal((await call('/api/hr/register', 'POST', { companyName: 'X', name: 'Ann', email: 'ann@acme.test', password: 'correct-horse-battery' })).status, 409, 'conditional put blocks duplicate email');
const job = (await call('/api/hr/jobs', 'POST', { title: 'Cloud Eng', description: 'AWS Python Linux skills needed' })).data;
r = await call(`/api/public/jobs/${job.id}/apply`, 'POST', { name: 'Cand', email: 'c@x.test', fileName: 'cv.pdf', fileBase64: Buffer.from('%PDF-1.4 fake').toString('base64'), resumeText: 'Bachelor. 3 years AWS and Python on Linux.' });
assert.equal(r.status, 201); const code = r.data.trackingCode;
for (let i = 0; i < 50; i++) { const rows = (await call(`/api/hr/jobs/${job.id}/applications`)).data; if (rows[0]?.processing.state === 'done') break; await new Promise((x) => setTimeout(x, 50)); }
r = await call(`/api/hr/jobs/${job.id}/applications`); assert.equal(r.data[0].processing.state, 'done'); assert.ok(r.data[0].score.score > 0);
r = await call(`/api/hr/applications/${code}/resume`, 'GET', undefined, true); assert.equal(r.status, 200); assert.equal(r.buf.toString(), '%PDF-1.4 fake', 'file round-trips through S3');
assert.ok([...objects.keys()].some((k) => k.startsWith(`/resumes-bkt/resumes/${code}/`)), 'object stored under bucket/resumes/<code>/');
assert.ok(seen.every((s) => /^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/ap-southeast-1\/(dynamodb|s3)\/aws4_request/.test(s.auth)), 'all requests SigV4-signed');
assert.ok(seen.filter((s) => !s.url.includes('/hiring') && s.hash).every((s) => /^[0-9a-f]{64}$/.test(s.hash)), 'S3 requests carry x-amz-content-sha256');
server.close(); fake.close(); console.log('aws tests passed');
