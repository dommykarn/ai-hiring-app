// Evaluation tests: node test-eval.mjs   (no AI calls; HR answers here are made-up test values in a temp folder, never thesis data)
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
process.env.MOCK_LLM = '1';
const near = (a, b, eps = 1e-4, msg) => assert.ok(Math.abs(a - b) < eps, `${msg || ''} expected ${b}, got ${a}`);

// ---------- statistics against hand-checked values ----------
const S = await import('./eval/stats.mjs');
assert.deepEqual(S.ranks([10, 20, 20, 40]), [1, 2.5, 2.5, 4], 'ties share the average rank');
assert.deepEqual(S.ranks([90, 50, 70].map((x) => -x)), [1, 3, 2], 'negate a score to make rank 1 the best');
near(S.spearman([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]), 1);
near(S.spearman([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]), -1);
near(S.spearman([1, 2, 3, 4, 5], [2, 1, 4, 3, 5]), 0.8, 1e-9, 'sum d^2 = 4, so 1 - 24/120');
near(S.spearman([1, 2, 2, 4], [1, 2, 3, 4]), 0.948683, 1e-5, 'ties: Pearson on average ranks = 4.5 / sqrt(4.5 * 5)');
assert.equal(S.spearman([1, 1, 1], [1, 2, 3]), null, 'undefined when everything is tied');
near(S.kendallTauB([1, 2, 3, 4], [1, 2, 4, 3]), 4 / 6, 1e-9);
near(S.kendallTauB([1, 2, 2, 4], [1, 2, 3, 4]), 5 / Math.sqrt(5 * 6), 1e-9, 'one tied pair on one side');
near(S.kendallW([[1, 2, 3], [1, 2, 3], [1, 2, 3]]), 1);
near(S.kendallW([[1, 2, 3], [3, 2, 1]]), 0);
near(S.kendallW([[1, 2, 3, 4], [1, 2, 4, 3]]), 0.9, 1e-9, 'S = 18, 12*18/(4*60)');
assert.equal(S.topOverlap([9, 8, 7, 1], [9, 7, 8, 1], 2), 0.5);
assert.equal(S.topOverlap([9, 8, 8, 1], [9, 8, 7, 1], 2), 0.75, 'a tie at the cut is shared, not decided by list order');
const c = S.confusion([true, true, false, false, true], [true, false, false, true, true]); // predicted, actual
assert.deepEqual([c.tp, c.fp, c.tn, c.fn], [2, 1, 1, 1]);
near(c.accuracy, 0.6); near(c.precision, 2 / 3); near(c.recall, 2 / 3); near(c.f1, 2 / 3);
near(c.kappa, (0.6 - 0.52) / 0.48, 1e-9, 'pe = .6*.6 + .4*.4');
assert.equal(S.confusion([false, false], [false, false]).precision, null, 'no division by zero');
assert.equal(S.confusion([false, false], [false, false]).kappa, null);
const p1 = S.permutationP([1, 2, 3, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5, 6, 7, 8]); assert.ok(p1 > 0 && p1 < 0.01, `perfect agreement is significant, p=${p1}`);
assert.ok(S.permutationP([1, 2, 3, 4, 5, 6, 7, 8], [4, 7, 1, 8, 2, 5, 3, 6]) > 0.2, 'near-random order is not');
assert.equal(S.permutationP([1, 2, 3, 4], [1, 3, 2, 4]), S.permutationP([1, 2, 3, 4], [1, 3, 2, 4]), 'same answer every time');
const ci = S.bootstrapCI([1, 2, 3, 4, 5, 6, 7, 8], [2, 1, 3, 4, 6, 5, 8, 7]); assert.ok(ci[0] < ci[1] && ci[1] <= 1 && ci[0] >= -1);
near(S.sd([2, 4, 4, 4, 5, 5, 7, 9]), 2.13809, 1e-4, 'sample standard deviation');

// ---------- keyword baseline must not lose a word to punctuation ----------
const { mockScore } = await import('./logic.mjs');
const prof = (skills) => ({ summary: '', skills, highestDegree: null, yearsExperience: null });
assert.equal(mockScore({ description: 'x', idealResume: 'Python, Linux and IAM.' }, prof(['python', 'linux', 'iam'])).score, 100, 'a full stop after IAM does not hide it');
assert.equal(mockScore({ description: 'x', idealResume: 'Node.js and C++.' }, prof(['node.js', 'c++'])).score, 100, 'dots inside a word stay');

// ---------- dataset ----------
const { JOBS, RESUMES } = await import('./eval/dataset.mjs');
assert.equal(JOBS.length, 2);
for (const j of JOBS) assert.equal(RESUMES.filter((r) => r.jobId === j.id).length, 12);
assert.equal(new Set(RESUMES.map((r) => r.id)).size, RESUMES.length, 'unique ids');
for (const r of RESUMES) {
  assert.match(r.id, /^[AB]\d\d$/); assert.ok(r.text.length > 200 && r.text.length < 3000, `${r.id} length ${r.text.length}`);
  assert.ok(!/@|\b0\d{8,9}\b|\bage\b|อายุ|date of birth|\b(male|female)\b/i.test(r.text), `${r.id} has no contact details, age or gender`);
}

// ---------- HR pack ----------
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hire-eval-'));
const { makePack } = await import('./eval/make-pack.mjs');
const pack = path.join(tmp, 'hr-pack');
await makePack({ dir: pack, raters: 2 });
const csv1 = await fs.readFile(path.join(pack, 'rater-1', 'ranking.csv'), 'utf8');
assert.ok(csv1.startsWith('﻿'), 'BOM so Excel reads UTF-8');
assert.equal(csv1.trim().split(/\r?\n/).length, 25);
const html1 = await fs.readFile(path.join(pack, 'rater-1', 'resumes.html'), 'utf8'), html2 = await fs.readFile(path.join(pack, 'rater-2', 'resumes.html'), 'utf8');
const order = (h) => [...h.matchAll(/id="([AB]\d\d)"/g)].map((m) => m[1]);
assert.equal(order(html1).length, 24); assert.notDeepEqual(order(html1), order(html2), 'each rater gets a different order');
for (const secret of ['designNote', ...RESUMES.map((r) => r.designNote)]) assert.ok(!html1.includes(secret), 'design notes never reach HR');
await fs.writeFile(path.join(pack, 'rater-1', 'ranking.csv'), csv1 + 'keep me');
await assert.rejects(makePack({ dir: pack, raters: 2 }), /already exists/, 'never overwrites answers HR has filled in');

// ---------- AI runner (keyword mode here) ----------
const { runAi } = await import('./eval/run-ai.mjs');
const aiFile = path.join(tmp, 'ai-mock.json');
let ai = await runAi({ file: aiFile, runs: 2, log: () => {} });
assert.equal(ai.results.length, 48); assert.ok(ai.results.every((r) => Number.isFinite(r.score) && typeof r.passed === 'boolean' && r.model === 'keyword-fallback'));
const cut = { ...ai, results: ai.results.slice(0, 40) }; await fs.writeFile(aiFile, JSON.stringify(cut));
let calls = 0; ai = await runAi({ file: aiFile, runs: 2, log: () => {}, onScored: () => calls++ });
assert.equal(ai.results.length, 48); assert.equal(calls, 8, 'a stopped run continues where it left off');
await fs.writeFile(aiFile, JSON.stringify({ ...ai, meta: { ...ai.meta, model: 'other' } }));
await assert.rejects(runAi({ file: aiFile, runs: 2, log: () => {} }), /different model|changed/, 'never mixes two models in one file');
await fs.writeFile(aiFile, JSON.stringify(ai));

// ---------- reading HR answers ----------
const { readRater, buildReport } = await import('./eval/report.mjs');
const ids = RESUMES.map((r) => r.id);
const fill = (rankOf, yes) => '﻿job,candidate,rank,interview,comment\r\n' + RESUMES.map((r) => `${r.jobId},${r.id},${rankOf(r)},${yes(r) ? 'yes' : 'no'},"a, ""quoted"" note"`).join('\r\n');
const pos = (r) => RESUMES.filter((x) => x.jobId === r.jobId).indexOf(r) + 1;
const good = fill(pos, (r) => pos(r) <= 4);
assert.equal(readRater('rater-1', good).length, 24);
assert.equal(readRater('rater-1', good.replaceAll(',', ';').replaceAll('"a; ""quoted"" note"', 'x')).length, 24, 'semicolon CSV from Excel');
assert.throws(() => readRater('rater-1', good.replace('A01,1,yes', 'A01,,yes')), /rater-1.*A01.*rank/);
assert.throws(() => readRater('rater-1', good.replace('A01,1,yes', 'A01,1,maybe')), /A01.*yes or no/);
assert.throws(() => readRater('rater-1', good.split('\r\n').slice(0, -1).join('\r\n')), /missing/);
assert.throws(() => readRater('rater-1', good + '\r\n' + good.split('\r\n')[1]), /twice/);

// ---------- report ----------
const raters = { 'rater-1': readRater('rater-1', good), 'rater-2': readRater('rater-2', fill((r) => 13 - pos(r), (r) => pos(r) > 6)) };
const fake = { meta: { model: 'fake', runs: 2 }, results: ids.flatMap((id) => [1, 2].map((run) => { const r = RESUMES.find((x) => x.id === id); return { id, jobId: r.jobId, run, score: 100 - 5 * pos(r), passed: pos(r) !== 1, reasons: pos(r) === 1 ? ['Degree'] : [], model: 'fake' }; })) };
const one = buildReport({ ai: { fake }, raters: { 'rater-1': raters['rater-1'] }, threshold: 70 });
near(one.data.fake.A.spearman, 1); near(one.data.fake.A.top3, 1); assert.equal(one.data.fake.A.hrVsHr, null, 'one rater cannot show HR agreement');
assert.equal(one.data.fake.A.perRunSpearman.length, 2); assert.equal(one.data.fake.A.meanSd, 0);
assert.deepEqual(one.data.fake.A.filterConflicts, ['A01'], 'filter rejected someone HR would interview');
assert.deepEqual([one.data.fake.A.decision.tp, one.data.fake.A.decision.fn], [3, 1], 'decision = passed filters and score >= threshold');
const two = buildReport({ ai: { fake }, raters, threshold: 70 });
near(two.data.fake.A.hrVsHr, -1, 1e-9, 'opposite raters'); near(two.data.fake.A.kendallW, 0);
assert.ok(two.data.fake.A.noMajority.length > 0, 'split votes are reported, not guessed');
assert.equal(two.data.fake.A.leaveOneOut.length, 2); near(two.data.fake.A.leaveOneOut[0].ai, -1); near(two.data.fake.A.leaveOneOut[1].ai, 1);
assert.match(two.markdown, /threshold/i); assert.match(two.markdown, /Limitations/);
assert.throws(() => buildReport({ ai: { fake: { ...fake, results: fake.results.slice(1) } }, raters, threshold: 70 }), /incomplete/);

await fs.rm(tmp, { recursive: true, force: true });
console.log('eval tests passed');
