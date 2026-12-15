// Asynchronous Lambda invoke (InvocationType=Event), signed with sigv4.mjs like the other AWS calls.
// The web Lambda uses it to hand one application to the pipeline Lambda; Lambda queues the event and returns 202 at once.
// LAMBDA_ENDPOINT can point at a test double.
import { sign } from './sigv4.mjs';

const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';

export async function invokeAsync(functionName, payload) {
  const endpoint = process.env.LAMBDA_ENDPOINT || `https://lambda.${REGION}.amazonaws.com`;
  const canonicalUri = `/2015-03-31/functions/${encodeURIComponent(functionName)}/invocations`;
  const body = JSON.stringify(payload);
  const headers = sign({ service: 'lambda', region: REGION, host: new URL(endpoint).host, canonicalUri, body,
    headers: { 'content-type': 'application/json', 'x-amz-invocation-type': 'Event' } });
  const res = await fetch(endpoint + canonicalUri, { method: 'POST', headers, body });
  if (res.status !== 202) {
    const data = await res.json().catch(() => ({}));
    throw new Error(`Lambda invoke ${res.status}: ${data.message || data.Message || ''}`.trim());
  }
}
