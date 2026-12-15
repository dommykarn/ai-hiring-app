// AWS Lambda entry points (see aws/template.yaml).
//   web:      Lambda function URL -> the same Node http server that runs locally (server.mjs), unchanged.
//   pipeline: one application -> processApplication (summarize -> score -> filters). The web Lambda invokes it asynchronously.
//
// The web adapter starts server.mjs on a private port inside the Lambda once per cold start and forwards each function URL
// event to it with fetch. This keeps a single code path for local runs and AWS, with no web framework or adapter layer.
import { server } from './server.mjs';
import { processApplication } from './pipeline.mjs';

let origin;
const ready = () => (origin ??= new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
}));

// headers fetch must set itself, or that only make sense on the outside connection
const SKIP_IN = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'expect', 'upgrade', 'x-forwarded-for']);
const SKIP_OUT = new Set(['connection', 'content-length', 'transfer-encoding', 'keep-alive', 'date', 'set-cookie']);

// Function URL events use the API Gateway HTTP API payload format 2.0.
export async function web(event) {
  const base = await ready();
  const http = event.requestContext?.http || {};
  const method = http.method || 'GET';
  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers || {})) if (!SKIP_IN.has(k.toLowerCase())) headers.set(k, v);
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '));
  headers.set('x-forwarded-for', http.sourceIp || ''); // replaces any client-sent value; server.mjs trusts it only with TRUST_PROXY=1
  const body = event.body && !['GET', 'HEAD'].includes(method) ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8') : undefined;
  const url = base + (event.rawPath || '/') + (event.rawQueryString ? `?${event.rawQueryString}` : '');

  const r = await fetch(url, { method, headers, body, redirect: 'manual' });
  const out = {};
  r.headers.forEach((v, k) => { if (!SKIP_OUT.has(k)) out[k] = v; });
  return { statusCode: r.status, headers: out, cookies: r.headers.getSetCookie(), body: Buffer.from(await r.arrayBuffer()).toString('base64'), isBase64Encoded: true };
}

export async function pipeline(event) {
  const id = event?.applicationId;
  if (typeof id !== 'string' || !id) throw new Error('applicationId missing');
  await processApplication(id); // records its own errors on the application; HR sees them and can press Reprocess
}
