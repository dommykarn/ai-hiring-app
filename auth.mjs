import crypto from 'node:crypto';

// ---- passwords (scrypt) ----
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${crypto.scryptSync(pw, salt, 64).toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const a = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64), b = Buffer.from(h, 'base64');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// run a hash even for unknown users so login time does not reveal which emails exist
export const DUMMY_HASH = hashPassword('dummy-password-for-timing');

// ---- signed session cookie ----
let SECRET = process.env.SESSION_SECRET;
if (!SECRET) { SECRET = crypto.randomBytes(32).toString('hex'); console.warn('SESSION_SECRET not set: sessions reset on every restart.'); }
const b64 = (s) => Buffer.from(s).toString('base64url');
const mac = (p) => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
export const SESSION_HOURS = 8;

export function makeSession(user) {
  const p = b64(JSON.stringify({ uid: user.id, cid: user.companyId, exp: Date.now() + SESSION_HOURS * 3600_000 }));
  return `${p}.${mac(p)}`;
}
export function readSession(req) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [p, sig] = m[1].split('.');
  if (!p || !sig) return null;
  const good = Buffer.from(mac(p)), got = Buffer.from(sig);
  if (good.length !== got.length || !crypto.timingSafeEqual(good, got)) return null;
  try { const s = JSON.parse(Buffer.from(p, 'base64url').toString()); return s.exp > Date.now() ? s : null; } catch { return null; }
}
export const sessionCookie = (token) =>
  `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}${process.env.COOKIE_SECURE === '1' ? '; Secure' : ''}`;
export const clearCookie = () => 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';

// ---- tiny in-memory rate limiter ----
const hits = new Map();
export function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now); hits.set(key, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return arr.length > max;
}
