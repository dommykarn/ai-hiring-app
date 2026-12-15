// LLM steps from thesis section 3.3, orchestrated with LangChain:
//   (1) read the whole resume and summarise it (prompt template -> chat model -> parser),
//   (2) LLM-as-a-judge: compare that summary with the company's ideal resume and output a similarity score.
// Providers: Google Gemini (free tier) or OpenAI/ChatGPT through LangChain, Amazon Bedrock directly, or a keyword fallback with no key.
// LangChain packages are loaded on demand, so the app still starts without `npm install` (in keyword-fallback mode).
import { sign, awsCredentialsPresent } from './sigv4.mjs';
import { summarySystem, SCORE_SYSTEM, SUMMARY_SCHEMA, SCORE_SCHEMA, summaryPrompt, scorePrompt, normalizeSummary, normalizeScore, mockSummarize, mockScore, applyFilters, anonymize, DEGREES } from './logic.mjs';
export { applyFilters, DEGREES };

const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';
const BEDROCK_MODEL = process.env.BEDROCK_MODEL_ID || 'anthropic.claude-3-haiku-20240307-v1:0';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest'; // alias that follows Google's current Flash model
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';

// LLM_PROVIDER = gemini | openai | bedrock | mock. If unset: the first API key found (Gemini, OpenAI, AWS), else mock.
export function provider() {
  const p = (process.env.LLM_PROVIDER || '').toLowerCase();
  if (process.env.MOCK_LLM === '1' || p === 'mock') return 'mock';
  if (['gemini', 'openai', 'bedrock'].includes(p)) return p;
  if (process.env.GOOGLE_API_KEY) return 'gemini';
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (awsCredentialsPresent()) return 'bedrock';
  return 'mock';
}
export const llmMode = provider; // kept for older imports
export function modelInfo() {
  const p = provider();
  const modelId = { gemini: `${GEMINI_MODEL} (LangChain)`, openai: `${OPENAI_MODEL} (LangChain)`, bedrock: BEDROCK_MODEL, mock: 'keyword-fallback' }[p];
  return { mode: p, region: p === 'bedrock' ? REGION : undefined, modelId };
}

// ---------------- LangChain ----------------
const tempOpt = process.env.LLM_TEMPERATURE !== undefined ? { temperature: Number(process.env.LLM_TEMPERATURE) } : {}; // Gemini 3 works best at its default
let lcCache = {};
async function loadChatModel(p, schema) {
  const key = p + (schema ? ':' + schema.required.join(',') : '');
  if (lcCache[key]) return lcCache[key];
  try {
    if (p === 'gemini') {
      if (!process.env.GOOGLE_API_KEY) throw new Error('GOOGLE_API_KEY is not set');
      let ChatModel;
      try { ({ ChatGoogle: ChatModel } = await import('@langchain/google/node')); }
      catch { ({ ChatGoogleGenerativeAI: ChatModel } = await import('@langchain/google-genai')); } // older package name
      return (lcCache[key] = new ChatModel({ model: GEMINI_MODEL, apiKey: process.env.GOOGLE_API_KEY, ...tempOpt, ...(schema ? { responseSchema: schema } : {}) })); // JSON mode
    }
    if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
    const { ChatOpenAI } = await import('@langchain/openai');
    return (lcCache[key] = new ChatOpenAI({ model: OPENAI_MODEL, apiKey: process.env.OPENAI_API_KEY, ...tempOpt }));
  } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND') throw new Error('LangChain packages are not installed. Run: npm install @langchain/core @langchain/google @langchain/openai');
    throw e;
  }
}
// pre-defined prompt template: the instructions and the data are variables, so JSON braces inside them are never parsed as template syntax
async function langchainRun(p, system, input, schema) {
  const [{ ChatPromptTemplate }, { StringOutputParser }, model] = await Promise.all([import('@langchain/core/prompts'), import('@langchain/core/output_parsers'), loadChatModel(p, schema)]);
  const prompt = ChatPromptTemplate.fromMessages([['system', '{system}'], ['human', '{input}']]);
  return prompt.pipe(model).pipe(new StringOutputParser()).invoke({ system, input });
}

// ---------------- Amazon Bedrock (direct, hand-signed) ----------------
async function bedrockRun(system, user, maxTokens) {
  const body = JSON.stringify({ system: [{ text: system }], messages: [{ role: 'user', content: [{ text: user }] }], inferenceConfig: { maxTokens, temperature: 0 } });
  const encId = encodeURIComponent(BEDROCK_MODEL), host = `bedrock-runtime.${REGION}.amazonaws.com`;
  const headers = sign({ service: 'bedrock', region: REGION, host, body, canonicalUri: `/model/${encodeURIComponent(encId)}/converse`, headers: { 'content-type': 'application/json' } });
  const res = await fetch(`https://${host}/model/${encId}/converse`, { method: 'POST', headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Bedrock ${res.status}: ${data.message || ''}`.trim());
  return data.output?.message?.content?.map((c) => c.text || '').join('') || '';
}

// ---------------- shared plumbing: one call at a time, spaced out, retry on rate limits (free tiers allow only a few requests per minute) ----------------
const GAP = Number(process.env.LLM_MIN_INTERVAL_MS ?? 1500), RETRIES = 3;
let chain = Promise.resolve(), lastCall = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function limited(fn) {
  const run = chain.then(async () => {
    for (let attempt = 1; ; attempt++) {
      await sleep(Math.max(0, lastCall + GAP - Date.now())); lastCall = Date.now();
      try { return await fn(); }
      catch (e) {
        const rate = /429|503|rate|quota|resource.?exhausted|too many|high demand|overloaded|unavailable/i.test(`${e.status} ${e.message}`);
        if (!rate || attempt >= RETRIES) throw e;
        await sleep(15000 * attempt);
      }
    }
  });
  chain = run.catch(() => {});
  return run;
}
function extractJson(text) {
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  if (s < 0 || e < s) throw new Error('The model did not return JSON');
  return JSON.parse(text.slice(s, e + 1));
}
const ask = (system, user, maxTokens, schema) => limited(() => (provider() === 'bedrock' ? bedrockRun(system, user, maxTokens) : langchainRun(provider(), system, user, schema)));

// ---------------- public API ----------------
export async function summarizeResume(job, resumeText) {
  if (provider() === 'mock') return mockSummarize(job, resumeText);
  return normalizeSummary(extractJson(await ask(summarySystem(job.summaryLanguage), summaryPrompt(job, resumeText, new Date().toISOString().slice(0, 10)), 2500, SUMMARY_SCHEMA)));
}
// candidateName is used only to remove the name from the profile before it is scored
export async function scoreAgainstIdeal(job, summary, candidateName) {
  const s = anonymize(summary, candidateName);
  if (provider() === 'mock') return mockScore(job, s);
  const sc = normalizeScore(extractJson(await ask(SCORE_SYSTEM, scorePrompt(job, s), 1500, SCORE_SCHEMA)));
  if (!sc.breakdown) throw new Error('The model did not return a score breakdown');
  return sc;
}
