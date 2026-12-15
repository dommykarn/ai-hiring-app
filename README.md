# AI-Assisted Hiring Application

A serverless web app that helps HR screen job applicants with an LLM. Candidates apply with a PDF, DOCX or text resume and track their status
with a code. HR posts jobs and sees candidates ranked by how well they match an "ideal resume", with the reasons behind each score.
Built as the case study for my bachelor's thesis (KOSEN-KMITL) and deployed on AWS. Tested with fictional resumes only.

**Stack:** Node.js 22 (no web framework), LangChain (Gemini or OpenAI, Amazon Bedrock fallback), AWS SAM: Lambda, DynamoDB, S3, IAM.
Plain JavaScript single-page UI. Hand-written SigV4 signing, so the app has no AWS SDK dependency.

## What it does
- **Candidates:** browse open jobs, upload a resume, get a tracking code, check their status. They never see AI scores.
- **AI pipeline (2 LLM calls per application):** read the whole resume into a structured profile (summary, relevant years with the
  calculation, degree, skills, work history, certificates, interview points), then score it against the job's ideal resume as an
  LLM-as-a-judge on 4 criteria (skills, experience, education, extras), each 0-10 with a reason.
- **HR:** ranked candidates with a score breakdown, per-job weights for the 4 criteria (scores update without re-running the AI),
  optional filters (experience, degree, age), a "worth a second look" group for strong candidates removed by one filter,
  side-by-side comparison, status changes, team notes, and the AI summary in English or Thai.
- **Fairness and safety:** the scoring step never sees name, age or contact details; resume text is passed as a prompt variable
  (prompt-injection defence); each company only sees its own data.

## Architecture

```mermaid
flowchart LR
  C[Candidate browser] -->|HTTPS| U[Lambda function URL]
  H[HR browser] -->|HTTPS| U
  U --> W[Web Lambda<br/>server.mjs]
  W -->|resume file| S3[(S3<br/>resumes)]
  W -->|jobs, applications| D[(DynamoDB<br/>single table)]
  W -->|async invoke| P[Pipeline Lambda<br/>pipeline.mjs]
  P -->|1 summarise<br/>2 score| G[Gemini via LangChain]
  P -->|summary, score, filters| D
```

The same `server.mjs` runs locally (JSON file + local folder, or no AI key at all with a keyword fallback) and on Lambda, where
`lambda.mjs` forwards function URL events to it. `aws/template.yaml` defines the whole stack; see `aws/README.md` to deploy.

## Run it locally

    npm install
    cp .env.example .env          # optional: put a GOOGLE_API_KEY (Gemini free tier) or OPENAI_API_KEY in it
    node --env-file=.env server.mjs   # http://127.0.0.1:3000
    npm test                      # 5 suites: API, AWS stand-ins, LangChain wiring, Lambda adapter, evaluation; no real AWS or AI calls

`demo/hiring-demo.html` is a single-file demo that runs in the browser with the keyword fallback (no server, no AI).

## Evaluation
`eval/` compares the AI ranking with rankings from HR professionals on 24 fictional resumes for 2 jobs (Spearman and Kendall correlation,
top-k overlap and precision, yes/no agreement at score 70, run-to-run stability). The prompts are frozen before any HR answer is collected.
See `eval/README.md`.

## How it maps to the thesis
| Thesis | Here |
|---|---|
| Use cases (Fig 3.1): Submit Resume, Track Status / Post Job, View Ranked Candidates, Manage Status | `public/app.js` pages, `server.mjs` routes |
| Parse & Summarize Resume | `llm.mjs` `summarizeResume` (fixed prompt template, structured JSON) |
| Score & Rank (LLM-as-a-judge vs ideal resume) | `llm.mjs` `scoreAgainstIdeal`; rank computed in `server.mjs` |
| Filters: experience, age, degree | `logic.mjs` `applyFilters`, set per job |
| ER diagram (Fig 3.2) | collections in `db.mjs`: companies, hr_users, jobs, candidates, resumes, summaries, applications, scores |
| S3 / DynamoDB / IAM / Lambda | `files.mjs` (S3), `db.mjs` (DynamoDB), `aws/template.yaml` (IAM, both Lambdas), `pipeline.mjs` `processApplication` |

HR login is email + password (scrypt, signed cookie) for now; Amazon Cognito is the next step.

## AI with LangChain (Gemini or ChatGPT)
Both AI steps (summarise, then score against the ideal resume) are LangChain chains in `llm.mjs`:
`ChatPromptTemplate -> chat model -> StringOutputParser`, then the JSON is validated. The resume text is passed as a prompt *variable*, so
braces or "{instructions}" inside a resume are never treated as template syntax.
What HR sees (prompts in `logic.mjs`, since 2026-12-10):
- Summary step: a 4-6 sentence summary, relevant years with the calculation, highest degree, skills, work history (each role marked relevant / partly / not relevant), education, certificates, languages, highlights, and points to check in the interview.
- Scoring step: the judge gives four sub-scores from 0 to 10, each with a reason: key skills, experience, education, and projects/certificates/other. The app combines them with fixed weights (`SCORE_WEIGHTS`: 40 / 35 / 10 / 15) into the 0-100 score. HR can change the weights per job (they must add up to 100); scores are recomputed from the saved sub-scores without calling the AI again, and the evaluation uses the default weights. Languages and interview points are shown to HR but never sent to the scoring step; name and age never are.
- Language: each job can set the AI summary language (same as the resume, English or Thai). Unset, the frozen prompt is used unchanged; a set language adds one line to the system message. A job can also show candidates a resume-language request; it is only a note, other languages are still accepted.
- Gemini runs in JSON mode with a schema for each step (`SUMMARY_SCHEMA`, `SCORE_SCHEMA`), and busy or rate-limit errors (429/503) are retried.

Optional: `loaders.mjs` reads PDF/DOCX with LangChain's `PDFLoader`/`DocxLoader` when `@langchain/community` is installed; otherwise the built-in readers are used.

    npm install                                   # installs the LangChain packages
    cp .env.example .env                          # then put ONE key in it
    node --env-file=.env server.mjs

- `GOOGLE_API_KEY` -> Gemini (`ChatGoogle` from `@langchain/google`). Get a key in Google AI Studio; it has a free tier. `GEMINI_MODEL` (default `gemini-flash-latest`).
- `OPENAI_API_KEY` -> ChatGPT (`ChatOpenAI`). `OPENAI_MODEL` (default `gpt-4o-mini`). The OpenAI API is pay-as-you-go, not free.
- `LLM_PROVIDER=gemini|openai|bedrock|mock` forces a choice. With no key at all the app falls back to the keyword matcher.
- Free tiers allow only a few requests per minute, so calls run one at a time with a pause (`LLM_MIN_INTERVAL_MS`, default 1500) and retry on 429 errors.
  One application = 2 calls.
- **Privacy:** on Gemini's free tier Google may use your prompts to improve its products. Use made-up resumes for testing. For real candidates use a paid
  tier (or Bedrock) where your data is not used for training, and tell applicants an AI reads their resume.

Verified with real Gemini runs through LangChain (`ChatGoogle` from `@langchain/google/node`). `test-langchain.mjs` still uses small stand-ins, so it runs without a key.

## Modes (environment variables)
- No API key: keyword matcher instead of an LLM, JSON-file storage, resumes in `data/uploads`.
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (+ `AWS_SESSION_TOKEN`), `AWS_REGION`: LLM via Amazon Bedrock (only if no Gemini/OpenAI key is set, or `LLM_PROVIDER=bedrock`). `BEDROCK_MODEL_ID` (default
  `anthropic.claude-3-haiku-20240307-v1:0`; enable model access in the Bedrock console).
- `DYNAMODB_TABLE`: store data in DynamoDB. Create once (keys `pk`, `sk`, both strings):

      aws dynamodb create-table --table-name hiring-app \
        --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
        --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE --billing-mode PAY_PER_REQUEST
- `S3_BUCKET`: store resume files in S3 (private bucket, block public access).
- `SESSION_SECRET` (long random string; required in practice, otherwise logins reset on restart), `COOKIE_SECURE=1` behind HTTPS,
  `ALLOW_REGISTER=0` once your HR accounts exist, `HOST`/`PORT`.

Minimum IAM for the app: `bedrock:InvokeModel` (that model), `dynamodb:GetItem/PutItem/Query` (that table),
`s3:PutObject/GetObject` on `arn:aws:s3:::<bucket>/resumes/*`.

## Privacy and fairness choices
- The scoring step never receives name, age or contact details; it sees only the AI summary facts and skills.
- Age filtering is optional and off by default (can be unlawful or unfair in some places). Missing values are flagged "Needs review", not rejected.
- Candidates never see scores. A person makes every hiring decision; the UI says so.
- Resume text is treated as untrusted input in both prompts (prompt-injection defence).
- Every HR route is scoped to the logged-in company; other companies' records return 404.

## Known gaps
No email notifications, no account recovery, in-memory rate limits (single instance only), no virus scan on uploads, and collection scans
instead of DynamoDB indexes (fine for a prototype). AWS calls are signed by hand in `sigv4.mjs`; the tests use stand-ins, and the full flow (apply, S3, pipeline Lambda, Gemini, DynamoDB) was checked on the deployed stack.
