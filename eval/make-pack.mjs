// Makes the HR pack: one folder per rater with resumes.html (read or print) and ranking.csv (fill in with Excel).
//   node eval/make-pack.mjs --raters 3
// Resumes come in a different random order for each rater, and no AI result is shown.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JOBS, RESUMES } from './dataset.mjs';
import { rng, shuffle } from './stats.mjs';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const HEADER = 'job,candidate,rank,interview,comment';

export async function makePack({ dir, raters }) {
  if (!Number.isInteger(raters) || raters < 1 || raters > 20) throw new Error('--raters must be a whole number from 1 to 20');
  if (await fs.stat(dir).catch(() => null)) throw new Error(`${dir} already exists. Move or rename it first, so filled-in answers are never lost.`);
  for (let n = 1; n <= raters; n++) {
    const rand = rng(1000 + n), jobs = JOBS.map((j) => ({ ...j, list: shuffle(RESUMES.filter((r) => r.jobId === j.id), rand) }));
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Resumes for rater ${n}</title>
<style>body{font:15px/1.5 "Segoe UI","Leelawadee UI",sans-serif;max-width:820px;margin:24px auto;padding:0 16px;color:#111;background:#fff}pre{white-space:pre-wrap;font:inherit;margin:0}section{border:1px solid #bbb;border-radius:6px;padding:12px 16px;margin:14px 0;break-inside:avoid}h2{break-before:page;margin-top:36px}.box{background:#f1f4f8;padding:12px 16px;border-radius:6px}</style>
<h1>Resume ranking, rater ${n}</h1>
<div class="box"><p>All candidates are fictional. Please work alone, do not use AI tools, and do not discuss your answers until everyone has finished.</p>
<ol><li>Read the job and every resume for it.</li>
<li>In <b>ranking.csv</b>, give each candidate a <b>rank</b> for that job: 1 is the best. Two candidates may share a rank if you cannot separate them.</li>
<li>Under <b>interview</b>, write <b>yes</b> or <b>no</b>: would you invite this person to an interview?</li>
<li>A comment is optional. Save the file as CSV and keep the first row as it is.</li></ol></div>
${jobs.map((j) => `<h2>Job ${j.id}: ${esc(j.title)}</h2><div class="box"><b>Job description</b><pre>${esc(j.description)}</pre><p><b>Ideal resume</b></p><pre>${esc(j.idealResume)}</pre></div>
${j.list.map((r) => `<section id="${r.id}"><h3>Candidate ${r.id}</h3><pre>${esc(r.text)}</pre></section>`).join('\n')}`).join('\n')}</html>\n`;
    const out = path.join(dir, `rater-${n}`);
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(path.join(out, 'resumes.html'), html);
    await fs.writeFile(path.join(out, 'ranking.csv'), '﻿' + [HEADER, ...jobs.flatMap((j) => j.list.map((r) => `${j.id},${r.id},,,`))].join('\r\n') + '\r\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--raters'), raters = i > 0 ? Number(process.argv[i + 1]) : 3, dir = path.join(import.meta.dirname, 'hr-pack');
  await makePack({ dir, raters }).then(() => console.log(`Made ${dir} for ${raters} rater(s).`), (e) => { console.error(e.message); process.exitCode = 1; });
}
