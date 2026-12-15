# Accuracy evaluation: AI ranking vs HR ranking (thesis objective 3)

2 jobs, 12 fictional resumes each. HR people rank them without seeing any AI result; the scripts measure how well the AI agrees.

| File | Use |
|---|---|
| `dataset.mjs` | Jobs and resumes. `designNote` says why a resume is included; it is not a correct answer and HR never sees it. |
| `make-pack.mjs` | Makes `hr-pack/rater-N/`: `resumes.html` to read, `ranking.csv` to fill in. Each rater gets a different order. |
| `run-ai.mjs` | Scores the resumes with the app's own code. Saves after each resume; run it again to continue. |
| `report.mjs` | Writes `results/report.md` and `results/summary.csv`. |
| `stats.mjs` | The maths. Checked by `node test-eval.mjs`. |

## Steps
Run from the `hiring-app` folder.

1. `node eval/make-pack.mjs --raters 3`
2. Send each rater **only** their own `rater-N` folder. Do not send `results/` or `dataset.mjs`.
3. `node --env-file=.env eval/run-ai.mjs --runs 3` (about 15 minutes on the free tier), and `node eval/run-ai.mjs --provider mock --runs 1` for the keyword baseline.
4. Put the filled-in `ranking.csv` files back in `hr-pack/rater-N/`.
5. `node eval/report.mjs`

## Status (frozen)
Prompts version 2 (2026-12-10) are frozen: a longer summary with extra fields for HR, and a score built from four sub-scores with fixed weights (`SCORE_WEIGHTS` in `logic.mjs`). Results: `results/ai-gemini.json` (gemini-flash-lite-latest, 3 runs) and `results/ai-mock.json` (keyword baseline). Do not run `run-ai.mjs` again or change prompts, weights or the threshold until the HR answers are in and the report is written.

Version 1 results (2026-12-01, single 0-100 score) are kept in `results/archive-v1/` for comparison. Version 2 was made after looking at version 1's output on these same 24 resumes, but before any HR answer existed. The change was to the output format (more information, sub-scores), not aimed at particular resumes. Say this in the thesis as a limitation. Known weak points of version 1, for the discussion chapter: experience counted generously, ปวช. read as "diploma", scores in steps of 5 (ties), and 3 of 24 candidates changing yes/no between runs near 70.

## Rules that keep the result honest
- Use at least 2 raters, better 3 or more, with real hiring experience. Ask for their consent and keep names out of the files.
- Raters work alone and without AI tools, and see no AI score until they finish.
- The interview threshold is 70. Decide on it before opening any HR answer. Changing it afterwards to get a better number is not valid.
- Do not change prompts, jobs or resumes after seeing HR answers. If they change, `run-ai.mjs` refuses to mix old and new results.
- Report the confidence intervals and HR-to-HR agreement next to the main number. 12 candidates per job is a small sample.
- Check `ranking.csv` still has the first row, and that Excel saved it as CSV.
