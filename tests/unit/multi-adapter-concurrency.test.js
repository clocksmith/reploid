import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { participantOptions } from '../../server/native-participant-options.js';
import { selectModelAdapters, selectPreparedAdapters } from '../../packages/reploid/src/adapters/model-adapter.js';
import { createResidentExecution } from '../../packages/reploid/src/adapters/resident-execution.js';
import { readAdvertisement } from '../../packages/reploid/src/mesh/whole-model/advertisement.js';
import { openScopedModelProvider } from '../../shared/infrastructure/scoped-model-provider.js';
import profile from '../../shared/config/work-profile.json' with { type: 'json' };

const BASE_ID = 'inkling-2-mini-text-bf16-af32';
const BASE_HASH = 'a'.repeat(64);
const BASE_IDENTITY = 'sha256:' + BASE_HASH;
const ID_A = 'sha256:' + '1'.repeat(64);
const ID_B = 'sha256:' + '2'.repeat(64);

function makeAdapter(id, identity) {
  return {
    id,
    name: id,
    identity,
    baseModelIdentity: BASE_IDENTITY,
    weightsLayout: 'peft',
    artifact: { url: `https://example.test/${id}.safetensors`, sizeBytes: 16, hash: identity },
    manifest: { id, name: id, version: '0.1.0', baseModel: BASE_ID, weightsPath: `https://example.test/${id}.safetensors` },
  };
}

const ADAPTER_A = makeAdapter('adapter-a', ID_A);
const ADAPTER_B = makeAdapter('adapter-b', ID_B);
const MODEL = { id: BASE_ID, identity: BASE_IDENTITY, provider: 'doppler', availableAdapters: [ADAPTER_A, ADAPTER_B] };

describe('repeatable --adapter and concurrent isolation', () => {
  it('parses repeated --adapter flags in participantOptions', () => {
    const parsed = parseArgs({
      args: ['--model', BASE_ID, '--adapter', 'adapter-a', '--adapter', 'adapter-b'],
      options: participantOptions,
    });
    expect(parsed.values.adapter).toEqual(['adapter-a', 'adapter-b']);
  });

  it('accepts multi-adapter advertisements while rejecting duplicates and invalid digests', () => {
    const valid = readAdvertisement({
      updatedAt: 1, readiness: 'ready', model: BASE_ID, modelIdentity: BASE_IDENTITY,
      adapterIdentities: [ID_A, ID_B], hardware: { vendor: 'amd', architecture: 'rdna-3', device: 'test-gpu', description: 'test' },
    });
    expect(valid?.payload.adapterIdentities).toEqual([ID_A, ID_B]);
    expect(readAdvertisement({ updatedAt: 1, adapterIdentities: [ID_A, ID_A] })).toBeNull();
    expect(readAdvertisement({ updatedAt: 1, adapterIdentities: ['not-a-digest'] })).toBeNull();
  });

  it('allows multiple distinct prepared adapters while limiting each request to one', () => {
    expect(selectPreparedAdapters(MODEL, [ADAPTER_A, ADAPTER_B]).map(a => a.identity)).toEqual([ID_A, ID_B]);
    expect(() => selectPreparedAdapters(MODEL, [ADAPTER_A, ADAPTER_A])).toThrow('Duplicate prepared adapter identity');
    expect(() => selectModelAdapters(MODEL, [ADAPTER_A, ADAPTER_B])).toThrow('Select at most one adapter');
  });

  it('qualifies multiple adapters sequentially and isolates overlapping requests per request', async () => {
    let activeLoRA = false;
    let activeAdapterId = null;
    let inFlight = 0;
    let maxInFlight = 0;
    const qualificationOrder = [];
    const seenExecutions = [];

    const session = {
      loaded: true,
      modelId: BASE_ID,
      manifestHash: BASE_HASH,
      deviceInfo: { vendor: 'amd', architecture: 'rdna-3', device: 'test-gpu' },
      get activeLoRA() { return activeLoRA; },
      supports: feat => feat === 'generationContext',
      createGenerationContext: () => ({ dispose() {} }),
      async resetGenerationState() {},
      async loadLoRA(manifest) {
        await delay(5);
        activeLoRA = true;
        activeAdapterId = manifest.id;
      },
      async unloadLoRA() {
        await delay(2);
        activeLoRA = false;
        activeAdapterId = null;
      },
      async generate(messages) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(8);
          const digest = ({ 'adapter-a': ID_A, 'adapter-b': ID_B })[activeAdapterId] ?? null;
          const tag = messages.at(-1)?.content ?? '';
          if (!tag.startsWith('req-')) {
            qualificationOrder.push(digest);
          } else {
            seenExecutions.push({ tag, activeAdapterId, digest });
          }
          return {
            outputText: `ans:${digest ?? 'base'}:${tag}`,
            evidence: {
              runtimeProfile: { model: { modelId: BASE_ID, manifestHash: BASE_HASH, activeAdapterDigest: digest } },
              stats: { generatedTokenCount: 4, stopReason: 'eos-token' },
            },
          };
        } finally {
          inFlight--;
        }
      },
      async *stream(messages) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(10);
          const tag = messages.at(-1)?.content ?? '';
          seenExecutions.push({ tag, activeAdapterId, digest: null });
          const out = `ans:base:${tag}`;
          yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: out };
          yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: out, generatedTokenCount: 4, stopReason: 'eos-token' };
        } finally {
          inFlight--;
        }
      },
    };

    const service = {
      close: async () => {},
      open: async () => session,
    };

    const resolveAdapter = async selection => ({
      manifest: structuredClone(selection.manifest),
      options: { weightsLayout: 'peft', readOPFS: undefined, writeOPFS: undefined, fetchUrl: async () => new ArrayBuffer(0) },
    });

    const resident = createResidentExecution({
      service,
      model: { ...MODEL, adapters: [ADAPTER_A, ADAPTER_B] },
      generation: { maxTokens: 32, useChatTemplate: false },
      maxOutcomeCharacters: 4096,
      acquireStorage: async () => async () => {},
      openProvider: async opts => openScopedModelProvider({
        ...opts,
        model: MODEL,
        resolveAdapter,
        providerPolicy: profile,
      }),
    });

    const prepared = await resident.prepare();
    expect(prepared.adapterIdentities).toEqual([ID_A, ID_B]);
    expect(qualificationOrder).toEqual([ID_A, ID_B]);
    expect(activeLoRA).toBe(false);

    const ac = new AbortController();
    const [resA1, resBase, resB, resA2] = await Promise.all([
      resident.generate([{ role: 'user', content: 'req-A1' }], () => {}, { signal: ac.signal, adapters: [ADAPTER_A] }),
      resident.generate([{ role: 'user', content: 'req-base' }], () => {}, { signal: ac.signal, adapters: [] }),
      resident.generate([{ role: 'user', content: 'req-B' }], () => {}, { signal: ac.signal, adapters: [ADAPTER_B] }),
      resident.generate([{ role: 'user', content: 'req-A2' }], () => {}, { signal: ac.signal, adapters: [ADAPTER_A] }),
    ]);

    expect(maxInFlight).toBe(1);
    expect(activeLoRA).toBe(false);
    expect(resA1.adapterIdentities).toEqual([ID_A]);
    expect(resBase.adapterIdentities).toEqual([]);
    expect(resB.adapterIdentities).toEqual([ID_B]);
    expect(resA2.adapterIdentities).toEqual([ID_A]);

    const byTag = Object.fromEntries(seenExecutions.map(e => [e.tag, e.digest]));
    expect(byTag).toEqual({ 'req-A1': ID_A, 'req-base': null, 'req-B': ID_B, 'req-A2': ID_A });
  });
});
