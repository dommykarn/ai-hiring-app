// Agreement statistics for the AI-vs-HR evaluation. Pure functions, no packages. Random steps use a fixed seed so results repeat.
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
export { mean };
export const sd = (a) => (a.length < 2 ? 0 : Math.sqrt(a.reduce((s, x) => s + (x - mean(a)) ** 2, 0) / (a.length - 1)));

// small seeded generator (mulberry32)
export function rng(seed) { let t = seed >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; }
export function shuffle(a, rand) { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; }

// smallest value gets rank 1; ties share the average rank
export function ranks(v) {
  const idx = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]), out = Array(v.length);
  for (let i = 0; i < idx.length;) { let j = i; while (j < idx.length && idx[j][0] === idx[i][0]) j++; for (let k = i; k < j; k++) out[idx[k][1]] = (i + 1 + j) / 2; i = j; }
  return out;
}
function pearson(a, b) {
  const ma = mean(a), mb = mean(b); let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
}
export const spearman = (a, b) => pearson(ranks(a), ranks(b)); // null when one side is all ties

export function kendallTauB(a, b) {
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) { const x = Math.sign(a[i] - a[j]), y = Math.sign(b[i] - b[j]); s += x * y; na += x !== 0; nb += y !== 0; }
  return na && nb ? s / Math.sqrt(na * nb) : null;
}
// agreement among m raters: 1 = same order, 0 = none (tie-corrected)
export function kendallW(lists) {
  const m = lists.length, n = lists[0].length, R = lists.map(ranks), sums = Array.from({ length: n }, (_, i) => R.reduce((s, r) => s + r[i], 0));
  const avg = mean(sums), S = sums.reduce((s, x) => s + (x - avg) ** 2, 0);
  let T = 0; for (const r of R) { const c = {}; for (const x of r) c[x] = (c[x] || 0) + 1; for (const k of Object.values(c)) T += k ** 3 - k; }
  const den = m * m * (n ** 3 - n) - m * T;
  return den > 0 ? (12 * S) / den : null;
}
// share of the top k (by high score) that both sides name; a tie at the cut is split evenly
export function topOverlap(a, b, k) {
  const weights = (v) => { const sorted = [...v].sort((x, y) => y - x), cut = sorted[k - 1], above = v.filter((x) => x > cut).length, at = v.filter((x) => x === cut).length; return v.map((x) => (x > cut ? 1 : x === cut ? (k - above) / at : 0)); };
  const wa = weights(a), wb = weights(b);
  return wa.reduce((s, x, i) => s + Math.min(x, wb[i]), 0) / k;
}
export function confusion(pred, actual) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  pred.forEach((p, i) => { if (p && actual[i]) tp++; else if (p) fp++; else if (actual[i]) fn++; else tn++; });
  const n = pred.length, div = (x, y) => (y ? x / y : null), accuracy = div(tp + tn, n), precision = div(tp, tp + fp), recall = div(tp, tp + fn);
  const pe = n ? ((tp + fp) * (tp + fn) + (tn + fn) * (tn + fp)) / (n * n) : 1;
  return { n, tp, fp, tn, fn, accuracy, precision, recall, f1: div(2 * tp, 2 * tp + fp + fn), kappa: pe < 1 ? (accuracy - pe) / (1 - pe) : null };
}
// two-sided p-value: how often a random order agrees at least this strongly
export function permutationP(a, b, n = 10000, seed = 1) {
  const obs = spearman(a, b); if (obs === null) return null;
  const rand = rng(seed); let hits = 0;
  for (let i = 0; i < n; i++) if (Math.abs(spearman(a, shuffle(b, rand))) >= Math.abs(obs) - 1e-12) hits++;
  return (hits + 1) / (n + 1);
}
// 95% percentile bootstrap interval for Spearman, resampling candidates
export function bootstrapCI(a, b, n = 5000, seed = 2) {
  const rand = rng(seed), out = [];
  for (let i = 0; i < n; i++) { const idx = a.map(() => Math.floor(rand() * a.length)), s = spearman(idx.map((j) => a[j]), idx.map((j) => b[j])); if (s !== null) out.push(s); }
  if (!out.length) return null;
  out.sort((x, y) => x - y);
  return [out[Math.floor(0.025 * (out.length - 1))], out[Math.ceil(0.975 * (out.length - 1))]];
}
