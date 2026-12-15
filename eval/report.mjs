// Compares the AI results with the HR answers and writes results/report.md + results/summary.csv.
//   node eval/report.mjs [--threshold 70]
// Fix the threshold BEFORE looking at HR answers; choosing the best-looking one afterwards makes the result meaningless.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JOBS, RESUMES } from './dataset.mjs';
import { mean, sd, ranks, spearman, kendallTauB, kendallW, topOverlap, confusion, permutationP, bootstrapCI } from './stats.mjs';

const TOP = 3;
function parseCsv(text) {
  const t = text.replace(/^﻿/, ''), sep = t.split(/\r?\n/, 1)[0].includes(';') ? ';' : ',', rows = [];
  let row = [], cell = '', q = false;
  const endRow = () => { row.push(cell); cell = ''; if (row.some((c) => c.trim())) rows.push(row); row = []; };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch !== '"') cell += ch; else if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; endRow(); }
    else cell += ch;
  }
  endRow();
  return rows;
}

export function readRater(name, text) {
  const [head, ...rows] = parseCsv(text);
  const col = (n) => { const i = head.findIndex((h) => h.trim().toLowerCase() === n); if (i < 0) throw new Error(`${name}: column "${n}" is missing from the first row`); return i; };
  const [ci, ri, ii] = ['candidate', 'rank', 'interview'].map(col), seen = new Map();
  for (const r of rows) {
    const id = (r[ci] || '').trim().toUpperCase(), rank = (r[ri] || '').trim(), yn = (r[ii] || '').trim().toLowerCase();
    if (!RESUMES.some((x) => x.id === id)) throw new Error(`${name}: unknown candidate "${id}"`);
    if (seen.has(id)) throw new Error(`${name}: ${id} appears twice`);
    if (!/^\d+$/.test(rank) || +rank < 1 || +rank > 12) throw new Error(`${name}: ${id} needs a rank from 1 to 12`);
    if (!['yes', 'y', 'no', 'n'].includes(yn)) throw new Error(`${name}: ${id} interview must be yes or no`);
    seen.set(id, { id, rank: +rank, yes: yn[0] === 'y' });
  }
  const missing = RESUMES.filter((r) => !seen.has(r.id)).map((r) => r.id);
  if (missing.length) throw new Error(`${name}: missing ${missing.join(', ')}`);
  return [...seen.values()];
}

const f2 = (x) => (x === null || x === undefined ? 'n/a' : (Math.round(x * 100) / 100).toFixed(2));
const pct = (x) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 100)}%`);
const pval = (p) => (p === null ? 'n/a' : p < 0.001 ? '< 0.001' : p.toFixed(3));
const row = (...c) => `| ${c.join(' | ')} |`;
const head = (...c) => [row(...c), row(...c.map(() => '---'))];

function compareJob(job, model, res, raters, threshold) {
  const names = Object.keys(raters), runs = res.meta.runs, ids = RESUMES.filter((r) => r.jobId === job.id).map((r) => r.id);
  const by = ids.map((id) => res.results.filter((x) => x.id === id).sort((a, b) => a.run - b.run));
  if (by.some((b) => b.length !== runs)) throw new Error(`${model}: results are incomplete; run run-ai.mjs again`);
  const score = by.map((b) => mean(b.map((x) => x.score)));
  // filters depend on the AI summary, so they can change between runs: use the majority (a tie counts as passed, HR still sees the person)
  const passed = by.map((b) => b.filter((x) => x.passed).length * 2 >= b.length);
  const hr = names.map((n) => { const m = new Map(raters[n].map((x) => [x.id, x])); return { rank: ranks(ids.map((id) => m.get(id).rank)), yes: ids.map((id) => m.get(id).yes) }; });
  const avg = (list) => ids.map((_, i) => mean(list.map((h) => h.rank[i])));
  const neg = (a) => a.map((x) => -x); // higher = better, like the AI score
  const hrMeanRank = avg(hr), hrScore = neg(hrMeanRank);
  const votes = ids.map((_, i) => hr.filter((h) => h.yes[i]).length), voted = votes.map((v) => v * 2 !== hr.length);
  const keep = ids.map((_, i) => i).filter((i) => voted[i]), hrYes = votes.map((v) => v * 2 > hr.length), aiYes = ids.map((_, i) => passed[i] && score[i] >= threshold);
  const pairs = [];
  for (let i = 0; i < hr.length; i++) for (let j = i + 1; j < hr.length; j++) { const s = spearman(hr[i].rank, hr[j].rank); if (s !== null) pairs.push(s); }
  const sds = by.map((b) => sd(b.map((x) => x.score)));
  return {
    n: ids.length, ids, score, sds, passed, hrMeanRank, votes,
    spearman: spearman(score, hrScore), ci: bootstrapCI(score, hrScore), p: permutationP(score, hrScore), tau: kendallTauB(score, hrScore), top3: topOverlap(score, hrScore, TOP),
    perRunSpearman: Array.from({ length: runs }, (_, k) => spearman(by.map((b) => b[k].score), hrScore)),
    meanSd: mean(sds), distinct: new Set(by.map((b) => b[0].score)).size,
    hrVsHr: pairs.length ? mean(pairs) : null, kendallW: hr.length > 1 ? kendallW(hr.map((h) => h.rank)) : null,
    // the fair ceiling: how well does one HR person match the other raters, and how well does the AI match those same raters?
    leaveOneOut: hr.length < 2 ? [] : names.map((rater, i) => { const rest = neg(avg(hr.filter((_, j) => j !== i))); return { rater, human: spearman(neg(hr[i].rank), rest), ai: spearman(score, rest) }; }),
    decision: confusion(keep.map((i) => aiYes[i]), keep.map((i) => hrYes[i])), alwaysNo: keep.length ? keep.filter((i) => !hrYes[i]).length / keep.length : null,
    noMajority: ids.filter((_, i) => !voted[i]),
    filterConflicts: ids.filter((_, i) => voted[i] && hrYes[i] && !passed[i]),
  };
}

export function buildReport({ ai, raters, threshold }) {
  const names = Object.keys(raters), models = Object.keys(ai);
  if (!names.length) throw new Error('No HR answers found in eval/hr-pack');
  const data = {};
  for (const m of models) { data[m] = {}; for (const job of JOBS) data[m][job.id] = compareJob(job, m, ai[m], raters, threshold); }

  const title = (j) => `${j.id} (${j.title})`, each = (fn) => JOBS.flatMap((j) => models.map((m) => fn(j, m, data[m][j.id]))), first = (j) => data[models[0]][j.id];
  const L = ['# AI ranking vs HR ranking', '', `${names.length} HR rater(s), ${RESUMES.length} fictional resumes, ${JOBS.length} jobs. Decision threshold fixed at ${threshold}.`, ''];
  for (const m of models) L.push(`- **${m}**: ${ai[m].meta.model}, ${ai[m].meta.runs} run(s), ${String(ai[m].meta.startedAt || '').slice(0, 10)}`);

  L.push('', '## 1. Ranking agreement (main result)', '', 'Spearman: 1 = same order as HR, 0 = no relation, -1 = opposite. The AI order uses the mean score over runs; the HR order uses the mean rank over raters.', '',
    ...head('Job', 'Method', 'Spearman', '95% CI', 'p', 'Kendall tau-b', `Top-${TOP} overlap`, 'Spearman of single runs'),
    ...each((j, m, d) => row(title(j), m, f2(d.spearman), d.ci ? `${f2(d.ci[0])} to ${f2(d.ci[1])}` : 'n/a', pval(d.p), f2(d.tau), pct(d.top3), d.perRunSpearman.map(f2).join(', '))));

  L.push('', '## 2. Do HR people agree with each other?', '');
  if (names.length < 2) L.push('Only one rater, so this cannot be measured. Add at least one more rater before claiming how good the AI is.');
  else {
    L.push(...head('Job', 'Mean HR-HR Spearman', 'Kendall W'), ...JOBS.map((j) => row(title(j), f2(first(j).hrVsHr), f2(first(j).kendallW))));
    L.push('', 'Each row below leaves one rater out and compares that person, and the AI, with the remaining raters. If the AI column is close to the human column, the AI agrees with HR about as well as HR agree among themselves.', '',
      ...head('Job', 'Left out', 'That person vs others', ...models.map((m) => `${m} vs others`)),
      ...JOBS.flatMap((j) => names.map((n, i) => row(title(j), n, f2(first(j).leaveOneOut[i].human), ...models.map((m) => f2(data[m][j.id].leaveOneOut[i].ai))))));
  }

  L.push('', '## 3. Interview decision', '', `AI says yes when the candidate passes the filters and scores at least ${threshold}. HR says yes by majority; split votes are left out. "Always no" is the accuracy of rejecting everyone, so accuracy must beat it to mean anything.`, '',
    ...head('Job', 'Method', 'n', 'TP', 'FP', 'TN', 'FN', 'Accuracy', 'Always no', 'Precision', 'Recall', 'F1', 'Kappa'),
    ...each((j, m, d) => { const c = d.decision; return row(title(j), m, c.n, c.tp, c.fp, c.tn, c.fn, pct(c.accuracy), pct(d.alwaysNo), pct(c.precision), pct(c.recall), pct(c.f1), f2(c.kappa)); }));
  for (const j of JOBS) if (first(j).noMajority.length) L.push('', `Split HR votes, left out (job ${j.id}): ${first(j).noMajority.join(', ')}`);

  L.push('', '## 4. Filters', '', 'People HR would interview but the automatic filters rejected:', '', ...each((j, m, d) => `- ${title(j)}, ${m}: ${d.filterConflicts.join(', ') || 'none'}`));
  L.push('', '## 5. Stability', '', ...head('Job', 'Method', 'Mean SD of a score across runs', 'Different scores in run 1 (of 12)'), ...each((j, m, d) => row(title(j), m, ai[m].meta.runs > 1 ? f2(d.meanSd) : 'one run', d.distinct)));

  L.push('', '## 6. Candidate by candidate', '');
  for (const j of JOBS) {
    const d0 = first(j), order = d0.ids.map((_, i) => i).sort((a, b) => d0.hrMeanRank[a] - d0.hrMeanRank[b]);
    const aiRank = Object.fromEntries(models.map((m) => [m, ranks(data[m][j.id].score.map((x) => -x))]));
    L.push(`### ${title(j)}`, '', ...head('Candidate', 'HR mean rank', 'HR yes votes', ...models.map((m) => `${m}: score, rank, filter`)),
      ...order.map((i) => row(d0.ids[i], f2(d0.hrMeanRank[i]), `${d0.votes[i]}/${names.length}`, ...models.map((m) => `${f2(data[m][j.id].score[i])}, ${aiRank[m][i]}, ${data[m][j.id].passed[i] ? 'pass' : 'fail'}`))), '');
  }
  L.push('## Limitations', '', `- ${names.length} rater(s) and 12 fictional resumes per job: a small sample, so read the confidence intervals, not only the averages.`,
    '- The resumes were written for this study by an AI assistant, with planned difficult cases. They do not represent real applicants.',
    '- The HR ranking is the reference, but it is a judgement, not a fact.',
    '- The model name can be an alias that the provider updates; results belong to the run date above.',
    '- Agreement with HR does not show that the ranking is free of bias.', '');
  return { data, markdown: L.join('\n') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const i = process.argv.indexOf('--threshold'), threshold = i > 0 ? Number(process.argv[i + 1]) : 70;
    if (!(threshold >= 0 && threshold <= 100)) throw new Error('--threshold must be from 0 to 100');
    const here = import.meta.dirname, res = path.join(here, 'results'), found = [], raters = {};
    for (const f of await fs.readdir(res).catch(() => [])) { const m = /^ai-(\w+)\.json$/.exec(f); if (m) found.push([m[1] === 'mock' ? 'keyword' : m[1], JSON.parse(await fs.readFile(path.join(res, f), 'utf8'))]); }
    if (!found.length) throw new Error('No AI results yet: run eval/run-ai.mjs first.');
    found.sort(([a], [b]) => (a === 'keyword') - (b === 'keyword') || a.localeCompare(b)); // AI first, baseline last
    for (const d of (await fs.readdir(path.join(here, 'hr-pack')).catch(() => [])).sort()) if (/^rater-\d+$/.test(d)) raters[d] = readRater(d, await fs.readFile(path.join(here, 'hr-pack', d, 'ranking.csv'), 'utf8'));
    const { data, markdown } = buildReport({ ai: Object.fromEntries(found), raters, threshold });
    await fs.writeFile(path.join(res, 'report.md'), markdown);
    const rows = ['job,candidate,method,mean_score,score_sd,passed_filters,hr_mean_rank,hr_yes_votes'];
    for (const [m, jobs] of Object.entries(data)) for (const [j, d] of Object.entries(jobs)) d.ids.forEach((id, k) => rows.push([j, id, m, d.score[k].toFixed(2), d.sds[k].toFixed(2), d.passed[k], d.hrMeanRank[k].toFixed(2), d.votes[k]].join(',')));
    await fs.writeFile(path.join(res, 'summary.csv'), '﻿' + rows.join('\r\n') + '\r\n');
    console.log(`Wrote ${path.join(res, 'report.md')} and summary.csv`);
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
