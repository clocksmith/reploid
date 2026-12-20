#!/usr/bin/env node
/**
 * Join a hosted fleet account by the pairing code shown in the browser: `npx reploid join ABCD-EFGH`.
 *
 * This computer creates (or reuses) its own signing key, claims the code with a signature, prints the
 * key's fingerprint and waits while the person confirms that same fingerprint in the browser. After
 * confirmation it writes an owner-only fleet host configuration (`host.json`) that serves and spends
 * under the account, with a local browser bridge the page can claim once with the same code, downloads
 * the model when this computer lacks it, and serves until Ctrl+C. `npx reploid join` without a code
 * starts an already joined computer again.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Readable } from 'node:stream';
import { signAsParticipant } from '../../packages/reploid/src/artifacts/index.js';
import { verifyComputerGrant } from '../../shared/pool/account-root-proof.js';
import { openComputerIdentity } from './computer-identity.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import { openFleetNativeHost, runFleetNativeCommands } from './native-host.js';
import { ACCOUNT_KEY_ID_PATTERN, DEFAULT_SERVICE_ORIGIN, keyFingerprint, normalizePairingCode, pairingClaimBody, pairingPollBody } from '../../shared/pool/fleet-pairing-records.js';

export { DEFAULT_SERVICE_ORIGIN };
export const DEFAULT_BRIDGE_PORT = 18784;
export const DEFAULT_STATE_DIRECTORY = path.join(os.homedir(), '.reploid', 'fleet');
const BRIDGE_CLAIM_MS = 60 * 60 * 1000;

const assert = (ok, message) => { if (!ok) throw Error(message); };
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? Error('Stopped')); }, { once: true });
});

async function writeOwnerFile(file, contents) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, contents, { mode: 0o600 });
  await fs.rename(temporary, file);
}

/** Origin-only service address: HTTPS, or loopback HTTP for local development. */
export function serviceOrigin(value = DEFAULT_SERVICE_ORIGIN) {
  const url = new URL(value);
  assert(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname),
    'The Reploid service must use HTTPS (or loopback HTTP for local development)');
  return url.origin;
}

const expectedAccountKeyOf = (claimed, allowLegacyPairing) => {
  const value = typeof claimed?.accountKeyId === 'string' ? claimed.accountKeyId : '';
  const keyId = ACCOUNT_KEY_ID_PATTERN.test(value) ? value : null;
  assert(keyId || allowLegacyPairing === true, 'The account service did not identify a valid root account key for this pairing');
  return keyId;
};

async function verifiedAccountGrantField(grant, { expectedAccountKeyId = null, expectedComputerId, allowLegacyPairing = false } = {}) {
  if (!expectedAccountKeyId) {
    assert(allowLegacyPairing === true && (grant === undefined || grant === null),
      'The account service did not identify a valid root account key for this pairing');
    return {};
  }
  assert(grant !== undefined && grant !== null, 'The account service confirmed pairing without a signed computer ownership grant');
  await verifyComputerGrant(grant, { expectedAccountKeyId, expectedComputerId });
  return { accountGrant: grant };
}

const isTransientPollError = error => !Number.isInteger(error?.status) || error.status === 429 || error.status >= 500;

async function readPendingJoin(pendingFile, { origin, code, participantId }) {
  try {
    const saved = JSON.parse(await fs.readFile(pendingFile, 'utf8'));
    if (saved?.schema === 'reploid.pending-join/v1' && saved.origin === origin && saved.participantId === participantId
      && typeof saved.pairingId === 'string' && (!code || saved.code === code)) {
      return saved;
    }
  } catch { /* No resumable pending pairing on disk. */ }
  return null;
}

async function clearPendingJoin(pendingFile) {
  await fs.rm(pendingFile, { force: true }).catch(() => { /* Pending pairing file already absent. */ });
}

async function pollUntilConfirmed({ post, identity, pairingId, now, timeoutMs, pollMs, signal, onTerminal = null }) {
  const deadline = now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    assert(now() <= deadline, 'Nobody confirmed this computer in the browser in time. Make a new code and run join again.');
    const pollBody = pairingPollBody({ pairingId, participantId: identity.peerId, at: now(), nonce: randomUUID() });
    let state;
    try {
      state = await post('/v1/fleet/join/status', { ...pollBody, signature: await signAsParticipant(identity, pollBody.schema, pollBody) });
    } catch (error) {
      if (isTransientPollError(error) && now() + pollMs <= deadline) { await sleep(pollMs, signal); continue; }
      if ([403, 404, 410].includes(error?.status)) await onTerminal?.();
      throw error;
    }
    if (state.state === 'confirmed') return state;
    if (['cancelled', 'expired'].includes(state.state)) {
      await onTerminal?.();
      throw Error(`The pairing was ${state.state} in the browser. Make a new code and run join again.`);
    }
    await sleep(pollMs, signal);
  }
}

async function claimOrResumePairing({ pendingFile, origin, code, identity, name, bridgePort, allowLegacyPairing, post, now, onClaimed }) {
  const fingerprint = keyFingerprint(identity.peerId);
  const saved = await readPendingJoin(pendingFile, { origin, code, participantId: identity.peerId });
  if (saved) {
    const expectedAccountKeyId = expectedAccountKeyOf({ accountKeyId: saved.expectedAccountKeyId }, allowLegacyPairing);
    const savedPort = Number.isSafeInteger(saved.bridgePort) ? saved.bridgePort : bridgePort;
    await onClaimed({ fingerprint, expiresAt: saved.expiresAt, pairingId: saved.pairingId, accountKeyId: expectedAccountKeyId });
    return { pairingId: saved.pairingId, code: saved.code, bridgePort: savedPort, expectedAccountKeyId, fingerprint };
  }
  assert(code, 'Enter the eight-character code shown in your browser, for example ABCD-EFGH');
  const claimBody = pairingClaimBody({ code, participantId: identity.peerId, publicJwk: identity.publicJwk, name: String(name).trim().slice(0, 64),
    bridgePort, at: now(), nonce: randomUUID() });
  const claimed = await post('/v1/fleet/join', { ...claimBody, signature: await signAsParticipant(identity, claimBody.schema, claimBody) });
  assert(claimed.fingerprint === fingerprint, 'The service reported another computer’s fingerprint');
  const expectedAccountKeyId = expectedAccountKeyOf(claimed, allowLegacyPairing);
  const resolvedPort = Number.isSafeInteger(claimed.bridgePort) ? claimed.bridgePort : bridgePort;
  await writeOwnerFile(pendingFile, JSON.stringify({
    schema: 'reploid.pending-join/v1', origin, code, pairingId: claimed.pairingId, bridgePort: resolvedPort,
    participantId: identity.peerId, expectedAccountKeyId, expiresAt: claimed.expiresAt
  }) + '\n');
  await onClaimed({ fingerprint, expiresAt: claimed.expiresAt, pairingId: claimed.pairingId, accountKeyId: expectedAccountKeyId });
  return { pairingId: claimed.pairingId, code, bridgePort: resolvedPort, expectedAccountKeyId, fingerprint };
}

function normalizeOptionalCode(entered) {
  if (entered === undefined || entered === null || entered === '') return null;
  const code = normalizePairingCode(entered);
  assert(code, 'Enter the eight-character code shown in your browser, for example ABCD-EFGH');
  return code;
}

function buildJoinedHostConfig({ confirmed, files, pageOrigin, weightsDirectory, stateDirectory, bridgePort, code, grantField, now }) {
  const policy = confirmed.policy;
  return {
    schema: 'reploid.fleet-native/v1',
    computerId: confirmed.computerId,
    name: confirmed.name,
    identityFile: files.identityFile,
    roomId: confirmed.network.roomId,
    roomTokenFile: files.roomTokenFile,
    signalingUrl: confirmed.network.signalingUrl,
    serviceUrl: confirmed.network.serviceUrl,
    origin: pageOrigin,
    maxOutputTokens: policy.maxOutputTokens,
    // Whole-model entries for the models this service credits; weights stay where `reploid serve` keeps them.
    // Each entry carries the output bound a credited provider requires at start (execution-admission.js): the
    // model's own bound when the service names one, never above the policy's maxOutputTokens.
    // A native host executes with Doppler only; without provider the whole-model loader takes the hosted-provider path and stops.
    models: confirmed.models.map(model => ({ model: { id: model.id, identity: model.identity, provider: 'doppler', adapterIdentities: model.adapterIdentities ?? [],
      generation: { ...model.generation, maxTokens: outputBound(model, policy) }, ...(sourceOf(model) ? { source: sourceOf(model) } : {}) },
      directory: path.join(weightsDirectory, model.id), mode: 'whole-model', ...(sourceOf(model) ? { fillFromPeers: true } : {}) })),
    cacheDirectory: path.join(stateDirectory, 'model-cache'),
    browserBridge: { port: bridgePort, tokenFile: files.bridgeTokenFile, origins: [pageOrigin],
      claim: { codeDigest: createHash('sha256').update(code).digest('hex'), expiresAt: now() + BRIDGE_CLAIM_MS } },
    ...grantField,
    // Starting the host serves its first model: without a selected model it joins no room and answers nothing.
    ...(confirmed.models.length ? { initialModel: 0, initialContribution: true } : {}),
    daemon: true
  };
}

/**
 * Claim, wait for confirmation, then write the host configuration. Returns the written paths and identity.
 * `onClaimed({ fingerprint, expiresAt })` runs once the code is claimed, before waiting.
 */
export async function joinFleetByCode({ code: entered, service = DEFAULT_SERVICE_ORIGIN, stateDirectory = DEFAULT_STATE_DIRECTORY,
  name = os.hostname().slice(0, 64) || 'This computer', bridgePort = DEFAULT_BRIDGE_PORT, weightsDirectory = path.join(os.homedir(), '.reploid', 'weights'),
  fetchImpl = fetch, now = Date.now, pollMs = 2000, timeoutMs = 10 * 60 * 1000, signal, allowLegacyPairing = false, onClaimed = () => {} }) {
  const legacyAllowed = allowLegacyPairing === true;
  const code = normalizeOptionalCode(entered);
  assert(path.isAbsolute(stateDirectory), 'Absolute state directory required');
  const origin = serviceOrigin(service);
  const identity = await openComputerIdentity(path.join(stateDirectory, 'identity.json'));
  const pendingFile = path.join(stateDirectory, 'pending-join.json');
  const post = async (route, body) => {
    const response = await fetchImpl(origin + route, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(answer.error || `Reploid service answered ${response.status}`), { code: answer.code, status: response.status });
    return answer;
  };
  const active = await claimOrResumePairing({ pendingFile, origin, code, identity, name, bridgePort, allowLegacyPairing: legacyAllowed, post, now, onClaimed });
  const confirmed = await pollUntilConfirmed({
    post, identity, pairingId: active.pairingId, now, timeoutMs, pollMs, signal,
    onTerminal: () => clearPendingJoin(pendingFile)
  });

  // Verify the signed ownership grant BEFORE writing room or bridge credentials to disk.
  const grantField = await verifiedAccountGrantField(confirmed.grant, {
    expectedAccountKeyId: active.expectedAccountKeyId, expectedComputerId: identity.peerId, allowLegacyPairing: legacyAllowed
  });
  const files = {
    identityFile: path.join(stateDirectory, 'identity.json'),
    roomTokenFile: path.join(stateDirectory, 'room-token'),
    bridgeTokenFile: path.join(stateDirectory, 'browser-bridge-secret'),
    hostFile: path.join(stateDirectory, 'host.json')
  };
  await writeOwnerFile(files.roomTokenFile, confirmed.network.roomToken);
  await writeOwnerFile(files.bridgeTokenFile, randomBytes(32).toString('base64url'));
  // The page that uses this service: the service's own origin unless it runs on another one. The host joins
  // signaling as that page and hands its bridge secret only to it.
  const pageOrigin = confirmed.network.pageOrigin ? serviceOrigin(confirmed.network.pageOrigin) : origin;
  const host = buildJoinedHostConfig({ confirmed, files, pageOrigin, weightsDirectory, stateDirectory, bridgePort: active.bridgePort, code: active.code, grantField, now });
  await writeOwnerFile(files.hostFile, JSON.stringify(host, null, 2) + '\n');
  await clearPendingJoin(pendingFile);
  return { ...files, pageOrigin, computerId: confirmed.computerId, accountLabel: confirmed.accountLabel, participantId: identity.peerId, fingerprint: active.fingerprint, ...grantField };
}

/** The pinned files of a model this release knows, so a computer without them downloads and verifies them on start. */
const sourceOf = model => catalog.find(row => row.id === model.id && row.identity === model.identity)?.source ?? null;

function outputBound(model, policy) {
  const ceiling = policy?.maxOutputTokens, own = model.generation?.maxTokens;
  assert(Number.isSafeInteger(ceiling) && ceiling > 0, 'The service policy names no maxOutputTokens, so a credited answer would have no output bound');
  return Number.isSafeInteger(own) && own > 0 ? Math.min(own, ceiling) : ceiling;
}

/** What a person watching the terminal needs from the host's events: download progress, ready, and faults. */
export function hostProgress({ log, error }) {
  let printed = -10, ready = false, served = false, fault = null;
  return event => {
    const fill = event.modelFill;
    if (fill?.phase === 'start' && fill.bytes > 0) log(`Downloading the model: ${(fill.bytes / 1e9).toFixed(1)} GB`);
    if (fill?.phase === 'piece' && fill.bytes > 0) {
      const percent = Math.min(100, Math.floor(100 * (fill.fetchedBytes + fill.reusedBytes) / fill.bytes));
      if (percent >= printed + 10) { printed = percent - percent % 10; log(`  ${percent}%`); }
    }
    if (event.execution) {
      const offering = event.execution.ready === true && event.execution.offering === true;
      if (offering && !ready) log('Ready. Answering earns credits while this stays open. Press Ctrl+C to stop.');
      ready = offering; served ||= offering;
    }
    // A failed start is thrown to the caller, which prints it once.
    if (served && event.error && event.error !== fault) error(String(event.error));
    if (event.error !== undefined) fault = event.error;
  };
}

async function serveJoined(hostFile, { log, error }) {
  const config = JSON.parse(await fs.readFile(hostFile, 'utf8'));
  for (const entry of config.models) await fs.mkdir(entry.directory, { recursive: true });
  const host = await openFleetNativeHost({ configuration: config, onChange: hostProgress({ log, error }) });
  await runFleetNativeCommands({ host, config, input: Readable.from([]) });
}

async function resumeOrServeJoined({ stateDirectory, values, explicitBridgePort, log, error, serve }) {
  const hostFile = path.join(stateDirectory, 'host.json');
  if (await fs.access(hostFile).then(() => true, () => false)) {
    await serve(hostFile, { log, error });
    return null;
  }
  const pending = await fs.readFile(path.join(stateDirectory, 'pending-join.json'), 'utf8').then(text => JSON.parse(text), () => null);
  assert(pending?.schema === 'reploid.pending-join/v1', 'This computer has not joined an account yet. Run the command your browser shows, for example: npx reploid join ABCD-EFGH');
  const resolvedBridgePort = explicitBridgePort ?? (Number.isSafeInteger(pending.bridgePort) ? pending.bridgePort : DEFAULT_BRIDGE_PORT);
  const resumed = await joinFleetByCode({
    code: pending.code, service: values.service || pending.origin, name: values.name, bridgePort: resolvedBridgePort,
    stateDirectory, ...(values.weights ? { weightsDirectory: path.resolve(values.weights) } : {})
  });
  log(`Paired with ${resumed.accountLabel}. Start again later with: npx reploid join${values.state ? ' --state ' + stateDirectory : ''}`);
  await serve(resumed.hostFile, { log, error });
  return resumed;
}

export async function runJoin(argv = process.argv.slice(2), { log = console.log, error = console.error, serve = serveJoined } = {}) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    service: { type: 'string' }, name: { type: 'string' }, state: { type: 'string' }, 'bridge-port': { type: 'string' }, weights: { type: 'string' } } });
  const stateDirectory = values.state ? path.resolve(values.state) : DEFAULT_STATE_DIRECTORY;
  const explicitBridgePort = values['bridge-port'] === undefined ? null : Number(values['bridge-port']);
  const bridgePort = explicitBridgePort ?? DEFAULT_BRIDGE_PORT;
  assert(Number.isSafeInteger(bridgePort) && bridgePort >= 1024 && bridgePort <= 65535, '--bridge-port must be a port from 1024 to 65535');
  if (positionals.length === 0) return resumeOrServeJoined({ stateDirectory, values, explicitBridgePort, log, error, serve });
  assert(positionals.length === 1, 'Usage: npx reploid join [ABCD-EFGH] [--service https://replo.id] [--name "My laptop"] [--state DIR] [--bridge-port 18784] [--weights DIR]');
  const joined = await joinFleetByCode({ code: positionals[0], service: values.service, name: values.name, bridgePort,
    stateDirectory, ...(values.weights ? { weightsDirectory: path.resolve(values.weights) } : {}),
    onClaimed: ({ fingerprint }) => error(`This computer's fingerprint is ${fingerprint}.\nConfirm that the browser shows the same fingerprint, then choose Confirm there. Waiting…`) });
  log(`Paired with ${joined.accountLabel}. Start again later with: npx reploid join${values.state ? ' --state ' + stateDirectory : ''}`);
  await serve(joined.hostFile, { log, error });
  return joined;
}

const entered = (() => { try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (entered) {
  try { await runJoin(); }
  catch (cause) { console.error(cause.message); process.exitCode = 1; }
}
