// Generic document store. Collections map to the thesis ER diagram (Figure 3.2):
//   companies, hr_users, jobs (JOB_POSTING), candidates, resumes, summaries (AI_SUMMARY), applications, scores
// Backends: local JSON file (default) or DynamoDB (set DYNAMODB_TABLE). DynamoDB layout: pk=<collection>, sk=<id>,
// data=<JSON string>. DYNAMODB_ENDPOINT can point at DynamoDB Local or a test double.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { sign } from './sigv4.mjs';

export const newId = () => crypto.randomUUID();
export const backend = process.env.DYNAMODB_TABLE ? 'dynamodb' : 'file';

// ---------- file backend ----------
const FILE = process.env.STORE_FILE || path.join(import.meta.dirname, 'data', 'store.json');
let chain = Promise.resolve();
// Windows: read and rename fail with EPERM/EBUSY while another handle has the file open, so retry briefly
const retry = async (fn) => {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 10 * (i + 1))); }
  }
};
// only a missing file means an empty store; any other error must not be treated as {} (the next write would wipe the data)
const fileLoad = async () => { try { return JSON.parse(await retry(() => fs.readFile(FILE, 'utf8'))); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
async function fileTx(fn) {
  const run = chain.then(async () => {
    const db = await fileLoad(); const out = await fn(db);
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE + '.tmp', JSON.stringify(db)); await retry(() => fs.rename(FILE + '.tmp', FILE));
    return out;
  });
  chain = run.catch(() => {});
  return run;
}
const fileImpl = {
  get: async (c, id) => (await fileLoad())[c]?.[id],
  put: (c, rec) => fileTx((db) => { (db[c] ??= {})[rec.id] = rec; return rec; }),
  putIfAbsent: (c, rec) => fileTx((db) => { db[c] ??= {}; if (db[c][rec.id]) return false; db[c][rec.id] = rec; return true; }),
  list: async (c) => Object.values((await fileLoad())[c] || {}),
};

// ---------- DynamoDB backend ----------
const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';
const ENDPOINT = process.env.DYNAMODB_ENDPOINT || `https://dynamodb.${REGION}.amazonaws.com`;
async function ddb(target, payload) {
  const body = JSON.stringify(payload);
  const headers = sign({ service: 'dynamodb', region: REGION, host: new URL(ENDPOINT).host, body,
    headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `DynamoDB_20120810.${target}` } });
  const res = await fetch(ENDPOINT, { method: 'POST', headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(`DynamoDB ${target} ${res.status}: ${data.message || data.__type || ''}`); e.type = data.__type || ''; throw e; }
  return data;
}
const item = (c, rec) => ({ pk: { S: c }, sk: { S: rec.id }, data: { S: JSON.stringify(rec) } });
const T = () => process.env.DYNAMODB_TABLE;
const ddbImpl = {
  get: async (c, id) => { const r = await ddb('GetItem', { TableName: T(), Key: { pk: { S: c }, sk: { S: id } } }); return r.Item && JSON.parse(r.Item.data.S); },
  put: async (c, rec) => { await ddb('PutItem', { TableName: T(), Item: item(c, rec) }); return rec; },
  putIfAbsent: async (c, rec) => {
    try { await ddb('PutItem', { TableName: T(), Item: item(c, rec), ConditionExpression: 'attribute_not_exists(pk)' }); return true; }
    catch (e) { if (e.type.endsWith('ConditionalCheckFailedException')) return false; throw e; }
  },
  list: async (c) => {
    const out = []; let start;
    do {
      const r = await ddb('Query', { TableName: T(), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: c } }, ExclusiveStartKey: start });
      out.push(...(r.Items || []).map((i) => JSON.parse(i.data.S))); start = r.LastEvaluatedKey;
    } while (start);
    return out;
  },
};

const impl = process.env.DYNAMODB_TABLE ? ddbImpl : fileImpl;
export const { get, put, putIfAbsent } = impl;
export const list = impl.list;
// prototype-scale filtered listing (collections are small); swap for GSIs if this grows
export const where = async (c, pred) => (await impl.list(c)).filter(pred);
