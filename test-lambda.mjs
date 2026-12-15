// Lambda wiring tests: node test-lambda.mjs
// Drives lambda.web with function URL events (payload 2.0) and lambda.pipeline with the async-invoke payload,
// against a local stand-in for the Lambda Invoke API. Storage stays local (no AWS account needed).
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import http from 'node:http';
import assert from 'node:assert/strict';

// stand-in for POST /2015-03-31/functions/<name>/invocations
const invokes = [];
let invokeStatus = 202;
const fake = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => { invokes.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) }); res.writeHead(invokeStatus, { 'content-type': 'application/json' }); res.end(invokeStatus === 202 ? '' : '{"message":"Rate exceeded"}'); });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hire-lambda-'));
Object.assign(process.env, {
  MOCK_LLM: '1', STORE_FILE: path.join(tmp, 'store.json'), UPLOAD_DIR: path.join(tmp, 'up'), SESSION_SECRET: 'test-secret-test-secret-test-secret',
  PIPELINE_FUNCTION: 'hiring-PipelineFunction-ABC123', LAMBDA_ENDPOINT: `http://127.0.0.1:${fake.address().port}`,
  AWS_REGION: 'ap-southeast-1', AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'secret', TRUST_PROXY: '1', COOKIE_SECURE: '1', MAX_UPLOAD_BYTES: '4000000',
});
const { web, pipeline } = await import('./lambda.mjs');

// a function URL event, as Lambda delivers it
function event(method, rawPath, { json, cookies, ip = '203.0.113.7', headers = {} } = {}) {
  const [p, q = ''] = rawPath.split('?');
  const body = json === undefined ? undefined : Buffer.from(JSON.stringify(json)).toString('base64');
  return {
    version: '2.0', rawPath: p, rawQueryString: q, cookies,
    headers: { host: 'abc.lambda-url.ap-southeast-1.on.aws', 'x-forwarded-for': '6.6.6.6', ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    requestContext: { http: { method, path: p, sourceIp: ip } },
    body, isBase64Encoded: body !== undefined,
  };
}
const call = async (...a) => {
  const r = await web(event(...a));
  const buf = Buffer.from(r.body, 'base64');
  return { ...r, buf, data: (r.headers['content-type'] || '').includes('json') ? JSON.parse(buf.toString()) : null };
};

// static SPA and API status
let r = await call('GET', '/');
assert.equal(r.statusCode, 200); assert.match(r.headers['content-type'], /text\/html/); assert.match(r.buf.toString(), /<html/i);
assert.ok(r.headers['content-security-policy'], 'security headers pass through');
r = await call('GET', '/api/status?x=1');
assert.equal(r.data.maxUploadBytes, 4_000_000, 'upload limit sized for the 6 MB function URL limit');

// HR register -> Set-Cookie comes back in the cookies array (not headers) and is Secure
r = await call('POST', '/api/hr/register', { json: { companyName: 'Acme', name: 'Ann', email: 'ann@acme.test', password: 'correct-horse-battery' } });
assert.equal(r.statusCode, 201); assert.equal(r.cookies.length, 1); assert.match(r.cookies[0], /; Secure/); assert.ok(!('set-cookie' in r.headers));
const sid = r.cookies[0].split(';')[0];
r = await call('GET', '/api/hr/jobs'); assert.equal(r.statusCode, 401, 'no cookie, no access');
r = await call('POST', '/api/hr/jobs', { cookies: [sid], json: { title: 'Cloud Engineer', description: 'AWS Lambda, DynamoDB, Python, Linux.', idealResume: 'B.Eng, 3 years AWS Lambda DynamoDB Python Linux IAM S3', filters: { minYearsExperience: 2 } } });
assert.equal(r.statusCode, 201); const job = r.data;

// apply -> one async invoke of the pipeline function, signed, with only the application id
r = await call('POST', `/api/public/jobs/${job.id}/apply`, { json: { name: 'Strong', email: 'strong@x.test', resumeText: 'Bachelor of Engineering. 5 years building AWS Lambda and DynamoDB services in Python on Linux with IAM and S3.' } });
assert.equal(r.statusCode, 201); const code = r.data.trackingCode;
assert.equal(invokes.length, 1);
assert.equal(invokes[0].url, '/2015-03-31/functions/hiring-PipelineFunction-ABC123/invocations');
assert.equal(invokes[0].headers['x-amz-invocation-type'], 'Event');
assert.match(invokes[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/ap-southeast-1\/lambda\/aws4_request/);
assert.deepEqual(invokes[0].body, { applicationId: code });

// nothing ran in the web function itself
let rows = (await call('GET', `/api/hr/jobs/${job.id}/applications`, { cookies: [sid] })).data;
assert.equal(rows[0].processing.state, 'pending');

// the pipeline Lambda does the AI steps
await pipeline(invokes[0].body);
rows = (await call('GET', `/api/hr/jobs/${job.id}/applications`, { cookies: [sid] })).data;
assert.equal(rows[0].processing.state, 'done'); assert.ok(rows[0].score.score > 0); assert.equal(rows[0].rank, 1);
await assert.rejects(pipeline({}), /applicationId missing/);

// resume download is binary-safe through base64
r = await call('GET', `/api/hr/applications/${code}/resume`, { cookies: [sid] });
assert.equal(r.statusCode, 200); assert.match(r.buf.toString(), /^Bachelor of Engineering/);

// the size error names the real limit
r = await call('POST', `/api/public/jobs/${job.id}/apply`, { json: { name: 'Big', email: 'big@x.test', fileBase64: Buffer.alloc(4_000_001, 65).toString('base64') } });
assert.equal(r.statusCode, 413); assert.match(r.data.error, /to 4 MB/);

// invoke failure -> application marked as error so HR can press Reprocess
invokeStatus = 429;
r = await call('POST', `/api/public/jobs/${job.id}/apply`, { json: { name: 'Second', email: 'second@x.test', resumeText: 'Bachelor of Science, 3 years Python and Linux administration work.' } });
assert.equal(r.statusCode, 201, 'the candidate still gets a tracking code');
rows = (await call('GET', `/api/hr/jobs/${job.id}/applications`, { cookies: [sid] })).data;
assert.equal(rows.find((x) => x.candidate.name === 'Second').processing.state, 'error');
invokeStatus = 202;
r = await call('POST', `/api/hr/applications/${r.data.trackingCode}/reprocess`, { cookies: [sid] });
assert.equal(r.statusCode, 202); assert.equal(invokes.length, 3);

// rate limits use the real client IP from the function URL, not the spoofable header or the adapter's 127.0.0.1
const status = (ip) => call('POST', '/api/public/status', { ip, json: { trackingCode: 'AAAAAAAAAA', email: 'n@x.test' } });
for (let i = 0; i < 20; i++) assert.notEqual((await status('198.51.100.1')).statusCode, 429);
assert.equal((await status('198.51.100.1')).statusCode, 429, 'same client is limited');
assert.notEqual((await status('198.51.100.2')).statusCode, 429, 'other clients are not');

fake.close();
console.log('lambda tests passed');
process.exit(0); // the in-Lambda http server keeps the event loop alive
