// Private whole-model qualification with native WebRTC and an optional second physical host.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import engine from '../../shared/config/doppler-package.json' with { type: 'json' };
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { resolveServedFile } from '../../server/browser-roots.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createNativeParticipant } from '../../server/native-participant-runtime.js';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';
import { createNativeGpuHost } from '../../server/native-gpu-host.js';
import { createNativeWholeModel } from '../../server/native-whole-model.js';
import { createReploidDopplerRuntimeService } from '../../shared/infrastructure/doppler-runtime-service.js';
import { checkCustodyKeyCertificate, CUSTODY_CERTIFICATE_LIFETIME_MS } from '../../packages/reploid/src/artifacts/custody-certificate.js';
import { hostRecord, privateSignaling, remoteMain, remoteProvider, sshArguments, writeFailure } from './inkling-mesh-hosts.mjs';
import { verifyReceipt } from '../../packages/reploid/src/artifacts/receipt.js';
import { canonicalize } from '../../packages/reploid/src/artifacts/canonical-json.js';
import { sha256Hex } from '../../packages/reploid/src/artifacts/signatures.js';
import { verifyDeliveryAttestation } from '../../packages/reploid/src/artifacts/delivery-attestation.js';
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { PublicSwarmServer } from '../../server/public-swarm-server.js';

const base = catalog.find(m => m.id === 'inkling-2-mini-text-bf16-af32');
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const ms = started => Math.round((performance.now() - started) * 100) / 100;
const quiet = { info() {}, debug() {}, warn: console.warn, error: console.error };
const rangeAdapterId = 'inkling-tensor-byte-range-723d55cd6fd306fc';
const rangeInput = { name: 'synthetic.private_mesh_probe', shard: 0, offset: 1200, storedBytes: 21, dtype: 'U8', shape: [21] };

export function swapScenario(id = 'grounded-writer') {
  assert(['grounded-writer', rangeAdapterId].includes(id), 'Unknown private mesh probe adapter: ' + id);
  const adapter = base.availableAdapters.find(entry => entry.id === id);
  assert(adapter && adapter.baseModelIdentity === base.identity, 'Missing exact catalog adapter');
  const range = id === rangeAdapterId;
  const messages = range ? [
    { role: 'system', content: 'Return the HTTP byte range header value as a JSON string to read exactly this tensor from its shard. Offsets start at zero and the last byte in a Range header is inclusive.' },
    { role: 'user', content: JSON.stringify(rangeInput) }
  ] : [{ role: 'user', content: 'Use this note only. The Fern Hall rehearsal moved from Tuesday to Thursday. Tickets are still free. In one sentence tell guests what changed and whether they need to pay.' }];
  const expected = range ? 'bytes=' + rangeInput.offset + '-' + (rangeInput.offset + rangeInput.storedBytes - 1)
    : 'Rehearsal moved to Thursday and tickets are still free.';
  const selection = { adapterId: id, adapterIdentity: adapter.identity, artifactHash: adapter.artifact.hash,
    baseIdentity: base.identity, promptDigest: digest(canonicalize(messages)), expected };
  return { adapter, model: { ...base, adapters: [adapter] }, selection, messages };
}

export function scoreSwapAnswer(selection, content, stopReason) {
  const complete = ['eos-token', 'stop-token', 'stop-sequence'].includes(stopReason) && Boolean(content.trim());
  let matches;
  if (selection.adapterId === rangeAdapterId) {
    try { matches = JSON.parse(content.trim()) === selection.expected; } catch { matches = false; }
  } else {
    matches = /\bThursday\b/i.test(content) && /\b(?:free|no (?:charge|cost)|no need to pay)\b/i.test(content)
      && !/\bnot free\b/i.test(content);
  }
  return { complete, matchesExpected: matches, correct: complete && matches };
}
export async function verifySwapAnswer(result, selection, identities, providerId, requesterId) {
  const { receipt, completion } = result.execution;
  assert.deepEqual(await verifyReceipt(receipt), { providerValid: true, consumerValid: true, valid: true });
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.provider, providerId);
  assert.equal(receipt.consumer, requesterId);
  assert.equal(receipt.inputDigest, selection.promptDigest);
  assert.equal(receipt.outputDigest, await sha256Hex(result.content));
  assert.equal(receipt.modelIdentity, base.identity);
  assert.deepEqual(receipt.adapterIdentities, identities);
  assert.equal(completion.stopReason, receipt.stopReason);
  assert.equal(completion.generatedTokenCount, receipt.outputTokens);
  assert.equal(result.usage.outputTokens, receipt.outputTokens);
  assert(receipt.outputTokens > 0 && receipt.outputTokens <= 64, 'Invalid output token count');
  return scoreSwapAnswer(selection, result.content, completion.stopReason);
}
const has = async (p) => fs.stat(p).then(() => true, e => e.code === 'ENOENT' ? false : Promise.reject(e));
async function validateProvider(modelDirectory, selection) {
  const { adapter } = swapScenario(selection.adapterId);
  assert(modelDirectory, '--model-directory is required on the provider');
  assert.equal(digest(await fs.readFile(path.join(modelDirectory, 'manifest.json'))), base.identity, 'Wrong base manifest');
  for (const row of base.source.files.filter(entry => ['model-shard', 'model-weights', 'tokenizer'].includes(entry.role))) {
    assert.equal((await fs.stat(path.join(modelDirectory, row.path))).size, row.sizeBytes, 'Missing or incomplete ' + row.path);
  }
  assert.equal(await has(path.join(modelDirectory, adapter.artifact.path)), false, 'Provider directory must contain the base only; keep adapter file on the requester');
  for (const name of ['@roamhq/wrtc', 'ws', 'webgpu', 'dopplerx/compat']) assert(import.meta.resolve(name));
}
async function validateInputs(config) {
  const { modelDirectory, adapterFile, report } = config;
  const { adapter, selection } = swapScenario(config.adapterId);
  assert(modelDirectory && adapterFile && report, '--model-directory, --adapter-file and --report are required');
  if (config.providerHost) {
    sshArguments(config);
    assert(path.posix.isAbsolute(modelDirectory), 'Use an absolute model directory on the remote host');
    await privateSignaling(config.signalingUrl);
  } else {
    assert(!config.providerRoot && !config.signalingUrl && !config.providerNode, '--provider-host required for remote settings');
    await validateProvider(modelDirectory, selection);
  }
  const payload = await fs.readFile(adapterFile);
  assert.equal(payload.length, adapter.artifact.sizeBytes);
  assert.equal(digest(payload), adapter.artifact.hash, 'Wrong adapter bytes');
  assert.equal(await has(report), false, 'Choose an unused report path');
  for (const name of ['@roamhq/wrtc', 'ws', 'dopplerx/compat']) assert(import.meta.resolve(name));
}
async function participant(options) {
  const [wrtc, ws] = await Promise.all([import('@roamhq/wrtc'), import('ws')]);
  class RoomSocket extends ws.default { constructor(url) { super(url, { origin: 'http://localhost:8000' }); } }
  return createNativeParticipant({ ...options, rtc: createNativeRtcAdapter(wrtc.default ?? wrtc), WebSocket: RoomSocket,
    maxCacheBytes: 256 * 1024 ** 2, maxSupplyBytes: 160 * 1024 ** 2, logger: quiet,
    getRtcConfig: () => ({ iceServers: [], iceTransportPolicy: 'all' }) });
}
// The file supplier receives this callback only after the exchange verified the acquirer's signed confirmation.
export async function confirmedAdapterTransfer({ getServed, transferId, fullReceiptDigest, file, providerId, providerKey, signal }) {
  let event;
  while (!(event = getServed(transferId))) await wait(25, undefined, { signal });
  const evidence = event.confirmationEvidence;
  assert(evidence, 'No compact signed file-delivery confirmation');
  const { receipt, confirmation, requesterKey, requesterCertificate } = evidence;
  assert.equal(receipt.transferId, transferId);
  assert.equal(receipt.fullReceiptDigest, fullReceiptDigest);
  assert.equal(event.deliveredBytes, file.sizeBytes, 'Supplier did not confirm the exact byte count');
  assert.equal(receipt.receivedBytes, file.sizeBytes);
  assert.deepEqual(receipt.completed, [{ artifactId: file.path, hash: file.hash, sizeBytes: file.sizeBytes }]);
  assert.equal(requesterCertificate?.participantId, providerId);
  assert.equal(requesterCertificate.custodyPeerId, event.peerId);
  assert.equal(requesterCertificate.custodyPublicKey, requesterKey);
  assert.deepEqual(await checkCustodyKeyCertificate(requesterCertificate, { publicJwk: providerKey,
    atMs: Date.parse(confirmation.attestedAt), maxLifetimeMs: CUSTODY_CERTIFICATE_LIFETIME_MS, maxClockSkewMs: 1000 }), []);
  assert(await verifyDeliveryAttestation({ attestation: confirmation, receipt, publicKey: requesterKey, hash: hashDopplerEvidence }));
  return { deliveredBytes: event.deliveredBytes, ...evidence };
}
export function instrumentService(events, service = createReploidDopplerRuntimeService({ loadModule: async () => {
  const loaded = await import('dopplerx/compat');
  assert.equal(loaded.DOPPLER_VERSION, engine.version, 'Runtime differs from Reploid package pin');
  return loaded;
} })) {
  return { ...service, async open(...args) {
    const started = performance.now(), session = await service.open(...args);
    events.push({ operation: 'openBase', durationMs: ms(started) });
    return new Proxy({}, { get(_, key) {
      const value = Reflect.get(session, key, session);
      if (typeof value !== 'function') return value;
      if (!['loadLoRA', 'unloadLoRA'].includes(key)) return value.bind(session);
      return async (...args) => {
        const start = performance.now();
        try { return await value.apply(session, args); }
        finally { events.push({ operation: key, durationMs: ms(start), activeAfter: Boolean(session.activeLoRA) }); }
      };
    } });
  } };
}
async function serve(config, { send, signal, host: machine }) {
  const { model, adapter, selection } = swapScenario(config.selection.adapterId);
  assert.deepEqual(config.selection, selection, 'Requester and provider chose different catalog artifacts or prompts');
  let host;
  const events = [], turns = [], gpu = createNativeGpuHost(() => import('webgpu'));
  const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
  const stop = Promise.withResolvers();
  if (signal.aborted) return;
  const cancel = () => {
    stop.resolve();
    // A lost control channel also cancels preparation and admitted work through the participant's normal close path.
    if (host) void host.close().catch(error => quiet.warn(error.message));
  };
  signal.addEventListener('abort', cancel, { once: true });
  let reserved = 0;
  const privateCustodyPrefill = { supplierId: config.requesterId,
    async authorizeSupplier(certificate) {
      const errors = await checkCustodyKeyCertificate(certificate, { publicJwk: config.requesterPublicJwk, atMs: Date.now(),
        maxLifetimeMs: CUSTODY_CERTIFICATE_LIFETIME_MS, maxClockSkewMs: 1000 });
      return !errors.length && certificate.participantId === config.requesterId;
    },
    reserveDownload(bytes) {
      assert(Number.isSafeInteger(bytes) && bytes > 0 && reserved + bytes <= adapter.artifact.sizeBytes, 'Adapter transfer exceeds its exact byte budget');
      reserved += bytes;
    } };
  // Even if a catalog peer withdraws, adapter acquisition cannot silently turn into an origin download.
  const fetchImpl = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (url, options) => {
    const href = String(url?.url ?? url);
    if ([adapter.artifact.url, adapter.manifest.weightsPath].includes(href)) throw Error('Experiment requires the adapter from the requester');
    return fetchImpl(url, options);
  };
  try {
    const tooling = await import(new URL('tooling/node-file-fetch.js', import.meta.resolve('dopplerx/compat')));
    tooling.installNodeFileFetchShim();
    host = await participant({ ...config.network, model, modelDirectory: config.modelDirectory, identity,
      nativeGpu: request => gpu.open(request), cacheDirectory: config.cacheDirectory, supplyEnabled: false, privateCustodyPrefill,
      executionMode: 'whole-model', createWholeModel(options) {
        const whole = createNativeWholeModel({ ...options, service: instrumentService(events) });
        return { ...whole, async generate(input, onUpdate, controls) {
          const start = performance.now(), offset = events.length;
          const result = await whole.generate(input, onUpdate, controls);
          turns.push({ modelIdentity: result.modelIdentity, adapterIdentities: result.adapterIdentities,
            providerWallMs: ms(start), swaps: events.slice(offset), timing: result.timing || null });
          send({ op: 'turn', data: turns.at(-1) });
          return result;
        } };
      } });
    signal.throwIfAborted();
    send({ op: 'connected', selection, identity: identity.peerId, publicKey: identity.publicJwk, machine });
    const deadline = Date.now() + 120000;
    while (!(host.getFileState({ includeReceipts: false }).offering || []).length) {
      signal.throwIfAborted();
      assert(Date.now() < deadline, 'No adapter file offer from requester within 120 seconds');
      await wait(100);
    }
    const start = performance.now();
    await host.contribute(true);
    assert.deepEqual(host.getState().adapterIdentities, [adapter.identity], 'Runtime failed to qualify the selected adapter identity');
    const receipt = host.getFileState().receipts.find(r => r.completed?.some(c => c.hash === adapter.artifact.hash && c.sizeBytes === adapter.artifact.sizeBytes));
    assert(receipt && receipt.receivedBytes === adapter.artifact.sizeBytes, 'Missing exact peer-transfer receipt; origin or cache cannot qualify this run');
    assert.equal(reserved, adapter.artifact.sizeBytes, 'Exact transfer budget was not consumed');
    send({ op: 'ready', identity: identity.peerId, preparation: { wallMs: ms(start), swaps: [...events],
      transferId: receipt.transferId, fullReceiptDigest: await hashDopplerEvidence(receipt), adapterBytes: receipt.receivedBytes,
      supplierParticipant: config.requesterId, suppliers: receipt.inventories.map(i => i.peerId), observedDigest: receipt.completed.find(c => c.hash === adapter.artifact.hash).hash } });
    await stop.promise;
  } finally {
    signal.removeEventListener('abort', cancel);
    try { await host?.close(); } finally { globalThis.fetch = fetchImpl; }
  }
}

async function measure(config) {
  const { model, adapter, selection, messages } = swapScenario(config.adapterId);
  const selectedHashes = [[], [adapter.identity], [adapter.identity], []];
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-inkling-private-'));
  const signal = AbortSignal.timeout(45 * 60 * 1000);
  let server, signaling, requester, child, stopChild, announce;
  const ready = Promise.withResolvers(), connected = Promise.withResolvers(), turns = [], answers = [];
  const ended = Promise.withResolvers();
  ended.promise.catch(() => {});
  const abortOnTimeout = () => ended.reject(signal.reason);
  signal.addEventListener('abort', abortOnTimeout, { once: true });
  const guarded = p => Promise.race([p, ended.promise]);
  try {
    let signalingUrl = config.signalingUrl;
    if (!config.providerHost) {
      server = http.createServer();
      signaling = new PublicSwarmServer({ logger: quiet });
      server.on('upgrade', (...args) => signaling.handleUpgrade(...args));
      await new Promise((resolve, reject) => { server.on('error', reject); server.listen(0, '127.0.0.1', resolve); });
      signalingUrl = 'ws://127.0.0.1:' + server.address().port + bootstrap.path;
    }
    const network = { roomId: 'reploid-swarm-swap-' + randomUUID(), roomToken: randomBytes(32).toString('hex'), signalingUrl };
    const source = path.join(directory, 'seed');
    await fs.mkdir(source);
    for (const entry of base.source.files.filter(f => ['model-manifest', 'model-piece-index'].includes(f.role))) {
      await fs.copyFile(resolveServedFile(entry.url.slice(1)), path.join(source, entry.path));
    }
    await fs.copyFile(config.adapterFile, path.join(source, adapter.artifact.path));
    const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
    const localHost = await hostRecord();
    const start = { network, selection, modelDirectory: config.modelDirectory, requesterId: identity.peerId,
      requesterPublicJwk: identity.publicJwk, requesterHost: localHost };
    const onMessage = message => {
      if (message.op === 'connected') connected.resolve(message);
      if (message.op === 'ready') ready.resolve(message);
      if (message.op === 'turn') turns.push(message.data);
      if (message.op === 'failed') ended.reject(new Error(message.error));
    };
    let startChild;
    if (config.providerHost) {
      const remote = remoteProvider(config, onMessage);
      child = remote.child;
      stopChild = remote.stop;
      startChild = () => remote.send({ op: 'start', config: start });
    } else {
      child = fork(fileURLToPath(import.meta.url), ['--provider'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      child.on('message', onMessage);
      stopChild = () => { if (child.connected) child.send({ op: 'stop' }); };
      startChild = () => child.send({ ...start, cacheDirectory: path.join(directory, 'provider-cache') });
    }
    child.on('error', error => ended.reject(error));
    child.on('exit', (code, sig) => ended.reject(new Error('GPU provider exited: ' + (sig || code))));
    startChild();
    const remoteHost = await guarded(connected.promise), providerId = remoteHost.identity;
    assert.deepEqual(remoteHost.selection, selection, 'Provider did not confirm the exact probe');
    const served = new Map();
    requester = await participant({ ...network, executionMode: 'whole-model-requester', identity, model, modelDirectory: source, requesterModels: [base],
      onFileServed: event => { if (event.artifact.role === 'adapter') served.set(event.transferId, event); },
      supplyTo: [providerId], nativeGpu: () => { throw Error('Requester has no GPU role'); }, cacheDirectory: path.join(directory, 'requester-cache') });
    await guarded(requester.shareFiles(true));
    announce = setInterval(() => requester.announceFiles(), 1000);
    const prepared = await guarded(ready.promise);
    assert.equal(prepared.identity, providerId);
    const supplierConfirmation = await guarded(confirmedAdapterTransfer({ getServed: id => served.get(id),
      transferId: prepared.preparation.transferId, fullReceiptDigest: prepared.preparation.fullReceiptDigest, file: adapter.artifact, providerId, providerKey: remoteHost.publicKey,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }));
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [providerId] } });
    for (const identities of selectedHashes) {
      let route;
      const deadline = Date.now() + 120000;
      while (!(route = requester.getState().models.find(m => !m.partition && m.identity === base.identity
        && JSON.stringify((m.adapters || []).map(a => a.identity)) === JSON.stringify(identities)
        && Object.values(m.verifiedProviderIdentities ?? {}).includes(providerId)))) {
        assert(Date.now() < deadline, 'Private contributor did not advertise the requested identity');
        await guarded(requester.verifyProviders(AbortSignal.timeout(Math.min(5000, Math.max(1, deadline - Date.now())))));
        await guarded(wait(100));
      }
      let firstVisibleMs = null;
      const start = performance.now();
      const result = await guarded(requester.generate({ threadId: randomUUID(), attemptId: randomUUID(), model: route,
        messages, privacy, settings: { maxOutputTokens: 64 } }, { signal,
        requestApproval: async preview => preview.recipientIdentity === providerId && JSON.stringify(preview.adapterIdentities) === JSON.stringify(identities),
        onDelta: event => { if (firstVisibleMs === null && event.text?.trim()) firstVisibleMs = ms(start); } }));
      assert.equal(result.modelIdentity, base.identity);
      assert.deepEqual(result.adapterIdentities, identities);
      assert.equal(result.execution.providerIdentity, providerId);
      assert(result.content.trim(), 'No visible answer');
      const answerCheck = await verifySwapAnswer(result, selection, identities, providerId, identity.peerId);
      answers.push({ content: result.content, answerCheck, expectedAdapters: identities, wallMs: ms(start), firstVisibleMs,
        completion: result.execution.completion, usage: result.usage, receipt: result.execution.receipt,
        hardware: result.execution.hardware, providerId });
    }
    while (turns.length < answers.length) await guarded(wait(10));
    assert.deepEqual(turns.map(turn => turn.adapterIdentities), selectedHashes, 'Provider reported out-of-order or substituted adapter execution');
    assert(turns.every(turn => turn.modelIdentity === base.identity), 'Provider base identity changed during the run');
    const report = { engine: { version: engine.version, integrity: engine.integrity }, schema: 'reploid.private-inkling-swap/v1', topology: config.providerHost ? 'two SSH-identified hosts, native WebRTC' : 'two OS processes on one host, native WebRTC',
      hosts: { requester: localHost, provider: remoteHost.machine }, requesterId: identity.peerId, providerId,
      repeatChecks: { baseTextMatchesAfterUnload: answers[0].content === answers[3].content,
        adapterTextMatchesOnRepeat: answers[1].content === answers[2].content },
      probe: selection, catalogAdapterId: adapter.id, baseIdentity: base.identity, catalogAdapterIdentity: adapter.identity, fileHash: adapter.artifact.hash,
      preparation: { ...prepared.preparation, supplierConfirmation }, messages, maxOutputTokens: 64,
      turns: answers.map((row, index) => ({ ...row, provider: turns[index] })) };
    await fs.writeFile(config.report, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Saved ' + config.report);
  } finally {
    clearInterval(announce);
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit').catch(() => {});
      stopChild?.();
      const force = setTimeout(() => child.kill('SIGKILL'), 15000);
      try { await exited; } finally { clearTimeout(force); }
    }
    await requester?.close(); signaling?.close(); server?.closeAllConnections?.();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
}
if (process.argv[2] === '--provider' && process.send) {
  const [config] = await once(process, 'message');
  const controller = new AbortController();
  process.once('disconnect', () => controller.abort());
  process.on('message', value => { if (value.op === 'stop') controller.abort(); });
  try { await serve(config, { signal: controller.signal, send: value => process.send(value), host: await hostRecord() }); }
  catch (error) { if (process.connected) process.send({ op: 'failed', error: error.stack || String(error) }); process.exitCode = 1; }
  finally { if (process.connected) process.disconnect(); }
} else if (process.argv[2] === '--provider-stdio') {
  try { await remoteMain(serve, validateProvider); } catch (error) { writeFailure(error); }
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { 'model-directory': { type: 'string' }, 'adapter-file': { type: 'string' },
    'adapter-id': { type: 'string' }, 'provider-host': { type: 'string' }, 'provider-root': { type: 'string' }, 'provider-node': { type: 'string' },
    'signaling-url': { type: 'string' }, report: { type: 'string' }, run: { type: 'boolean' } } });
  const { adapter, selection } = swapScenario(values['adapter-id']);
  const config = { adapterId: values['adapter-id'], modelDirectory: values['model-directory'], adapterFile: values['adapter-file'], report: values.report,
    providerHost: values['provider-host'], providerRoot: values['provider-root'], providerNode: values['provider-node'], signalingUrl: values['signaling-url'] };
  await validateInputs(config);
  if (values.run) await measure(config);
  else console.log(JSON.stringify({ mode: 'offline input check', shardSizesChecked: !config.providerHost, gpuVerified: false, transportVerified: false, baseIdentity: base.identity,
    probe: selection, adapterIdentity: adapter.identity, fileHash: adapter.artifact.hash, bytes: adapter.artifact.sizeBytes }));
}
