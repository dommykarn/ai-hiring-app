// Scores every resume with the app's own code (same steps as pipeline.mjs) and saves each result at once.
//   node --env-file=.env eval/run-ai.mjs --runs 3             Gemini / OpenAI / Bedrock, whatever .env selects
//   node eval/run-ai.mjs --provider mock --runs 1             keyword matcher, the baseline
// Run it again to continue after a stop or a rate limit; finished results are kept.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { JOBS, RESUMES } from './dataset.mjs';

export async function runAi({ file, runs, log = console.log, onScored = () => {} }) {
  if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error('--runs must be a whole number from 1 to 20');
  process.env.LLM_MIN_INTERVAL_MS ??= '4500'; // free tier; must be set before llm.mjs is loaded
  const { summarizeResume, scoreAgainstIdeal, applyFilters, modelInfo } = await import('../llm.mjs');
  const logic = await import('../logic.mjs');
  const model = modelInfo().modelId;
  // if the model, prompts, jobs or resumes change, old and new results must not be mixed
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([JOBS, RESUMES.map((r) => [r.id, r.text]), logic.SUMMARY_SYSTEM, logic.SCORE_SYSTEM,
    String(logic.summaryPrompt), String(logic.scorePrompt), String(logic.mockSummarize), String(logic.mockScore), String(logic.applyFilters), logic.SCORE_WEIGHTS, String(logic.normalizeScore), logic.SUMMARY_SCHEMA, logic.SCORE_SCHEMA])).digest('hex').slice(0, 16);
  const saved = await fs.readFile(file, 'utf8').then(JSON.parse, (e) => { if (e.code === 'ENOENT') return null; throw e; });
  if (saved && (saved.meta.model !== model || saved.meta.fingerprint !== fingerprint)) throw new Error(`${file} was made with a different model, or the prompts or data changed since. Move it away first.`);
  const out = saved || { meta: { model, fingerprint, startedAt: new Date().toISOString() }, results: [] };
  out.meta.runs = Math.max(runs, out.meta.runs || 0);
  const save = async () => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, JSON.stringify(out, null, 1)); };

  const todo = [];
  for (let run = 1; run <= out.meta.runs; run++) for (const r of RESUMES) if (!out.results.some((x) => x.id === r.id && x.run === run)) todo.push({ r, run });
  let queue = todo, done = 0, inARow = 0;
  for (let pass = 1; queue.length && pass <= 3; pass++) {
    const failed = [];
    for (const { r, run } of queue) {
      const job = JOBS.find((j) => j.id === r.jobId);
      try {
        const summary = await summarizeResume(job, r.text);
        const sc = await scoreAgainstIdeal(job, summary, '');
        const f = applyFilters(job.filters, summary);
        out.results.push({ id: r.id, jobId: r.jobId, run, score: sc.score, breakdown: sc.breakdown, passed: f.passed, reasons: f.reasons, review: f.review, rationale: sc.rationale, summary, model, at: new Date().toISOString() });
        await save(); onScored(r.id, run); inARow = 0; done++;
        log(`run ${run} ${r.id}: scored (${done}/${todo.length})`); // the score is not printed, so watching the run does not influence a rater
      } catch (e) {
        failed.push({ r, run }); log(`run ${run} ${r.id}: failed, ${String(e.message).slice(0, 160)}`);
        if (++inARow >= 5) throw new Error(`Stopped after 5 failures in a row. ${out.results.length} results are saved; run the same command again later.`);
      }
    }
    queue = failed;
  }
  if (queue.length) throw new Error(`${queue.length} results are still missing; run the same command again.`);
  if (done || !out.meta.finishedAt) out.meta.finishedAt = new Date().toISOString();
  await save();
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  if (arg('--provider')) process.env.LLM_PROVIDER = arg('--provider');
  process.env.LLM_MIN_INTERVAL_MS ??= '4500';
  const { provider } = await import('../llm.mjs');
  const file = path.join(import.meta.dirname, 'results', `ai-${provider()}.json`);
  await runAi({ file, runs: Number(arg('--runs', 3)) }).then((o) => console.log(`Done: ${o.results.length} results in ${file}`), (e) => { console.error(e.message); process.exitCode = 1; });
}
