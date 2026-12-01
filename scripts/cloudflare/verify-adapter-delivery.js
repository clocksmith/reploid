#!/usr/bin/env node
// Production transport qualification. Signs synthetic downloads locally; creates no assignments.
// From the repo root: node scripts/cloudflare/verify-adapter-delivery.js --secret-file <private-file>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { unstable_readConfig as readConfig } from 'wrangler';
import { createR2AdapterSigner } from '../../server/cloudflare/api/adapter-delivery.js';
import { API_WORKER_CONFIG } from './api-bundle.js';

const { values } = parseArgs({ options: { 'secret-file': { type: 'string' } } });
if (!values['secret-file']) throw new Error('Pass --secret-file <private-file>');
const config = readConfig({ config: API_WORKER_CONFIG });
const bucket = config.r2_buckets.find(binding => binding.binding === 'ADAPTER_ARTIFACTS')?.bucket_name;
assert.ok(bucket && bucket === config.vars.ADAPTER_ARTIFACT_BUCKET, 'Adapter bucket binding and signer configuration disagree');
const env = { ...config.vars, ADAPTER_ARTIFACTS: { get: true },
  ADAPTER_DOWNLOAD_SECRET: readFileSync(values['secret-file'], 'utf8').trim() };
const sign = createR2AdapterSigner(env);
assert.ok(sign, 'Missing or invalid adapter signer configuration');
const { token } = JSON.parse(execFileSync('npx', ['wrangler', 'auth', 'token', '--json'], { stdio: ['ignore', 'pipe', 'inherit'] }));
assert.ok(token, 'Wrangler must be logged in to manage the fixture');

const object = 'qualification/' + randomUUID() + '/fixture.bin';
const managementUrl = 'https://api.cloudflare.com/client/v4/accounts/' + config.account_id + '/r2/buckets/' + bucket + '/objects/' + object;
const manage = (method, body) => fetch(managementUrl, { method, body, headers: { Authorization: 'Bearer ' + token },
  redirect: 'error', signal: AbortSignal.timeout(20000) });
const payload = Buffer.from('Synthetic Reploid adapter ' + randomUUID());
async function upload() {
  const response = await manage('PUT', payload);
  assert.equal(response.status, 200, 'Upload failed');
  const { result } = await response.json();
  assert.match(result.version, /^[\w-]{32}$/, 'R2 did not provide an upload version');
  return { provider: 'r2', bucket, object, version: result.version };
}

const workerRequest = (url, method = 'GET') => fetch(url, { method, redirect: 'error',
  headers: { Origin: 'https://replo.id' }, signal: AbortSignal.timeout(20000) });
const receipt = {};
try {
  const origin = await upload();
  const signed = await sign({ origin });
  const valid = await workerRequest(signed.url);
  receipt.valid = valid.status;
  assert.equal(valid.status, 200, 'Valid capability failed');
  assert.deepEqual(Buffer.from(await valid.arrayBuffer()), payload);
  assert.equal(valid.headers.get('access-control-allow-origin'), 'https://replo.id');
  assert.match(valid.headers.get('cache-control') || '', /no-store/);

  const tampered = new URL(signed.url);
  tampered.searchParams.set('key', object + '.other');
  receipt.tampered = (await workerRequest(tampered)).status;
  assert.equal(receipt.tampered, 403, 'Tampered capability accepted');
  const expired = await createR2AdapterSigner(env, () => Date.now() - 360000)({ origin });
  receipt.expired = (await workerRequest(expired.url)).status;
  assert.equal(receipt.expired, 403, 'Expired capability accepted');
  receipt.wrongMethod = (await workerRequest(signed.url, 'POST')).status;
  assert.equal(receipt.wrongMethod, 405, 'Wrong HTTP method accepted');

  // Identical replacement bytes have the same ETag but a distinct R2 upload version.
  const replacement = await upload();
  assert.notEqual(replacement.version, origin.version);
  receipt.overwritten = (await workerRequest(signed.url)).status;
  assert.equal(receipt.overwritten, 412, 'A capability for a replaced version remained usable');
  const fresh = await workerRequest((await sign({ origin: replacement })).url);
  assert.equal(fresh.status, 200);
  assert.deepEqual(Buffer.from(await fresh.arrayBuffer()), payload);
  receipt.replacement = fresh.status;
} finally {
  const response = await manage('DELETE');
  assert.ok(response.ok, 'Could not remove synthetic object ' + object);
  receipt.afterDelete = (await manage('GET')).status;
  assert.equal(receipt.afterDelete, 404, 'Cleanup failed for ' + object);
}
// Never include signed URLs, bearer tokens, keys, or raw management responses.
console.log(JSON.stringify({ bucket, ...receipt }));
