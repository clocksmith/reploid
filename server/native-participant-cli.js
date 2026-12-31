import { nativeWeightSupplyMode, participantOptions, participantHelp } from './native-participant-options.js';
import { resolveNativeRtcConfig } from './native-rtc-auto.js';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import path from 'node:path';
import models from '../shared/config/chat-models.json' with { type: 'json' };
import { createContributorReleaseCheck } from '../shared/config/model-release.js';
import { findCatalogModel } from './native-model-names.js';
import bootstrap from '../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { readNativeModelConfiguration, catalogWholeRuntime } from './native-model-config.js';
import { openNativeOwnerControls, nativeOwnerStatus, NO_OWNER_POLICY } from './native-owner/controls.js';
import custodyPolicy from '../shared/config/chat-files.json' with { type: 'json' };
import fs from 'node:fs/promises';
import { selectPartitionPlan } from '../shared/host/work-partition-plan.js';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { installedPackageDirectory, nativeShaderCacheIdentity, openNativeShaderCache } from './native-shader-cache.js';
import dopplerPin from '../shared/config/doppler-package.json' with { type: 'json' };
import policy from '../shared/config/partition-policy.json' with { type: 'json' };
import { createSigningIdentity } from '../packages/reploid/src/artifacts/index.js';
import { openNativeReadinessLog } from './native-readiness-log.js';
import { openNativeStepTimingLog } from './native-step-timing-log.js';
import { createGpuKeepAwake, KEEP_AWAKE_MS } from './native-gpu-keep-awake.js';
import { createSendFollowUpOption } from './native-send-follow-ups.js';
import { createReadinessRecorder } from '../packages/reploid/src/measurement/index.js';
import { createChangeOnlyLog } from './native-change-log.js';
import { createPublicWebWorker } from './public-web-worker.js';
import { sha256Hex } from './hashing.js';
import { requireValue } from './native-host-utils.js';
import { createServingWatch, summarizeNativeNetwork, summarizeNativePartitionState } from './native-participant-state.js';
import { createNativeRtcAdapter } from './native-rtc-adapter.js';
import { createNativeGpuHost } from './native-gpu-host.js';
import { nativeStageSelection } from './native-ordered-shortcut.js';
import { nativeExitStatus, openStartRecovery } from './native-start-recovery.js';
import { createIntroductionContactStore, readNativeIntroductions } from './native-introductions.js';
import { createNativeParticipant } from './native-participant-runtime.js';
import { createNativeShutdown } from './native-shutdown.js';
import { createUpgradeGate, openUpgradeControl } from './native-upgrade-control.js';
import { resolveNativeRoomToken } from './native-room-token.js';
import { openNativeRuntimeSource, assertNativeRuntimeSourceMode } from './native-runtime-source.js';
import { openOwnerPairing } from './circles/owner-pairing.js';
import { openCircleInvites } from './circles/invites.js';
import { createGuestAccess } from './circles/guest-access.js';
import { createOwnerPairingTerminal, ownerPairingPrompt } from './circles/owner-pairing-terminal.js';
import { ownerPairingRoomId, ownerPairingRoomMarker } from '../packages/reploid/src/transport/index.js';
import { engine } from './engine/index.js';

/** How long a failed model's shutdown may take before the process ends anyway. */
const FAILED_EXIT_MS = 30000;

/** `quiet` is for a one-shot caller that reports the outcome itself: transport warnings are dropped, errors still print. */
function resolveCliAdapters(model, adapterIds) {
  const seen = new Set();
  return adapterIds.filter(id => !seen.has(id) && seen.add(id)).map(id => {
    const adapter = model.availableAdapters?.find(entry => entry.id === id);
    requireValue(adapter && adapter.baseModelIdentity === model.identity, 'Adapter is not authorized for this exact base artifact');
    return structuredClone(adapter);
  });
}


/** The catalog this process uses: `--plan <name>` swaps the model's default pinned plan for another the catalog pins. */
function nativePlanModels(values, models) {
  if (values.plan === undefined) return models;
  if (values['model-config'] !== undefined || values['execution-mode'] === 'whole-model' || values.canonical) {
    throw Error('--plan selects a pinned catalog partition; it cannot be combined with --model-config, whole-model or canonical execution.');
  }
  return selectPartitionPlan(models, values.model, values.plan);
}

export async function main({ argv, runOnce, anyModel = false, quiet = false } = {}) {
  const { values } = parseArgs({ ...(argv === undefined ? {} : { args: argv }), options: participantOptions });
  if (values.help) {
    console.log(participantHelp);
    return;
  }
  requireValue(values.contribute || values['share-files'] || values['connect-only'], 'Choose --contribute, --share-files or --connect-only explicitly');
  const supplyMode = nativeWeightSupplyMode(values);
  const releaseDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const { version: reploidVersion } = JSON.parse(await fs.readFile(path.join(releaseDirectory, 'package.json'), 'utf8'));
  requireValue(!values['web-search'] || !values['browser-search-profile'], 'Choose one search service');
  requireValue(!values['no-browser-search'] || !values['browser-search-profile'], '--no-browser-search cannot be combined with --browser-search-profile');
  if (values.contribute) requireValue(values['gpu-module'], '--gpu-module is required for compute');
  requireValue(values['readiness-log'] === undefined || values.contribute && path.isAbsolute(values['readiness-log']),
    '--readiness-log requires --contribute and an absolute file path');
  // The computer that starts a split run always holds its first stage, so it contributes too.
  requireValue(values['step-timing-log'] === undefined || values.contribute && path.isAbsolute(values['step-timing-log']),
    '--step-timing-log requires --contribute and an absolute file path');
  requireValue(!values['gpu-keep-awake'] || values.contribute, '--gpu-keep-awake requires --contribute');
  requireValue(!values['gpu-fewer-polls'] || values.contribute, '--gpu-fewer-polls requires --contribute');
  const keepAwakeMs = values['gpu-keep-awake-ms'] ?? String(KEEP_AWAKE_MS.usual);
  requireValue(values['gpu-keep-awake-ms'] === undefined || values['gpu-keep-awake'], '--gpu-keep-awake-ms requires --gpu-keep-awake');
  requireValue(/^[1-9][0-9]*$/.test(keepAwakeMs) && Number(keepAwakeMs) >= KEEP_AWAKE_MS.least && Number(keepAwakeMs) <= KEEP_AWAKE_MS.most,
    `--gpu-keep-awake-ms must be a whole number from ${KEEP_AWAKE_MS.least} to ${KEEP_AWAKE_MS.most}`);
  requireValue(!values['send-follow-ups'] || values.contribute, '--send-follow-ups requires --contribute');
  const supplyTo = values['supply-to'];
  if (supplyTo !== undefined) requireValue(supplyMode !== 'off', '--supply-to requires file sharing');
  let maxCacheBytes;
  if (values['cache-limit-gib'] !== undefined) {
    const value = values['cache-limit-gib'];
    maxCacheBytes = Number(value) * 2 ** 30;
    requireValue(values['runtime-source-config'] === undefined && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(maxCacheBytes),
      '--cache-limit-gib requires a positive whole number of GiB and a piece cache');
  }
  let maxSupplyBytes;
  if (values['supply-limit-gib'] !== undefined) {
    const value = values['supply-limit-gib'];
    maxSupplyBytes = Number(value) * 2 ** 30;
    requireValue(supplyMode !== 'off' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(maxSupplyBytes),
      '--supply-limit-gib requires file sharing and a positive whole GiB allowance');
  }
  for (const name of ['model', 'model-directory', 'identity-file', 'rtc-module', 'ws-module']) requireValue(values[name], '--' + name + ' is required');
  // Signaling refuses any other name with a bare 400, which the client would retry forever.
  requireValue(values.room === undefined || values.room === bootstrap.publicRoomId || ownerPairingRoomId(values.room),
    '--room must start with reploid-swarm- followed by letters, digits, hyphens or underscores, for example reploid-swarm-lab');
  // A model reissued under a new name is still selected by the name it replaced.
  values.model = findCatalogModel(models, values.model)?.id ?? values.model;
  requireValue(values['execution-mode'] === undefined || ['partition', 'whole-model'].includes(values['execution-mode']), 'Unknown native execution mode');
  const upgradeSocket = values['upgrade-socket'];
  requireValue(upgradeSocket === undefined || !runOnce && values.contribute && values['execution-mode'] === 'whole-model',
    '--upgrade-socket requires a whole-model contributor');
  let refreshUpgradeAdvertisement = () => {};
  const upgradeGate = upgradeSocket ? createUpgradeGate(() => refreshUpgradeAdvertisement()) : null;
  requireValue(values['execution-mode'] !== 'whole-model' || !values.canonical && !values['ordered-config'] && !values['readiness-log']
    && !values['step-timing-log'] && !values['gpu-keep-awake'] && !values['send-follow-ups'], 'Whole-model execution cannot inherit ordered, canonical, stage-readiness, step-timing, GPU keep-awake or send follow-up configuration');
  if (values['owner-pairing']) requireValue(!runOnce && process.stdin.isTTY && process.stderr.isTTY
    && values.contribute && values['execution-mode'] === 'whole-model' && values.room && values.room !== bootstrap.publicRoomId,
  'Owner pairing requires an interactive terminal and a private whole-model host');
  // Before source-runtime, identity, provider or connection side effects; read once.
  const roomToken = await resolveNativeRoomToken(values);
  const getRtcConfig = resolveNativeRtcConfig(values);
  let sourceRuntime = null;
  if (values['runtime-source-config'] !== undefined) {
    assertNativeRuntimeSourceMode({ roomId: values.room, publicRoomId: bootstrap.publicRoomId,
      executionMode: values['execution-mode'], canonical: values.canonical, earning: values['earning-config'], model: {} });
    requireValue(values.contribute && !values['share-files'] && !values['cache-directory'] && !values.adapter?.length,
      'Runtime source config requires compute without file sharing, cache directory or adapter selection');
    sourceRuntime = await openNativeRuntimeSource(values['runtime-source-config']);
  }
  let configuredModels = nativePlanModels(values, models);
  if (values['model-config'] !== undefined) {
    requireValue(values.room && values.room !== bootstrap.publicRoomId,
      'Operator model configuration requires an explicit private room; public routes require reviewed catalog/release approval');
    configuredModels = [await readNativeModelConfiguration(values['model-config'], {
      modelId: values.model, modelDirectory: values['model-directory'], models,
      ...(sourceRuntime ? { loadRuntime: async () => sourceRuntime.runtime } : {}),
    })];
  }
  const selected = configuredModels.find(row => row.id === values.model);
  if (sourceRuntime) assertNativeRuntimeSourceMode({ roomId: values.room, publicRoomId: bootstrap.publicRoomId, model: selected });
  const identityFile = path.resolve(values['identity-file']);
  let orderedConfig = null;
  if (values['ordered-config']) {
    requireValue(!values.canonical && path.isAbsolute(values['ordered-config']), 'Ordered config requires an absolute file path and ordinary execution');
    orderedConfig = JSON.parse(await fs.readFile(values['ordered-config'], 'utf8'));
    requireValue(orderedConfig && typeof orderedConfig === 'object', 'Ordered config requires an explicit configuration object');
  }
  let { model, ordered } = nativeStageSelection(selected, values, orderedConfig);
  if (values.adapter?.length) model = { ...model, adapters: resolveCliAdapters(model, values.adapter) };
  // A catalog entry's whole-model gather policy remembers verified pieces beside this provider's identity.
  if (values['model-config'] === undefined && model.wholeRuntime !== undefined) {
    model = { ...model, wholeRuntime: catalogWholeRuntime(model, path.dirname(identityFile)) };
  }
  if (sourceRuntime) assertNativeRuntimeSourceMode({ roomId: values.room, publicRoomId: bootstrap.publicRoomId, model });
  // Automatic relay setup creates local state and contacts the issuer. Validate the plan and local limits first.
  if (getRtcConfig) await getRtcConfig();
  let logNetwork = () => {}, observeReadiness = () => {};
  const owner = values['owner-policy'] === undefined ? null : await openNativeOwnerControls({ file: values['owner-policy'],
    // An owner decision changes admitted capacity without a partition notification.
    custody: custodyPolicy, onChange: () => { logNetwork(); observeReadiness(); },
    // Doppler's application GPU buffer accounting; null until compute opens a device.
    readGpuBuffers: values.contribute ? async () => (sourceRuntime === null
      ? await engine.load('memory', ['inspectDeviceMemory']) : sourceRuntime.runtime).inspectDeviceMemory() : null });
  const moduleSpecifier = value => {
    requireValue(path.isAbsolute(value) || ['@roamhq/wrtc', 'ws', 'webgpu'].includes(value),
      'Native modules require an operator-selected absolute local path or supported package name');
    return path.isAbsolute(value) ? pathToFileURL(value).href : value;
  };
  requireValue(values['shader-cache-root'] === undefined || values.contribute, '--shader-cache-root requires --contribute');
  // Starts that keep failing are spaced out here, before this process opens a GPU, a cache or a connection.
  const recovery = runOnce || !values.contribute ? null : await openStartRecovery({
    file: identityFile.replace(/\.json$/, '') + '-starts.json', subject: [model.id, model.identity, reploidVersion, releaseDirectory].join(' '),
    onWait: ({ failures, delayMs }) => console.error(`The last ${failures} starts did not last. Waiting ${Math.round(delayMs / 1000)} s before loading the model.`),
    onError: error => console.error('Start count not written:', error.code || error.message) });
  // A stop asked for before this host can shut down in order is not a failed start: forget it, then let the signal act.
  const early = new AbortController();
  const stopEarly = signal => { early.abort(); void recovery.forget().finally(() => process.kill(process.pid, signal)); };
  const watchEarlyStop = method => { if (recovery) for (const signal of ['SIGINT', 'SIGTERM']) process[method](signal, stopEarly); };
  watchEarlyStop('once');
  if (recovery && !await recovery.wait(early.signal)) { owner?.close(); return; }
  // Bound before any native module loads, so MESA_SHADER_CACHE_DIR is set before the Vulkan driver initializes.
  let shaderCache = null;
  if (values.contribute && (process.platform === 'linux' || values['shader-cache-root'] !== undefined)) {
    const gpuModule = values['gpu-module'];
    const { key, identity: cacheIdentity } = await nativeShaderCacheIdentity({
      runtime: sourceRuntime ? { directory: sourceRuntime.directory, sourceIdentity: sourceRuntime.receipt }
        : { directory: await installedPackageDirectory(engine.packageEntry(), engine.name),
          archiveIntegrity: dopplerPin.integrity },
      provider: { module: gpuModule, directory: await installedPackageDirectory(fileURLToPath(import.meta.resolve(moduleSpecifier(gpuModule))),
        path.isAbsolute(gpuModule) ? null : gpuModule) },
      program: { model, policy, stage: Number.isSafeInteger(ordered?.stage?.index) ? ordered.stage.index : null, canonical: values.canonical } });
    shaderCache = await openNativeShaderCache({ root: values['shader-cache-root'] ?? path.join(path.dirname(identityFile), 'shader-cache'),
      key, identity: cacheIdentity, onEvent: event => console.log(JSON.stringify({ event: 'shader-cache', ...event })) });
  }
  let identity;
  try { identity = JSON.parse(await fs.readFile(identityFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error;
    identity = await createSigningIdentity({ algorithm: 'Ed25519' });
    await fs.mkdir(path.dirname(identityFile), { recursive: true, mode: 0o700 });
    await fs.writeFile(identityFile, JSON.stringify(identity), { flag: 'wx', mode: 0o600 }); }
  const importModule = value => { moduleSpecifier(value); return import(path.isAbsolute(value) ? pathToFileURL(value).href : value); };
  const [rtcModule, wsModule] = await Promise.all([importModule(values['rtc-module']), importModule(values['ws-module'])]);
  const rtc = createNativeRtcAdapter(rtcModule.default || rtcModule);
  const Socket = wsModule.default || wsModule.WebSocket;
  class HostWebSocket extends Socket { constructor(url) { super(url, { origin: values.origin || 'http://localhost:8000' }); } }
  let knownComputers = null;
  if (values.introductions !== undefined) {
    requireValue(path.isAbsolute(values.introductions), '--introductions requires an absolute file path');
    const { listen, routes } = await readNativeIntroductions(values.introductions, { WebSocket: HostWebSocket });
    // A one-shot request enters through other computers; it is not up long enough to let others in.
    knownComputers = { listen: runOnce ? null : listen, routes, store: createIntroductionContactStore(identityFile.replace(/\.json$/, '') + '-contacts.json') };
  }
  // The backend report names every backend tried, the required features each lacked and the one chosen.
  const gpuHost = createNativeGpuHost(() => importModule(values['gpu-module']), { fewerPolls: values['gpu-fewer-polls'],
    onBackend: report => { if (!runOnce) console.log(JSON.stringify({ event: 'gpu-backend', ...report })); },
    ...(sourceRuntime ? { loadTooling: async () => sourceRuntime.tooling } : {}) });
  // Optional readiness records (reploid.readiness-span/v1, reploid.stage-admission/v1) for the utilization CLI;
  // identities, times and slot counts only. The session starts here, before any stage is prepared.
  const readinessLog = values['readiness-log'] === undefined ? null : await openNativeReadinessLog({ file: values['readiness-log'],
    onError: error => console.error('Readiness record not written:', error.code || error.message) });
  const readiness = readinessLog && createReadinessRecorder({ participantId: identity.peerId, host: 'node', write: readinessLog.write });
  const stepTiming = values['step-timing-log'] === undefined ? null : await openNativeStepTimingLog({ file: values['step-timing-log'],
    onError: error => console.error('Step timing not written:', error.code || error.message) })
    .catch(async error => { await readinessLog?.close(); throw error; });
  const closeReadiness = async reason => { readiness?.close(reason); await Promise.all([readinessLog?.close(), stepTiming?.close()]); };
  // Optional earning: signs this host in, registers its identity as a native device, records the owner policy
  // and claims settled work under service-authored offers (native-earning.js); state lives beside the identity.
  if (values['earning-config']) requireValue(owner, '--earning-config requires --owner-policy');
  const earning = values['earning-config'] ? await import('./native-earning.js').then(async native => native.openNativeEarning({
    settings: await native.readNativeEarningFile(values['earning-config']), identity, ownerAuthorization: { policy: owner.policy, digest: owner.digest },
    storage: native.createNativeEarningStorage(path.join(path.dirname(identityFile), 'earning-state.json')) }))
    .catch(async error => { owner?.close(); await shaderCache?.close(); await closeReadiness('startup-failed'); throw error; }) : null;
  // Status lines only when their content changes, plus a periodic heartbeat (policy.statusHeartbeatMs).
  const statusLog = createChangeOnlyLog({ heartbeatMs: policy.statusHeartbeatMs, write: line => { if (!runOnce) console.log(line); } });
  let webWorker = null;
  if (values['web-search']) {
    webWorker = createPublicWebWorker();
  } else if (values['browser-search-profile']) {
    webWorker = await import('./browser-web-worker.js')
      .then(module => module.openBrowserWebWorker({ profileDirectory: values['browser-search-profile'] }))
      .catch(async error => { owner?.close(); await shaderCache?.close(); await closeReadiness('startup-failed'); throw error; });
  } else if (!runOnce && !values['no-browser-search']) {
    webWorker = await import('./browser-web-worker.js').then(module => module.openDefaultWebWorker({
      profileDirectory: path.join(path.dirname(identityFile), 'browser-search-profile') }));
  }
  let failServing = () => {};
  const watchServing = createServingWatch(error => failServing(error), { contributing: values.contribute === true });
  let ownerPairing, guestInvites, guestAccess;
  try {
    if (values['owner-pairing']) {
      ownerPairing = await openOwnerPairing({ file: path.join(path.dirname(identityFile), 'owner-pairing.sqlite'),
        hostParticipantId: identity.peerId, onRequest: request => console.error(ownerPairingPrompt(request)),
        onDiagnostic: receipt => console.log(JSON.stringify({ event: 'connection-echo-received', ...receipt })) });
      // A paired host can also invite guests; each invite admits one device within its limits.
      guestInvites = await openCircleInvites({ file: path.join(path.dirname(identityFile), 'circle-invites.sqlite'),
        // Guests are strangers: the host is named by its peer ID, never by this machine's host name.
        hostPeerId: identity.peerId });
      guestAccess = createGuestAccess({ invites: guestInvites, hostParticipantId: identity.peerId,
        onJoin: () => console.error('A guest opened your link.') });
    }
  } catch (error) {
    ownerPairing?.close(); guestInvites?.close();
    owner?.close(); await shaderCache?.close(); await closeReadiness('startup-failed'); await webWorker?.close?.(); throw error;
  }
  const participant = await createNativeParticipant({ model, modelDirectory: values['model-directory'], identity, rtc,
    WebSocket: HostWebSocket, signalingUrl: values['signaling-url'] || bootstrap.signalingUrl,
    roomId: values.room || bootstrap.publicRoomId,
    // Only a nondefault pairing room gets the routing marker; any other room keeps the public marker as before.
    roomToken: roomToken || (values['owner-pairing'] && values.room && values.room !== bootstrap.publicRoomId && ownerPairingRoomId(values.room)
      ? ownerPairingRoomMarker(values.room) : bootstrap.publicJoinMarker),
    maxSupplyBytes, maxCacheBytes, supplyTo, cacheDirectory: sourceRuntime ? null : values['cache-directory'] || path.join(path.dirname(identityFile), 'model-cache'),
    sourceRuntime, getRtcConfig, knownComputers,
    ...(runOnce ? { logger: { log() {}, debug() {}, info() {}, warn: quiet ? () => {} : console.warn, error: console.error } } : {}),
    executionMode: values['execution-mode'] || 'partition',
    // This process serves one model, in one mode, until it exits.
    clearIdleMemory: true,
    ...(runOnce && anyModel ? { requesterModels: configuredModels } : {}),
    onModelFill: (() => {
      // Piece lines at most every 5 s; every other fill event is logged.
      let last = 0;
      return event => {
        if (event.phase === 'piece' && Date.now() - last < 5000) return;
        last = Date.now(); console.log(JSON.stringify({ event: 'model-fill', at: new Date(last).toISOString(), ...event }));
      };
    })(),
    generationJournalFile: values.contribute ? path.join(path.dirname(identityFile), 'generation-journal.sqlite') : null,
    supplyEnabled: supplyMode !== 'off',
    webWorker, ownerPairing, guestAccess,
    ordered, canonical: values.canonical ? { epochDirectory: path.join(path.dirname(identityFile), 'canonical-epochs',
      sha256Hex(values.room || bootstrap.publicRoomId)) } : null,
    nativeGpu: request => gpuHost.open(request), owner, shaderCache, earning, readiness, upgradeGate, reploidVersion,
    onPartitionReceiveTiming: stepTiming?.onReceiveTiming, onPartitionStepTiming: stepTiming?.onStepTiming,
    gpuKeepAwake: values['gpu-keep-awake'] ? createGpuKeepAwake({ intervalMs: Number(keepAwakeMs), onEvent: event => { if (!runOnce || event.state === 'disabled') console.error(JSON.stringify(event)); } }) : null,
    sendFollowUps: values['send-follow-ups'] ? createSendFollowUpOption({ onEvent: event => { if (!runOnce || event.state === 'unavailable') console.error(JSON.stringify(event)); } }) : null,
    onCustodyCertificate: certificate => { if (!runOnce) console.log(JSON.stringify({ event: 'custody-certificate', certificate })); },
    onChange: state => {
      statusLog('partition-state', { ...summarizeNativePartitionState(state), owner: nativeOwnerStatus(owner) });
      watchServing(state); recovery?.observe(state);
      // A prepared stage is offered for before any route admits it.
      if (earning && state.descriptor?.planId) earning.ensureOffer(state.descriptor).catch(error => console.error('Earning offer deferred:', error.code || error.message));
    } })
    .catch(async error => { ownerPairing?.close(); guestAccess?.close(); guestInvites?.close(); owner?.close(); await shaderCache?.close(); await closeReadiness('startup-failed'); await webWorker?.close?.(); throw error; });
  const pairingTerminal = ownerPairing && createInterface({ input: process.stdin, terminal: false });
  if (pairingTerminal) {
    const commands = createOwnerPairingTerminal({ pairing: ownerPairing, invites: guestInvites, room: values.room });
    console.error('Type pair to connect your phone, or invite to share this computer with one guest.');
    pairingTerminal.on('line', line => commands.handleLine(line));
  }
  logNetwork = () => statusLog('network', { event: 'network', at: new Date().toISOString(),
    ...summarizeNativeNetwork(participant.getNetworkState(), participant.getFileState({ includeReceipts: false })), owner: participant.getOwnerState() });
  if (readiness) observeReadiness = () => readiness.observe(participant.getState());
  // Polling also renews the custody certificate before it expires, and observes readiness even while a partition tick waits.
  const timer = setInterval(() => { participant.announceFiles(); logNetwork(); observeReadiness();
    participant.getCustodyCertificate().catch(error => console.error('Custody certificate renewal failed:', error.message)); }, policy.pollMs);
  const releaseCheck = createContributorReleaseCheck({ url: 'https://replo.id/config/chat-models.json', onChange(status) {
    if (status === 'current') console.error('The offered model matches the current public catalog.');
    else if (status === 'unknown') console.error('Could not check the current public model catalog. Reploid will retry.');
    else console.error('This device needs an update to keep answering with this model. Update Reploid and restart with a currently listed model.');
  } });
  const shutdown = createNativeShutdown(participant, gpuHost);
  let closeUpgradeControl;
  // Readiness ends when shutdown begins and admission closes; admissions settled by shutdown are still recorded.
  const stop = () => { releaseCheck.stop(); clearInterval(timer); logNetwork = () => {}; observeReadiness = () => {}; readiness?.end('shutdown');
    pairingTerminal?.close(); ownerPairing?.close(); guestAccess?.close(); guestInvites?.close();
    return shutdown().finally(async () => { await closeUpgradeControl?.(); owner?.close(); await shaderCache?.close(); await closeReadiness('shutdown'); await webWorker?.close?.(); }); };
  if (runOnce) {
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error('Request cancelled'));
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    try { return await runOnce(participant, model, controller.signal); }
    finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      await stop();
    }
  }
  let failed = false;
  const completion = new Promise((resolve, reject) => {
    failServing = reject;
    // A stop that arrives once this host has failed leaves the failed start counted.
    const signalStop = () => { Promise.all([failed ? null : recovery?.forget(), stop()]).then(resolve, reject); };
    watchEarlyStop('off');
    process.once('SIGINT', signalStop); process.once('SIGTERM', signalStop);
  });
  const defaultCacheStatus = values.contribute ? { status: 'not-applicable', platform: process.platform } : null;
  console.log(JSON.stringify({ event: 'native-initialized', participantId: identity.peerId, modelId: model.id,
    ...(sourceRuntime ? { runtimeSource: sourceRuntime.receipt, workerGather: sourceRuntime.gather } : {}),
    owner: owner ? owner.declaration() : NO_OWNER_POLICY,
    shaderCache: shaderCache ? shaderCache.status() : defaultCacheStatus }));
  try {
    if (upgradeGate) {
      refreshUpgradeAdvertisement = () => participant.announceFiles();
      closeUpgradeControl = await openUpgradeControl(upgradeSocket, { gate: upgradeGate, status: () => ({
        version: reploidVersion, pid: process.pid, modelId: model.id, participantId: identity.peerId,
        release: releaseDirectory,
        ...upgradeGate.state(), ...participant.getUpgradeState()
      }) });
    }
    await Promise.all([completion, (async () => {
      if (values.contribute && (!values.room || values.room === bootstrap.publicRoomId)
        && (!values['signaling-url'] || values['signaling-url'] === bootstrap.signalingUrl)) releaseCheck.sync(model.id, model.identity);
      if (supplyMode === 'explicit') await participant.shareFiles(true);
      if (values.contribute) await participant.contribute(true);
      // Whole-model preparation may have just filled an empty directory from peers.
      if (supplyMode === 'default') {
        try { await participant.shareFiles(true); }
        catch (error) { console.error('Default weight sharing unavailable:', error.message); }
      }
    })()]);
  } catch (error) {
    // Ends like a model that could not load. The deadline covers a shutdown the failed runtime holds open.
    setTimeout(() => process.exit(nativeExitStatus(error)), FAILED_EXIT_MS).unref();
    failed = true;
    try { await stop(); }
    catch (cleanup) { if (cleanup !== error) throw new AggregateError([error, cleanup], 'Native preparation and cleanup failed'); }
    throw error;
  }
}
