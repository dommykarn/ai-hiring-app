# Deploying to AWS (SAM)

`template.yaml` builds the thesis architecture as code:

| Resource | What it does |
|---|---|
| `WebFunction` + `WebUrl` (Lambda function URL, HTTPS) | Serves the web page and the API. Runs `server.mjs` unchanged through `lambda.mjs` `web`. |
| `PipelineFunction` (Lambda) | Runs `processApplication` (summarize, score, filters) for one application. The web function calls it with an async invoke, so candidates do not wait for the AI. |
| `DataTable` (DynamoDB, on-demand) | All records, keys `pk` (collection) and `sk` (id). Point-in-time recovery is on. |
| `ResumeBucket` (S3) | Resume files under `resumes/`. Private, encrypted, HTTPS only. |
| IAM roles (one per function) | Web: DynamoDB Get/Put/Delete/Query on the table, S3 Get/Put on `resumes/*`, invoke the pipeline. Pipeline: DynamoDB Get/Put, and Bedrock only when `AiProvider=bedrock`. |
| Log groups | 30-day retention, so logs don't pile up. |

## What you need
- An AWS account, and the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) signed in (`aws login`). Check with `aws sts get-caller-identity`.
- The [SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html). Check with `sam --version`.
- Node 22.

## Deploy
Run these from the `hiring-app` folder:

    node aws/build.mjs              # makes aws/.build (app code + required npm packages, ~87 MB)
    cd aws
    sam validate --lint
    sam deploy --guided             # first time: stack name e.g. hiring-app, region e.g. ap-southeast-2, answer the parameters

`sam deploy --guided` asks for:
- `AiProvider`: `gemini` (with `GoogleApiKey`), `openai` (with `OpenAiApiKey`), `bedrock` (no key, but enable model access in the Bedrock console), or `mock`.
- `SessionSecret`: a random string of at least 32 characters, e.g. from `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- `AllowRegister`: leave `1` for now.

The `AppUrl` output is the site. Register your HR account there, then lock registration:

    sam deploy --stack-name hiring-app --region ap-southeast-2 --resolve-s3 --capabilities CAPABILITY_IAM --parameter-overrides AllowRegister=0

Parameters you leave out keep their current values. To switch to Gemini, run `aws/set-gemini.ps1` and paste the key when asked.

After code changes: `node aws/build.mjs`, then `sam deploy` from `aws/`.

## Good to know
- `samconfig.toml` stores your parameter answers, including the API key and session secret, in plain text. It is in `.gitignore`. Never commit it.
- The API key is also visible in the Lambda console (environment variables). For a production system, move it to Secrets Manager.
- Resume uploads are limited to 4 MB on AWS, because a function URL accepts at most 6 MB per request and the file travels base64-encoded.
- The optional LangChain PDF/DOCX loaders are not deployed (too large). PDFs use the text the browser extracts, and DOCX uses the built-in reader.
- Rate limits are kept in memory per Lambda instance, so they are looser than on a single server.
- If an application stays on "pending" or shows an error, HR can press Reprocess. The pipeline logs are in CloudWatch under `/aws/lambda/<stack>-pipeline`.
- Cost at thesis scale is about zero: Lambda, DynamoDB on-demand and S3 all have free tiers, and nothing runs while idle.

## Remove
`sam delete` removes the functions, URL, roles and logs. The table and bucket are kept on purpose (`DeletionPolicy: RetainExceptOnCreate`) so data is not lost by accident. Delete them in the console when you are sure: empty the bucket first.

## Tested so far
`node test-lambda.mjs` runs both handlers locally: function URL events in and out, cookies, binary download, the signed async invoke (against a stand-in), the pipeline step, and per-client rate limits. 

Deployed to AWS (Sydney, `ap-southeast-2`, mock mode) on 2026-12-01. Checked live: page and static files, API reads from DynamoDB, HR routes refuse access without login, pipeline Lambda starts and reads the table, bucket is private. Two fictional applications (DOCX and pasted text) also passed live: resume upload to S3, async pipeline, summaries, scores, filters, duplicate and size checks. Gemini then scored both live (pipeline invoked directly, 2.6 to 6.8 s each). The HR ranking page was confirmed by the user. Not checked live yet: the Reprocess button and resume download.

New-style AWS projects (Free plan) allow one region only, chosen by AWS from your country.
