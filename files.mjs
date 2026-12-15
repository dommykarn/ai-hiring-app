// Resume file storage: Amazon S3 when S3_BUCKET is set, otherwise data/uploads on local disk.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { sign } from './sigv4.mjs';

const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';
const BUCKET = process.env.S3_BUCKET;
const S3_ENDPOINT = process.env.S3_ENDPOINT; // optional test double / local S3
const DIR = process.env.UPLOAD_DIR || path.join(import.meta.dirname, 'data', 'uploads');
export const fileBackend = BUCKET ? 's3' : 'local';

export const safeName = (n) => String(n || 'resume').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'resume';
const encKey = (k) => k.split('/').map(encodeURIComponent).join('/');
function s3(method, key, body = Buffer.alloc(0), contentType) {
  const host = S3_ENDPOINT ? new URL(S3_ENDPOINT).host : `${BUCKET}.s3.${REGION}.amazonaws.com`;
  const base = S3_ENDPOINT ? `${S3_ENDPOINT}/${BUCKET}` : `https://${host}`;
  const canonicalUri = S3_ENDPOINT ? `/${BUCKET}/${encKey(key)}` : `/${encKey(key)}`;
  const headers = sign({ service: 's3', region: REGION, host, method, canonicalUri, body,
    headers: { 'x-amz-content-sha256': crypto.createHash('sha256').update(body).digest('hex'), ...(contentType ? { 'content-type': contentType } : {}) } });
  return fetch(`${base}/${encKey(key)}`, { method, headers, body: method === 'PUT' ? body : undefined });
}

export async function saveFile(key, buf, contentType) {
  if (BUCKET) {
    const r = await s3('PUT', key, buf, contentType);
    if (!r.ok) throw new Error(`S3 PUT ${r.status}`);
    return;
  }
  const p = path.join(DIR, key);
  await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, buf);
}
export async function loadFile(key) {
  if (BUCKET) {
    const r = await s3('GET', key);
    if (!r.ok) throw new Error(`S3 GET ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }
  const p = path.join(DIR, key);
  if (!p.startsWith(DIR + path.sep)) throw new Error('bad key');
  return fs.readFile(p);
}
