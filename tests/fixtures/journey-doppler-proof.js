/** Start the observer on a dedicated responder browser before it opens the app.
 *  Send one JSON line to stdin with the answer receipt after the request completes.
 */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { getIdentityStorageKey } from '../../shared/identity.js';
import { verifyReceipt } from '../../packages/reploid/src/artifacts/receipt.js';
import { observeBrowserDoppler, readDopplerArchive } from './observe-browser-doppler.js';

const report = { schema: 'reploid.journey-doppler-proof/v1', qualified: false };
let observer;
try {
  const expected = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const { reploidRevision, modelDigest, doppler, origin, endpoint, provider, requestId, timeoutMs = 120000 } = expected;
  if (!/^[0-9a-f]{40}$/.test(reploidRevision) || !/^sha256:[0-9a-f]{64}$/.test(modelDigest)
      || !/^[0-9a-f]{64}$/.test(doppler.sha256) || !provider || !requestId
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) {
    throw new Error('Freeze the Reploid revision, archive SHA-256, model digest, enrolled provider and request ID first');
  }
  const descriptor = execFileSync('git', ['show', `${reploidRevision}:apps/poolday/config/browser-bundle-manifest.json`], {
    cwd: import.meta.dirname, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  const bundle = JSON.parse(descriptor);
  const app = bundle.files.find(row => row.path === 'ui/react/app.js');
  const files = await readDopplerArchive(doppler.archive, doppler.sha256, doppler.version);
  Object.assign(report, { reploidRevision, reploidBundleHash: bundle.bundleHash, modelDigest, provider, requestId,
    doppler: { version: doppler.version, archiveSha256: doppler.sha256 } });
  observer = await observeBrowserDoppler({ endpoint, origin, version: doppler.version, files,
    appEntry: { path: app.path, sha256: app.sha256.slice('sha256:'.length) } });
  const started = Date.now();
  report.observationBeganAt = new Date(started).toISOString();
  console.error('Responder observer ready');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, signal: controller.signal });
  try {
    const { value } = await input[Symbol.asyncIterator]().next();
    if (value === undefined) throw new Error(controller.signal.aborted ? 'Signed answer timed out' : 'Signed answer was not supplied');
    report.answerReceipt = JSON.parse(value);
  } finally {
    clearTimeout(timer);
    input.close();
    process.stdin.pause();
  }
  const responder = await observer.readResponder(provider, Array.from({ length: 64 }, (_, slot) =>
    getIdentityStorageKey(`work-contributor:v1:${slot}`))).catch(error => {
    report.problems = [error.message];
    return null;
  });
  report.responderTargetId = responder;
  report.observation = await observer.snapshot();
  const receipt = report.answerReceipt;
  const signed = await verifyReceipt(receipt);
  report.problems = [...report.problems ?? [], ...report.observation.problems];
  if (!report.observation.loaded.some(row => row.targetId === report.responderTargetId
      && row.path === 'src/index.js' && row.evidence === 'parsed-source')) {
    report.problems.push('The enrolled responder did not parse the pinned Doppler entry');
  }
  if (![2, 3].includes(receipt.version) || !signed.providerValid || receipt.status !== 'completed' || receipt.usage !== 'raw-model-tokens/v1'
      || receipt.cleanup !== 'settled'
      || receipt.provider !== provider || receipt.jobHash !== `request:${requestId}` || receipt.modelIdentity !== modelDigest
      || !Number.isSafeInteger(receipt.timestamp) || receipt.timestamp < started || receipt.timestamp > Date.now()) {
    report.problems.push('Signed answer was not a fresh completion for the pinned request, responder and model');
  }
  report.qualified = report.problems.length === 0;
} catch (error) {
  report.problems = [...report.problems ?? [], error.message];
  if (observer && !report.observation) {
    try { report.observation = await observer.snapshot(); }
    catch (error) { report.problems.push(error.message); }
  }
} finally {
  observer?.close();
  report.completedAt = new Date().toISOString();
  console.log(JSON.stringify(report, null, 2));
  if (!report.qualified) process.exitCode = 1;
}
