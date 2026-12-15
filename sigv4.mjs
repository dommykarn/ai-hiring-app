// Minimal AWS Signature V4 signer (no SDK, since npm is unavailable here).
import crypto from 'node:crypto';
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');

export function awsCredentialsPresent() {
  const k = process.env.AWS_ACCESS_KEY_ID;
  return !!k && k !== 'proxy-injected' && !!process.env.AWS_SECRET_ACCESS_KEY;
}

// Returns the headers to send. `canonicalUri` is the already-encoded canonical path for the service.
export function sign({ service, region, host, canonicalUri = '/', body, headers = {}, method = 'POST' }) {
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), host, 'x-amz-date': amzDate };
  if (process.env.AWS_SESSION_TOKEN) h['x-amz-security-token'] = process.env.AWS_SESSION_TOKEN;
  const names = Object.keys(h).sort();
  const canonical = [method, canonicalUri, '', names.map((n) => `${n}:${h[n]}\n`).join(''), names.join(';'), sha256(body)].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  let k = hmac('AWS4' + process.env.AWS_SECRET_ACCESS_KEY, date);
  for (const p of [region, service, 'aws4_request']) k = hmac(k, p);
  const sig = crypto.createHmac('sha256', k).update(toSign).digest('hex');
  h.authorization = `AWS4-HMAC-SHA256 Credential=${process.env.AWS_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`;
  delete h.host; // fetch sets Host itself
  return h;
}
