// The automated screening pipeline for one application: Parse & Summarize Resume -> Score & Rank (thesis Figure 3.1).
// This function is the unit that would run inside an AWS Lambda when the architecture is deployed.
import * as db from './db.mjs';
import { summarizeResume, scoreAgainstIdeal, applyFilters, modelInfo } from './llm.mjs';

export async function processApplication(appId) {
  const app = await db.get('applications', appId);
  if (!app) return;
  try {
    const [job, resume, cand] = await Promise.all([db.get('jobs', app.jobId), db.get('resumes', app.resumeId), db.get('candidates', app.candidateId)]);
    const s = await summarizeResume(job, resume.text);
    const model = modelInfo().modelId;
    await db.put('summaries', { id: app.id, applicationId: app.id, resumeId: resume.id, ...s, model, createdAt: new Date().toISOString() });
    const sc = await scoreAgainstIdeal(job, s, cand?.name);
    await db.put('scores', { id: app.id, applicationId: app.id, ...sc, model, createdAt: new Date().toISOString() });
    await db.put('applications', { ...(await db.get('applications', appId)), filter: applyFilters(job.filters, s), processing: { state: 'done' } });
  } catch (e) {
    console.error('pipeline failed for', appId, e.message);
    await db.put('applications', { ...(await db.get('applications', appId)), processing: { state: 'error', message: String(e.message).slice(0, 200) } });
  }
}
