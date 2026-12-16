/**
 * What a whole-model provider advertises for a table of host states, and what a requester keeps of a table of received
 * advertisements, both through createPeerGenerationMesh. The expected text is tests/fixtures/advertisement-golden.json,
 * written once from the code before the advertisement was extracted; `node tests/helpers/advertisement-golden.js` prints
 * what the current code produces and never writes the fixture.
 */
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { GENERATION_SETTINGS_CAPABILITY as SETTINGS } from '../../packages/reploid/src/mesh/generation-settings.js';
import { createPeerGenerationMesh } from '../../packages/reploid/src/mesh/peer-generation.js';
import { identityOf } from './settlement-golden.js';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const digest = letter => 'sha256:' + letter.repeat(64);
const offerOf = modelIdentity => ({ schema: 'reploid.execution-offer/v1', id: 'ordinary-generation', backend: 'doppler-plaintext/v1', kind: 'plaintext',
  modelIdentities: [modelIdentity], operation: 'generate', protocol: null, evidence: null });
const PROGRESS = { kind: 'downloading', workId: 'w1', sequence: 2, status: 'preparing', receivedBytes: 5, totalBytes: 10, path: '/private' };

function open({ mesh = {}, ports = {}, transport = {}, modelConfig = null, state = () => ({ phase: 'ready', modelIdentity: digest('a') }) } = {}) {
  const handlers = new Map(), listeners = new Map(), broadcasts = [];
  const events = { on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); return () => listeners.get(name).delete(fn); },
    emit(name, value) { for (const fn of listeners.get(name) || []) fn(value); } };
  const identity = { peerId: 'peer:0123456789abcdef01234567', publicJwk: {}, contribution: { receiptsProvided: 2 } };
  const instance = createPeerGenerationMesh({ config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'golden', ...mesh } } }), ports: {
    instanceId: 'instance-golden', modelConfig, authorize: async () => true, generate: async () => {}, getExecutionState: state,
    utils: { generateId: () => 'id' }, events, eventBus: events, identity: { ensure: async () => structuredClone(identity), sync: async () => {}, save: async () => {} },
    createTransport: () => ({ init: async () => true, disconnect() {}, getPeerId: () => 'local', getPeerBinding: () => null, sendToPeer: () => true,
      onMessage: (name, fn) => handlers.set(name, fn), broadcast: (name, payload) => broadcasts.push([name, structuredClone(payload)]), ...transport }), ...ports } });
  return { instance, handlers, broadcasts };
}

async function sent() {
  const rows = {}, computer = await identityOf(7), provider = { modelConfig: { id: 'qwen' }, mesh: { executeJobs: true } };
  const run = async (name, options) => {
    const f = open(options);
    const failed = await f.instance.connect().then(() => null, error => error.message);
    let error = null;
    try { f.instance.refreshAdvertisement(); } catch (thrown) { error = thrown.message; }
    rows[name] = { failed, error, broadcasts: f.broadcasts };
    await f.instance.close();
  };
  const state = extra => () => ({ phase: 'ready', modelIdentity: digest('a'), ...extra });
  await run('requester', {});
  await run('provider', provider);
  await run('noModelIdentity', { ...provider, state: () => ({ phase: 'ready', modelIdentity: null }) });
  await run('loading', { ...provider, state: state({ phase: 'loading', progress: PROGRESS,
    activity: { phase: 'loading', completed: 'x' } }) });
  await run('executing', { ...provider, state: state({ phase: 'executing', activity: { phase: 'executing', completed: 4, error: 'private path' } }) });
  await run('deferring', { ...provider, ports: { acceptingInference: () => false } });
  await run('everything', { mesh: { executeJobs: true, maxInboundJobs: 3 }, modelConfig: { id: 'qwen' }, transport: { supportsFreshPaths: () => true },
    state: state({ executionOffers: [offerOf(digest('a'))], supportedOperations: ['generate', 'embed', 'embed'], adapterIdentities: [digest('b')],
      hardware: { vendor: 'AMD', description: 'GPU', hostname: 'private' } }),
    ports: { reploidVersion: '1.2.3-rc.1', admitsBeforeDisclosure: true, settlementAccount: () => 'account', getGenerationSettingsCapability: () => SETTINGS } });
  await run('badVersionAndOperations', { ...provider, state: state({ supportedOperations: ['rerank'], hardware: 'x' }), ports: { reploidVersion: 'v1', settlementAccount: () => 'account' } });
  await run('requesterWithFreshPaths', { transport: { supportsFreshPaths: () => true }, ports: { admitsBeforeDisclosure: true } });
  await run('linked', { ...provider, ports: { computerIdentity: () => computer } });
  await run('badOffers', { ...provider, state: state({ executionOffers: [{ id: 'x' }] }) });
  return rows;
}

const complete = { hasInference: true, swarmEnabled: true, readiness: 'ready', availableSlots: 1, queuedJobs: 2, model: 'qwen', modelIdentity: digest('a'), identityProtocol: 1,
  admissionProtocol: 2, settlementProtocol: 1, deliveryProtocol: 1, deliveryProtocols: [1, 2], executionOffers: [offerOf(digest('a'))], adapterIdentities: [digest('b')],
  supportedOperations: ['generate', 'embed'], hardware: { vendor: 'Intel', description: 'GPU', hostname: 'private' }, reploidVersion: '0.1.0', generationSettings: SETTINGS,
  modelContract: { a: 1 }, capabilities: ['generation'], contribution: { receiptsProvided: 1 }, activity: { phase: 'executing', completed: 3, failure: { message: 'secret' } },
  preparation: PROGRESS, observationSession: 's', observationSequence: 4, role: 'provider', updatedAt: T0 };

async function kept() {
  const rows = {};
  const run = async (name, ...payloads) => {
    const f = open(), errors = [];
    await f.instance.connect();
    for (const payload of payloads) {
      try { f.handlers.get('reploid:peer-advertisement')('remote', payload); } catch (error) { errors.push(error.message); }
    }
    rows[name] = { errors, peers: f.instance.getSwarmSnapshot().peers, providers: f.instance.getSwarmSnapshot().providerCount, available: f.instance.hasAvailableProvider('qwen', { includeBusy: false }) };
    await f.instance.close();
  };
  const without = (...names) => Object.fromEntries(Object.entries(complete).filter(([key]) => !names.includes(key)));
  await run('complete', complete);
  await run('bare', { updatedAt: T0 });
  await run('beforeReadiness', { kind: 'peer_advertisement', role: 'provider', swarmEnabled: true, hasInference: true, capabilities: ['generation'], provider: 'openai', model: 'gpt', updatedAt: T0 });
  await run('loading', { ...complete, readiness: 'loading', preparation: PROGRESS });
  await run('twoAdapters', { ...complete, adapterIdentities: [digest('b'), digest('c')] });
  for (const [name, change] of Object.entries({ readiness: { readiness: 'other' }, slots: { availableSlots: -1, queuedJobs: 1.5 }, noSlots: { availableSlots: 'many' }, protocols: { identityProtocol: 2, admissionProtocol: 1,
    settlementProtocol: 2, deliveryProtocol: 2 }, oneDelivery: { deliveryProtocols: [2] }, operations: { supportedOperations: ['rerank'] }, version: { reploidVersion: '1.2.3-' + 'a'.repeat(60) },
  activity: { activity: { phase: 'bad' } }, activityCount: { activity: { phase: 'ready', completed: 'x' } }, settings: { generationSettings: { schema: 'other' } }, model: { model: 7 },
  claims: { participantId: 'forged', identityVerified: true, computerId: 'forged', offers: [{ kind: 'weight-supply' }], computerLink: { computerId: 'x' } }, busy: { availableSlots: 0 },
  adapters: { adapterIdentities: ['not-a-digest'] }, duplicateAdapters: { adapterIdentities: [digest('b'), digest('b')] }, offersInvalid: { executionOffers: [{ id: 'x' }] }, time: { updatedAt: 'now' } })) {
    await run(`bad-${name}`, { ...complete, ...change });
  }
  await run('absent', without('executionOffers', 'supportedOperations', 'generationSettings', 'hardware', 'reploidVersion', 'adapterIdentities', 'modelContract', 'queuedJobs', 'activity'));
  await run('notAnObject', null, [], 'text', 4);
  await run('cleared', complete, { updatedAt: T0 + 1, observationSession: 's', observationSequence: 5, readiness: 'idle' });
  await run('stale', complete, { ...complete, observationSequence: 3, model: 'older', updatedAt: T0 + 9 });
  await run('staleByTime', { ...complete, observationSession: null }, { ...complete, observationSession: null, model: 'older', updatedAt: T0 - 1 });
  await run('newSession', complete, { ...complete, observationSession: 't', observationSequence: 1, model: 'newer', updatedAt: T0 + 1 });
  return rows;
}

export async function produceAdvertisementGolden() {
  const now = Date.now;
  Date.now = () => T0;
  try {
    const golden = { sent: await sent(), kept: await kept() };
    return `{\n${Object.entries(golden).map(([section, rows]) => `${JSON.stringify(section)}: {\n${Object.entries(rows).map(([name, row]) => `  ${JSON.stringify(name)}: ${JSON.stringify(row)}`).join(',\n')}\n}`).join(',\n')}\n}\n`;
  } finally { Date.now = now; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(await produceAdvertisementGolden());
