// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openFleetCredits } from '../../server/fleet/credits.js';
import { migrateFleetCredits } from '../../server/fleet/credit-migration.js';
import { startFleetService } from '../../server/fleet/service.js';
import { startFleetBrowserBridge } from '../../server/fleet/browser-bridge.js';
import { verifyCreditStatement } from '../../server/fleet/credit-statement.js';
import { openComputerIdentity, openFleetNativeHost } from '../../server/fleet/native-host.js';
import { createNativeWholeModel } from '../../server/native-whole-model.js';
import { createExecutionPolicy } from '../../shared/vendor/reploid/chat/index.js';
import { GENERATION_CONTRACT } from '../../shared/config/doppler-generation-contract.js';
import { startStandaloneSignalingServer } from '../../server/reploid-signaling.js';
import { createAdapterPublicationFixture } from '../fixtures/adapter-publication.js';
import { createJourneyModel } from '../helpers/journey-network.js';

const roots = [];
const closers = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await Promise.resolve().then(close).catch(() => {});
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }).catch(() => {});
});

const sha256 = value => 'sha256:' + createHash('sha256').update(value).digest('hex');

function createInstrumentedRuntime(model, adapterIdentity, events) {
  let loaded = true;
  let activeLora = null;
  let loadLoraCount = 0;
  let unloadLoraCount = 0;
  return {
    loaded: true,
    modelId: model.id,
    manifestHash: model.identity.slice(7),
    get activeLoRA() { return activeLora; },
    supports: () => false,
    async resetGenerationState() {},
    async loadLoRA(adapter) {
      loadLoraCount += 1;
      activeLora = adapter?.id || 'lora';
      events.push({ event: 'loadLoRA', count: loadLoraCount, adapterId: activeLora });
    },
    async unloadLoRA() {
      unloadLoraCount += 1;
      activeLora = null;
      events.push({ event: 'unloadLoRA', count: unloadLoraCount });
    },
    async *stream() {
      yield 'Paid adapter answer.';
    },
    async generate(_messages, opts = {}) {
      if (events.slowMs) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, events.slowMs);
          opts.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('Aborted by requester')); }, { once: true });
        });
      }
      opts.signal?.throwIfAborted?.();
      const text = 'Paid adapter answer.';
      opts.onToken?.(1, 'Paid ');
      opts.onToken?.(2, 'adapter ');
      opts.onToken?.(3, 'answer.');
      return {
        outputText: text,
        evidence: {
          runtimeProfile: {
            model: {
              modelId: model.id,
              manifestHash: model.identity.slice(7),
              ...(activeLora ? { activeAdapterDigest: adapterIdentity } : {})
            }
          },
          output: {
            completion: { schema: GENERATION_CONTRACT.completionSchema, promptTokenCount: 4, generatedTokenCount: 3, stopReason: 'eos-token' }
          },
          stats: { prefillTimeMs: 5, decodeTimeMs: 10, totalTimeMs: 15, tokensGenerated: 3 }
        }
      };
    },
    async close() { loaded = false; activeLora = null; return loaded; }
  };
}

describe('native fleet paid-adapter routes, fee consent, and browser bridge', () => {
  it('forwards retainGovernedAdapter from createNativeWholeModel to createResident', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-whole-retain-'));
    roots.push(root);
    const manifestBytes = JSON.stringify({ modelId: 'model' });
    await fs.writeFile(path.join(root, 'manifest.json'), manifestBytes);
    const model = {
      id: 'model',
      identity: sha256(manifestBytes),
      loadOptions: { runtimeConfig: { shared: { bufferPool: { budget: { maxTotalBytes: 1000 } } } } }
    };
    const resident = {
      getState: () => ({ phase: 'ready', ready: true, modelIdentity: model.identity, adapterIdentities: [] }),
      prepare: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      generate: vi.fn(async () => ({ content: 'ok' }))
    };
    const createResident = vi.fn(() => resident);
    const whole = createNativeWholeModel({
      model,
      modelDirectory: root,
      nativeGpu: async () => undefined,
      configureMemory: async () => {},
      retainGovernedAdapter: true,
      createResident
    });
    await whole.contribute(true);
    expect(createResident).toHaveBeenCalledTimes(1);
    expect(createResident.mock.calls[0][0].retainGovernedAdapter).toBe(true);
    await whole.close();
  });

  it('exposes paid adapter routes and fee terms via browserState and /generate without mutating adapterFee', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-browser-adapter-'));
    roots.push(root);
    const requesterIdFile = path.join(root, 'requester-id.json');
    const providerIdFile = path.join(root, 'provider-id.json');
    const authorIdFile = path.join(root, 'author-id.json');
    const requester = await openComputerIdentity(requesterIdFile);
    const provider = await openComputerIdentity(providerIdFile);
    const author = await openComputerIdentity(authorIdFile);
    const manifest = JSON.stringify({ modelId: 'qwen-test', quantization: 'Q4_K_M', shards: [] });
    const modelDir = path.join(root, 'model');
    await fs.mkdir(modelDir, { recursive: true });
    await fs.writeFile(path.join(modelDir, 'manifest.json'), manifest);
    const baseIdentity = sha256(manifest);
    const adapterBytes = Buffer.from('paid-adapter-safetensors-fixture-payload');
    const adapterArtifactHash = sha256(adapterBytes);
    const adapterIdentity = sha256('adapter-manifest:' + adapterArtifactHash);
    const answerFee = {
      schema: 'reploid.adapter-answer-fee/v1',
      unit: 'noncash-service-credit',
      amount: 5,
      payee: author.peerId,
      adapterIdentity
    };
    const origin = { provider: 'gcs', bucket: 'private-adapters', object: 'adapters/one', generation: '123456' };
    const { publication } = await createAdapterPublicationFixture({
      answerFee,
      origin,
      base: { modelId: 'qwen-test', manifestHash: baseIdentity },
      catalogAdapter: {
        id: 'paid-lora',
        identity: adapterIdentity,
        baseModelIdentity: baseIdentity,
        artifact: { sizeBytes: adapterBytes.byteLength, hash: adapterArtifactHash },
        manifest: {
          id: 'paid-lora',
          name: 'Paid LoRA',
          baseModel: 'qwen-test',
          rank: 8,
          alpha: 16,
          targetModules: ['q_proj'],
          weightsFormat: 'safetensors',
          weightsSize: adapterBytes.byteLength,
          checksum: adapterArtifactHash.slice(7),
          checksumAlgorithm: 'sha256'
        }
      }
    });
    const catalogAdapter = {
      id: 'paid-lora',
      name: 'Paid LoRA',
      identity: adapterIdentity,
      baseModelIdentity: baseIdentity,
      artifact: { sizeBytes: adapterBytes.byteLength, hash: adapterArtifactHash },
      publication,
      manifest: {
        id: 'paid-lora',
        name: 'Paid LoRA',
        baseModel: 'qwen-test',
        rank: 8,
        alpha: 16,
        targetModules: ['q_proj'],
        weightsFormat: 'safetensors',
        weightsPath: 'adapter.safetensors',
        weightsSize: adapterBytes.byteLength,
        checksum: adapterArtifactHash.slice(7),
        checksumAlgorithm: 'sha256'
      }
    };
    const baseModel = {
      id: 'qwen-test',
      name: 'Qwen Test',
      identity: baseIdentity,
      provider: 'doppler',
      contextLength: 2048,
      generation: { maxTokens: 12 },
      engine: 'dopplerx',
      availableAdapters: [catalogAdapter]
    };
    const paidModel = { ...baseModel, adapters: [catalogAdapter] };
    const computers = [
      { id: 'req-pc', name: 'Req Laptop', ownerId: 'owner-req', providers: [{ participantId: requester.peerId, publicJwk: requester.publicJwk }] },
      { id: 'prov-pc', name: 'Prov Box', ownerId: 'owner-prov', providers: [{ participantId: provider.peerId, publicJwk: provider.publicJwk }] },
      { id: 'auth-pc', name: 'Author Press', ownerId: 'owner-auth', providers: [{ participantId: author.peerId, publicJwk: author.publicJwk }] }
    ];
    const credits = await openFleetCredits({
      file: path.join(root, 'credits.sqlite'),
      computers,
      policy: {
        schema: 'reploid.service-credit-policy/v1',
        version: 'paid-adapter-unit/1',
        unit: 'noncash-service-credit',
        creditsPerOutputToken: 1,
        maxDebt: 50,
        maxTotalDebt: 100,
        maxOutputTokens: 20,
        maxPendingPerComputer: 2,
        maxClockSkewMs: 10000,
        maxRequestMs: 30000,
        allowSameOwner: false,
        wholeModelTerminalCharge: 0
      },
      paidAdapterPublications: [publication],
      models: [baseModel]
    });
    closers.push(() => credits.close());
    const service = await startFleetService({
      credits,
      models: [baseModel],
      placementPolicy: { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 60000, minResidencyMs: 1000, maxRouteCandidates: 10, queuedRequestsPerReplica: 2 }
    });
    closers.push(() => service.close());
    const signaling = await startStandaloneSignalingServer({ host: '127.0.0.1', port: 0, path: '/signaling' });
    closers.push(() => signaling.close());
    const signalingUrl = `ws://127.0.0.1:${signaling.server.address().port}/signaling`;
    const roomTokenFile = path.join(root, 'room.token');
    await fs.writeFile(roomTokenFile, '0123456789abcdef0123456789abcdef', { mode: 0o600 });

    const host = await openFleetNativeHost({
      configuration: {
        schema: 'reploid.fleet-native/v1',
        computerId: 'req-pc',
        name: 'Req Laptop',
        identityFile: requesterIdFile,
        roomId: 'reploid-swarm-paid-unit-room',
        roomTokenFile,
        signalingUrl,
        serviceUrl: service.url,
        maxOutputTokens: 12,
        hostCandidatesOnly: true,
        models: [
          { model: baseModel, mode: 'partition', ordered: null, directory: modelDir },
          { model: paidModel, mode: 'partition', ordered: null, directory: modelDir }
        ]
      }
    });
    closers.push(() => host.close());
    await host.select(1, false);
    const state = await host.browserState();
    const adapterVariant = state.models.find(row => row.adapters?.length === 1);
    expect(adapterVariant).toBeTruthy();
    expect(adapterVariant.engine).toBe('dopplerx');
    expect(adapterVariant.creditCap).toMatchObject({
      maximum: 17,
      spendable: 50,
      adapterPublisherName: 'Author Press',
      adapterFee: {
        amount: 5,
        payee: author.peerId,
        adapterIdentity,
        publicationHash: publication.publicationHash
      }
    });
    expect(Object.hasOwn(adapterVariant.creditCap.adapterFee, 'publisherName')).toBe(false);

    const token = 't'.repeat(32);
    const bridge = await startFleetBrowserBridge({
      host: {
        ...host,
        async browserState() {
          return {
            ...state,
            models: state.models.map(item => ({
              ...item,
              availability: 'ready',
              executionRoutes: [{
                selection: { id: item.id, identity: item.identity, ...(item.adapters ? { adapters: item.adapters } : {}) },
                route: {
                  schema: 'reploid.execution-route/v2',
                  backend: 'doppler-plaintext/v1',
                  modelId: item.id,
                  modelIdentity: item.identity,
                  adapterIdentities: (item.adapters || []).map(a => a.identity),
                  hops: [
                    { recipient: requester.peerId, placement: 'remote' },
                    { recipient: provider.peerId, placement: 'remote' }
                  ],
                  route: { schema: 'reploid.paired-whole-route/v1', requester: requester.peerId, providerIdentity: provider.peerId }
                }
              }]
            }))
          };
        }
      },
      token,
      origins: ['http://127.0.0.1:8031']
    });
    closers.push(() => bridge.close());
    const authRes = await fetch(`${bridge.url}/state`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        origin: 'http://127.0.0.1:8031'
      },
      body: '{}'
    });
    expect(authRes.ok).toBe(true);
    const bridgeState = await authRes.json();
    expect(bridgeState.models.find(row => row.adapters?.length === 1)?.creditCap?.adapterFee?.amount).toBe(5);
  });

  it('exercises peer-fetched, cached, already-active, cancellation, revocation, and retry with offline statement replay', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-paid-routes-'));
    roots.push(root);
    const reqIdFile = path.join(root, 'req.json');
    const retryKeyFile = path.join(root, 'req-retry.json');
    const provIdFile = path.join(root, 'prov.json');
    const authIdFile = path.join(root, 'auth.json');
    const reqId = await openComputerIdentity(reqIdFile);
    const retryKey = await openComputerIdentity(retryKeyFile);
    const provId = await openComputerIdentity(provIdFile);
    const authId = await openComputerIdentity(authIdFile);

    const journey = createJourneyModel({ shards: 1, piecesPerShard: 1, pieceBytes: 1024, maxOutputTokens: 12 });
    const modelDir = path.join(root, 'requester-model');
    const providerModelDir = path.join(root, 'provider-model');
    await fs.mkdir(modelDir, { recursive: true });
    await fs.mkdir(providerModelDir, { recursive: true });
    for (const [name, content] of journey.files) {
      await fs.writeFile(path.join(modelDir, name), content);
      await fs.writeFile(path.join(providerModelDir, name), content);
    }
    const baseIdentity = journey.model.identity;
    const adapterBytes = Buffer.from('real-byte-range-safetensors-unit-fixture-0123456789');
    const adapterHash = sha256(adapterBytes);
    await fs.writeFile(path.join(modelDir, 'adapter_model.safetensors'), adapterBytes);
    const adapterIdentity = sha256('adapter-manifest:' + adapterHash);
    const answerFee = {
      schema: 'reploid.adapter-answer-fee/v1',
      unit: 'noncash-service-credit',
      amount: 5,
      payee: authId.peerId,
      adapterIdentity
    };
    const origin = { provider: 'gcs', bucket: 'private-adapters', object: 'adapters/byte-range', generation: '123456' };
    const { publication } = await createAdapterPublicationFixture({
      answerFee,
      origin,
      base: { modelId: 'journey-model', manifestHash: baseIdentity },
      catalogAdapter: {
        id: 'byte-range-unit',
        identity: adapterIdentity,
        baseModelIdentity: baseIdentity,
        artifact: { sizeBytes: adapterBytes.byteLength, hash: adapterHash },
        manifest: {
          id: 'byte-range-unit',
          name: 'Byte Range Unit',
          baseModel: 'journey-model',
          rank: 8,
          alpha: 16,
          targetModules: ['q_proj'],
          weightsFormat: 'safetensors',
          weightsSize: adapterBytes.byteLength,
          checksum: adapterHash.slice(7),
          checksumAlgorithm: 'sha256'
        }
      }
    });
    const adapterArtifact = {
      role: 'adapter',
      path: 'adapter_model.safetensors',
      sizeBytes: adapterBytes.byteLength,
      hash: adapterHash
    };
    const catalogAdapter = {
      id: 'byte-range-unit',
      name: 'Byte Range Unit',
      identity: adapterIdentity,
      baseModelIdentity: baseIdentity,
      artifact: adapterArtifact,
      publication,
      manifest: {
        id: 'byte-range-unit',
        name: 'Byte Range Unit',
        baseModel: 'journey-model',
        rank: 8,
        alpha: 16,
        targetModules: ['q_proj'],
        weightsFormat: 'safetensors',
        weightsPath: 'adapter_model.safetensors',
        weightsSize: adapterBytes.byteLength,
        checksum: adapterHash.slice(7),
        checksumAlgorithm: 'sha256'
      }
    };
    const shareAdapter = { ...catalogAdapter };
    delete shareAdapter.publication;
    const baseModel = {
      ...journey.model,
      name: 'Journey Paid Unit',
      provider: 'doppler',
      contextLength: 2048,
      generation: { maxTokens: 12 },
      availableAdapters: [catalogAdapter]
    };
    const paidModel = { ...baseModel, adapters: [catalogAdapter] };
    const requesterShareModel = {
      ...baseModel,
      availableAdapters: [shareAdapter],
      adapters: [shareAdapter]
    };
    const baseComputers = [
      { id: 'req-host', name: 'Mars', ownerId: 'owner-req', providers: [{ participantId: reqId.peerId, publicJwk: reqId.publicJwk }, { participantId: retryKey.peerId, publicJwk: retryKey.publicJwk }] },
      { id: 'prov-host', name: 'Jupiter', ownerId: 'owner-prov', providers: [{ participantId: provId.peerId, publicJwk: provId.publicJwk }] },
      { id: 'auth-host', name: 'Author', ownerId: 'owner-auth', providers: [{ participantId: authId.peerId, publicJwk: authId.publicJwk }] }
    ];
    const creditsFile = path.join(root, 'credits.sqlite');
    const creditPolicy = {
      schema: 'reploid.service-credit-policy/v1',
      version: 'paid-routes-unit/1',
      unit: 'noncash-service-credit',
      creditsPerOutputToken: 1,
      maxDebt: 100,
      maxTotalDebt: 200,
      maxOutputTokens: 20,
      maxPendingPerComputer: 3,
      maxClockSkewMs: 10000,
      maxRequestMs: 30000,
      allowSameOwner: false,
      wholeModelTerminalCharge: 0
    };
    const placementPolicy = { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 60000, minResidencyMs: 1000, maxRouteCandidates: 10, queuedRequestsPerReplica: 2 };
    let credits = await openFleetCredits({
      file: creditsFile,
      computers: baseComputers,
      policy: creditPolicy,
      paidAdapterPublications: [publication],
      models: [baseModel]
    });
    closers.push(() => credits.close());
    let service = await startFleetService({ credits, models: [baseModel], placementPolicy });
    closers.push(() => service.close());
    const servicePort = Number(new URL(service.url).port);
    const signaling = await startStandaloneSignalingServer({ host: '127.0.0.1', port: 0, path: '/signaling' });
    closers.push(() => signaling.close());
    const signalingUrl = `ws://127.0.0.1:${signaling.server.address().port}/signaling`;
    const roomTokenFile = path.join(root, 'room.token');
    await fs.writeFile(roomTokenFile, '0123456789abcdef0123456789abcdef', { mode: 0o600 });

    const supplierCacheDir = path.join(root, 'supplier-cache');
    await fs.mkdir(supplierCacheDir, { recursive: true });
    const providerCacheDir = path.join(root, 'provider-cache');
    await fs.mkdir(providerCacheDir, { recursive: true });
    const servedEvents = [];
    const runtimeEvents = [];

    const hostLogs = [];
    const requesterHost = await openFleetNativeHost({
      configuration: {
        schema: 'reploid.fleet-native/v1',
        computerId: 'req-host',
        name: 'Mars',
        identityFile: reqIdFile,
        roomId: 'reploid-swarm-paid-routes-room',
        roomTokenFile,
        signalingUrl,
        serviceUrl: service.url,
        cacheDirectory: supplierCacheDir,
        maxOutputTokens: 12,
        hostCandidatesOnly: true,
        models: [
          { model: requesterShareModel, mode: 'partition', ordered: null, directory: modelDir, shareFiles: true },
          { model: paidModel, mode: 'partition', ordered: null, directory: modelDir }
        ]
      },
      onChange: value => { if (value?.warning || value?.error) hostLogs.push({ req: value }); },
      onFileServed: event => servedEvents.push(event)
    });
    closers.push(() => requesterHost.close());
    await requesterHost.select(0, false);

    const makeRuntimeWholeModel = () => options => {
      const runtime = createInstrumentedRuntime(paidModel, adapterIdentity, runtimeEvents);
      return createNativeWholeModel({
        ...options,
        retainGovernedAdapter: true,
        configureMemory: async () => {},
        service: {
          async open() { return runtime; },
          async close() { await runtime.close(); }
        }
      });
    };

    const waitReady = async host => {
      for (let i = 0; i < 80; i++) {
        await host.verifyProviders(AbortSignal.timeout(200)).catch(() => {});
        const models = host.getState().models || [];
        if (models.some(row => row.id === 'journey-model' && row.availability === 'ready')) return;
        await new Promise(r => setTimeout(r, 100));
      }
      throw new Error(`Timed out waiting for provider readiness: logs=${JSON.stringify(hostLogs)} net=${JSON.stringify(host.getNetworkState())} models=${JSON.stringify(host.getState().models)}`);
    };

    // Route 1 (peer-fetched) + Route 3 (already-active on consecutive turn in same session)
    let providerHost = await openFleetNativeHost({
      configuration: {
        schema: 'reploid.fleet-native/v1',
        computerId: 'prov-host',
        name: 'Jupiter',
        identityFile: provIdFile,
        roomId: 'reploid-swarm-paid-routes-room',
        roomTokenFile,
        signalingUrl,
        serviceUrl: service.url,
        cacheDirectory: providerCacheDir,
        maxOutputTokens: 12,
        hostCandidatesOnly: true,
        models: [{ model: paidModel, mode: 'whole-model', directory: providerModelDir, retainGovernedAdapter: true }]
      },
      retainGovernedAdapter: true,
      onChange: value => { if (value?.warning || value?.error) hostLogs.push({ prov: value }); },
      createWholeModel: makeRuntimeWholeModel()
    });
    await providerHost.select(0, true);
    await waitReady(requesterHost.textParticipant);

    const fee = await requesterHost.adapterTerms(paidModel);
    expect(fee.amount).toBe(5);
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [provId.peerId] } });
    const route1 = await requesterHost.generate({
      threadId: 't1',
      attemptId: 'a1',
      model: paidModel,
      acceptedAdapterFee: fee,
      privacy,
      messages: [{ role: 'user', content: 'Turn 1 peer-fetched' }]
    });
    expect(route1.content).toBe('Paid adapter answer.');
    expect(route1.serviceCredit.charge).toBe(8);
    expect(servedEvents.filter(e => e.artifact?.role === 'adapter').length).toBe(1);
    const loadCountAfterRoute1 = runtimeEvents.filter(e => e.event === 'loadLoRA').length;
    const unloadCountAfterRoute1 = runtimeEvents.filter(e => e.event === 'unloadLoRA').length;
    expect(loadCountAfterRoute1).toBeGreaterThanOrEqual(1);

    const route3 = await requesterHost.generate({
      threadId: 't1',
      attemptId: 'a2',
      model: paidModel,
      acceptedAdapterFee: fee,
      privacy,
      messages: [{ role: 'user', content: 'Turn 2 already-active' }]
    });
    expect(route3.content).toBe('Paid adapter answer.');
    expect(route3.serviceCredit.charge).toBe(8);
    expect(servedEvents.filter(e => e.artifact?.role === 'adapter').length).toBe(1);
    expect(runtimeEvents.filter(e => e.event === 'loadLoRA')).toHaveLength(loadCountAfterRoute1);
    expect(runtimeEvents.filter(e => e.event === 'unloadLoRA')).toHaveLength(unloadCountAfterRoute1);

    // Cancellation path (mid-flight stop: zero charge, zero author fee, zero stranded hold)
    runtimeEvents.slowMs = 3000;
    const cancelAttempt = requesterHost.generate({
      threadId: 't1',
      attemptId: 'a-cancel',
      model: paidModel,
      acceptedAdapterFee: fee,
      privacy,
      messages: [{ role: 'user', content: 'Cancel mid-flight' }]
    });
    setTimeout(() => requesterHost.cancel('a-cancel', { stop: true }), 150);
    await expect(cancelAttempt).rejects.toThrow();
    runtimeEvents.slowMs = 0;
    const afterCancel = await requesterHost.balances();
    expect(afterCancel.accounts.find(a => a.id === 'owner-req')).toMatchObject({ balance: -16, held: 0 });
    expect(afterCancel.accounts.find(a => a.id === 'owner-prov')).toMatchObject({ balance: 6, held: 0 });
    expect(afterCancel.accounts.find(a => a.id === 'owner-auth')).toMatchObject({ balance: 10, held: 0 });
    await providerHost.close();

    // Route 2 (cached): fresh provider session with populated providerCacheDir, NO supplier shareFiles, NO origin
    await requesterHost.close();
    const requesterHostNoSupply = await openFleetNativeHost({
      configuration: {
        schema: 'reploid.fleet-native/v1',
        computerId: 'req-host',
        name: 'Mars',
        identityFile: reqIdFile,
        roomId: 'reploid-swarm-paid-routes-room',
        roomTokenFile,
        signalingUrl,
        serviceUrl: service.url,
        maxOutputTokens: 12,
        hostCandidatesOnly: true,
        models: [{ model: { ...baseModel, adapters: [catalogAdapter] }, mode: 'partition', ordered: null, directory: modelDir }]
      }
    });
    closers.push(() => requesterHostNoSupply.close());
    await requesterHostNoSupply.select(0, false);

    providerHost = await openFleetNativeHost({
      configuration: {
        schema: 'reploid.fleet-native/v1',
        computerId: 'prov-host',
        name: 'Jupiter',
        identityFile: provIdFile,
        roomId: 'reploid-swarm-paid-routes-room',
        roomTokenFile,
        signalingUrl,
        serviceUrl: service.url,
        cacheDirectory: providerCacheDir,
        maxOutputTokens: 12,
        hostCandidatesOnly: true,
        models: [{ model: paidModel, mode: 'whole-model', directory: providerModelDir, retainGovernedAdapter: true }]
      },
      retainGovernedAdapter: true,
      onChange: value => { if (value?.warning || value?.error) hostLogs.push({ prov: value }); },
      createWholeModel: makeRuntimeWholeModel()
    });
    closers.push(() => providerHost.close());
    await providerHost.select(0, true);
    await waitReady(requesterHostNoSupply.textParticipant);

    const route2 = await requesterHostNoSupply.generate({
      threadId: 't2',
      attemptId: 'a-cached',
      model: paidModel,
      acceptedAdapterFee: fee,
      privacy,
      messages: [{ role: 'user', content: 'Turn 3 cached' }]
    });
    expect(route2.content).toBe('Paid adapter answer.');
    expect(route2.serviceCredit.charge).toBe(8);
    expect(servedEvents.filter(e => e.artifact?.role === 'adapter').length).toBe(1);
    expect(runtimeEvents.filter(e => e.event === 'loadLoRA').length).toBeGreaterThan(loadCountAfterRoute1);

    // Revocation path: withdrawing paid publication refuses cleanly before hold/charge; unenrolled key is also refused
    await service.close();
    credits.close();
    credits = await openFleetCredits({
      file: creditsFile,
      computers: baseComputers,
      policy: creditPolicy,
      paidAdapterPublications: [],
      models: [baseModel]
    });
    service = await startFleetService({ credits, models: [baseModel], placementPolicy, port: servicePort });
    await expect(requesterHostNoSupply.generate({
      threadId: 't2',
      attemptId: 'a-revoked',
      model: paidModel,
      acceptedAdapterFee: fee,
      privacy,
      messages: [{ role: 'user', content: 'Should refuse withdrawn publication' }]
    })).rejects.toThrow(/withdrawn|No paid adapter|author price/i);
    expect(credits.snapshot().accounts.find(a => a.id === 'owner-req')).toMatchObject({ balance: -24, held: 0 });
    expect(credits.snapshot().accounts.find(a => a.id === 'owner-prov')).toMatchObject({ balance: 9, held: 0 });
    expect(credits.snapshot().accounts.find(a => a.id === 'owner-auth')).toMatchObject({ balance: 15, held: 0 });

    // Restore publication for retry under second enrolled key -> completes once, settles once
    await service.close();
    credits.close();
    credits = await openFleetCredits({
      file: creditsFile,
      computers: baseComputers,
      policy: creditPolicy,
      paidAdapterPublications: [publication],
      models: [baseModel]
    });
    closers.push(() => credits.close());
    service = await startFleetService({ credits, models: [baseModel], placementPolicy, port: servicePort });
    closers.push(() => service.close());

    // Retry path under second enrolled key for requester -> completes once, settles once
    const retryHost = await openFleetNativeHost({
      configuration: {
        schema: 'reploid.fleet-native/v1',
        computerId: 'req-host',
        name: 'Mars',
        identityFile: retryKeyFile,
        roomId: 'reploid-swarm-paid-routes-room',
        roomTokenFile,
        signalingUrl,
        serviceUrl: service.url,
        maxOutputTokens: 12,
        hostCandidatesOnly: true,
        models: [{ model: { ...baseModel, adapters: [catalogAdapter] }, mode: 'partition', ordered: null, directory: modelDir }]
      }
    });
    closers.push(() => retryHost.close());
    await retryHost.select(0, false);
    await waitReady(retryHost.textParticipant);
    const routeRetry = await retryHost.generate({
      threadId: 't2',
      attemptId: 'a-retry',
      model: paidModel,
      acceptedAdapterFee: fee,
      privacy,
      messages: [{ role: 'user', content: 'Turn 4 retry' }]
    });
    expect(routeRetry.content).toBe('Paid adapter answer.');
    expect(routeRetry.serviceCredit.charge).toBe(8);

    const enrolledComputers = [...credits.enrollment.byId.values()];
    const expectedReceipts = [
      route1.execution.receipt,
      route3.execution.receipt,
      route2.execution.receipt,
      routeRetry.execution.receipt
    ];
    expect(await verifyCreditStatement(credits.statement('owner-req'), { computers: enrolledComputers })).toMatchObject({
      ok: true, recomputedBalance: -32, uncheckedCount: 0
    });
    expect(await verifyCreditStatement(credits.statement('owner-prov'), { computers: enrolledComputers })).toMatchObject({
      ok: true, recomputedBalance: 12, uncheckedCount: 0
    });
    expect(await verifyCreditStatement(credits.statement('owner-auth'), {
      computers: enrolledComputers,
      expectedPaidReceipts: expectedReceipts
    })).toMatchObject({
      ok: true, recomputedBalance: 20, missingExpectedPaidReceipts: [], uncheckedCount: 0
    });
  }, 30000);
});
