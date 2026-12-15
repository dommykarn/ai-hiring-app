// Tests the wiring in llm.mjs (provider choice, prompt -> model -> parser chain, JSON extraction, retry on rate limit)
// against tiny stand-ins for the LangChain packages. It does NOT test the real LangChain or Gemini/OpenAI: do that with a real key (see README).
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'lc-'));
for (const f of ['llm.mjs', 'logic.mjs', 'sigv4.mjs']) copyFileSync(new URL(`./${f}`, import.meta.url), join(dir, f));
const pkg = (name, files, main = 'index.mjs') => {
  const d = join(dir, 'node_modules', ...name.split('/')); mkdirSync(d, { recursive: true });
  const exports = {}; for (const [sub, code] of Object.entries(files)) { writeFileSync(join(d, sub + '.mjs'), code); exports[sub === 'index' ? '.' : './' + sub] = './' + sub + '.mjs'; }
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: '0.0.0', type: 'module', exports }));
};
pkg('@langchain/core', {
  prompts: `export class ChatPromptTemplate { constructor(m){this.m=m}
    static fromMessages(m){return new ChatPromptTemplate(m)}
    pipe(n){return new Seq([this,n])}
    async invoke(v){return this.m.map(([role,t])=>({role,content:t.replace(/\\{(\\w+)\\}/g,(_,k)=>v[k])}))} }
    export class Seq { constructor(s){this.s=s} pipe(n){return new Seq([...this.s,n])} async invoke(v){let x=v;for(const s of this.s)x=await s.invoke(x);return x} }`,
  output_parsers: `export class StringOutputParser { async invoke(m){return m.content} }`,
});
pkg('@langchain/google', { node: `export class ChatGoogle { constructor(o){this.o=o; globalThis.__gem=o} async invoke(msgs){ globalThis.__calls=(globalThis.__calls||[]).concat([msgs]); return globalThis.__reply(msgs) } }` });
pkg('@langchain/openai', { index: `export class ChatOpenAI { constructor(o){this.o=o; globalThis.__oai=o} async invoke(msgs){ globalThis.__calls=(globalThis.__calls||[]).concat([msgs]); return globalThis.__reply(msgs) } }` });

for (const k of ['GOOGLE_API_KEY', 'OPENAI_API_KEY', 'LLM_PROVIDER', 'MOCK_LLM', 'AWS_ACCESS_KEY_ID']) delete process.env[k];
process.env.LLM_MIN_INTERVAL_MS = '0';
const L = await import(pathToFileURL(join(dir, 'llm.mjs')).href); // file:// URL so it also works on Windows
const job = { title: 'Backend Engineer', description: 'Python, AWS', idealResume: 'Backend developer, 3+ years, Python, AWS, bachelor degree.' };
const resume = 'Somchai\nBackend dev at Acme Jan 2021 - present. Python, AWS, {braces} {system} {input}\nB.Eng 2016-2020';

// no key -> keyword fallback
assert.equal(L.provider(), 'mock'); assert.equal(L.modelInfo().mode, 'mock');

// Gemini path
process.env.GOOGLE_API_KEY = 'test-key';
assert.equal(L.provider(), 'gemini');
assert.match(L.modelInfo().modelId, /LangChain/);
globalThis.__reply = (msgs) => ({ content: msgs[0].content.includes('screening judge') || msgs[0].content.includes('SCORE') && msgs[1].content.includes('Candidate profile')
  ? 'Here you go:\n```json\n{"breakdown": {"skills": {"score": 8, "reason": "Python and AWS used daily"}, "experience": {"score": 9, "reason": "5 yrs"}, "education": {"score": 7, "reason": "B.Eng"}, "extras": {"score": 6, "reason": "Some projects"}}, "strengths": ["Python"], "gaps": ["No Docker"], "rationale": "Good fit."}\n```'
  : '{"summary":"Somchai Jaidee is a backend dev. He has built Python services and his AWS skills are strong.","yearsExperience":5.3,"experienceNote":"Mr. Somchai: Jan 2021 - present","highestDegree":"bachelor","age":31,"skills":["python","aws"],"workHistory":["Backend dev at Acme, Jan 2021 - present (5.3 yrs) - relevant, Somchai led the team"],"education":["B.Eng, 2020 (completed)"],"certifications":["AWS SAA 2023"],"languages":["English (TOEIC 820)"],"highlights":["Cut AWS cost 30%"],"concerns":["A gap of 6 months in 2020"]}' });
const s = await L.summarizeResume(job, resume);
assert.equal(s.yearsExperience, 5.3); assert.equal(s.highestDegree, 'bachelor');
const [sys, human] = globalThis.__calls[0];
assert.equal(sys.role, 'system'); assert.ok(human.content.includes('{braces} {system} {input}'), 'braces in resume text must pass through untouched');
assert.ok(human.content.includes('Somchai'), 'whole resume is sent');
const { SUMMARY_SYSTEM } = await import('./logic.mjs');
assert.equal(sys.content, SUMMARY_SYSTEM, 'no summary language set = the frozen prompt, unchanged');
await L.summarizeResume({ ...job, summaryLanguage: 'th' }, resume);
const [sysTh, humanTh] = globalThis.__calls.at(-1);
assert.ok(sysTh.content.startsWith(SUMMARY_SYSTEM) && /write every text field in Thai/.test(sysTh.content), 'HR-chosen language is added to the system message');
assert.ok(!/Thai/.test(humanTh.content.split('<resume>')[0]), 'the language goes in the system message, not next to the resume');
assert.equal(globalThis.__gem.model, 'gemini-flash-latest'); assert.equal(globalThis.__gem.apiKey, 'test-key');
assert.deepEqual(globalThis.__gem.responseSchema.required.slice(0, 2), ['summary', 'yearsExperience'], 'Gemini runs in JSON mode with the summary schema');
const sc = await L.scoreAgainstIdeal(job, s, 'Somchai Jaidee');
assert.deepEqual(globalThis.__gem.responseSchema.required, ['breakdown', 'strengths', 'gaps', 'rationale'], 'score step uses its own schema');
assert.equal(sc.score, 80, 'score = (40*8 + 35*9 + 10*7 + 15*6) / 10 = 79.5, rounded');
assert.deepEqual(Object.keys(sc.breakdown), ['skills', 'experience', 'education', 'extras']);
assert.equal(sc.breakdown.experience.weight, 35); assert.equal(sc.breakdown.skills.reason, 'Python and AWS used daily');
assert.deepEqual(s.highlights, ['Cut AWS cost 30%']); assert.deepEqual(s.concerns, ['A gap of 6 months in 2020']);
const scoreInput = globalThis.__calls.at(-1)[1].content;
assert.ok(!/Somchai|Jaidee/.test(scoreInput), 'scoring step must not receive the name, even when the summary repeats it');
assert.ok(!/\b(he|his|mr)\b|31/i.test(scoreInput), 'scoring step must not receive gendered words or age');
assert.ok(scoreInput.includes('Cut AWS cost 30%') && scoreInput.includes('AWS SAA 2023'), 'job-relevant extra facts are scored');
assert.ok(!scoreInput.includes('TOEIC') && !scoreInput.includes('gap of 6 months'), 'languages and concerns are for HR only, never scored');
assert.ok(scoreInput.includes("The candidate is a backend dev. The candidate has built Python services and the candidate's AWS skills"), scoreInput);
// Thai name (no word boundaries in Thai script)
const th = (await import('./logic.mjs')).anonymize({ summary: 'สมชาย ใจดี มีประสบการณ์ AWS', experienceNote: '', skills: [] }, 'สมชาย ใจดี');
assert.ok(!/สมชาย|ใจดี/.test(th.summary), th.summary);

// OpenAI path
delete process.env.GOOGLE_API_KEY; process.env.OPENAI_API_KEY = 'sk-test';
assert.equal(L.provider(), 'openai'); await L.summarizeResume(job, resume); assert.equal(globalThis.__oai.model, 'gpt-4o-mini');

// explicit override beats key detection
process.env.GOOGLE_API_KEY = 'k'; process.env.LLM_PROVIDER = 'openai'; assert.equal(L.provider(), 'openai');
process.env.MOCK_LLM = '1'; assert.equal(L.provider(), 'mock'); delete process.env.MOCK_LLM; delete process.env.LLM_PROVIDER;

// rate limit is retried (speed the wait up by shrinking timers)
const realSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => realSetTimeout(f, Math.min(ms, 5), ...a);
let n = 0; const ok = globalThis.__reply;
globalThis.__reply = (m) => { if (n++ < 2) { const e = new Error('429 RESOURCE_EXHAUSTED'); e.status = 429; throw e; } return ok(m); };
delete process.env.OPENAI_API_KEY; // gemini again
assert.equal((await L.summarizeResume(job, resume)).yearsExperience, 5.3); assert.equal(n, 3);

// non-JSON reply is an error, not a silent wrong score
globalThis.__reply = () => ({ content: 'I cannot help with that.' });
await assert.rejects(() => L.summarizeResume(job, resume), /did not return JSON/);
// a plain score without the breakdown is refused, so results never mix the two formats
globalThis.__reply = () => ({ content: '{"score": 90, "strengths": [], "gaps": [], "rationale": "x"}' });
await assert.rejects(() => L.scoreAgainstIdeal(job, s, ''), /score breakdown/);
globalThis.__reply = () => ({ content: '{"breakdown": {"skills": 8, "experience": 9}, "strengths": [], "gaps": [], "rationale": "x"}' });
await assert.rejects(() => L.scoreAgainstIdeal(job, s, ''), /incomplete score breakdown/);
globalThis.setTimeout = realSetTimeout;
console.log('langchain wiring tests passed');
