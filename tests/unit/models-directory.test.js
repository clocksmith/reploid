// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import {
  MODEL_REQUESTS_DRAFT_KEY,
  MODEL_VOTES_DRAFT_KEY,
  createModelsController,
  parseHuggingFaceModelUrl,
  projectModelDirectory,
} from '../../apps/poolday/host/decisions/models.js';
import { modelSlugForPath, routeForPath } from '../../apps/poolday-ui/src/features/shell/domain/routes.js';
import { ANSWER_CHOICE_STORAGE_KEY } from '../../apps/poolday/ui/pool-home/answer-choice.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    raw: map,
  };
}

const SAMPLE_MODELS = [
  {
    id: 'inkling-2-mini-text-bf16-af32',
    name: 'Inkling 2 Mini',
    family: 'Inkling',
    identity: 'sha256:' + 'a'.repeat(64),
    quantization: 'bf16',
    size: '19.5 GB',
    provider: 'doppler',
    contextLength: 8192,
    networkAvailability: 'ready',
    providerIds: ['peer:suby'],
    availableAdapters: [
      {
        id: 'grounded-writer',
        name: 'Inkling 2 Mini Grounded Writer',
        identity: 'sha256:' + 'b'.repeat(64),
        baseModelIdentity: 'sha256:' + 'a'.repeat(64),
        purpose: { statement: 'Drafts text using supplied reference material.' },
        evaluation: null,
      },
    ],
  },
  {
    id: 'qwen-3-8-27b-text-q4k-ef16-af32',
    name: 'Qwen 3.8 27B',
    family: 'Qwen',
    identity: 'sha256:' + 'c'.repeat(64),
    quantization: 'q4k',
    size: '17.0 GB',
    provider: 'doppler',
    contextLength: 262144,
    networkAvailability: 'unavailable',
  },
  {
    id: 'qwen-3-8-27b-split-dup',
    name: 'Qwen 3.8 27B Partition',
    identity: 'sha256:' + 'c'.repeat(64),
    partition: { stages: 2 },
  },
];

describe('permanent model discovery routes and URLs', () => {
  it('routes /models and /models/:id cleanly while rejecting nested slugs', () => {
    expect(routeForPath('/models')).toBe('models');
    expect(routeForPath('/models/')).toBe('models');
    expect(routeForPath('/models/inkling-2-mini-text-bf16-af32')).toBe('models');
    expect(modelSlugForPath('/models')).toBeNull();
    expect(modelSlugForPath('/models/inkling-2-mini-text-bf16-af32')).toBe('inkling-2-mini-text-bf16-af32');
    expect(modelSlugForPath('/models/a/b')).toBeNull();
  });

  it('validates Hugging Face model links and rejects non-model URLs', () => {
    expect(parseHuggingFaceModelUrl('https://huggingface.co/thinkingmachines/Inkling-2-Mini/tree/main')).toEqual({
      url: 'https://huggingface.co/thinkingmachines/Inkling-2-Mini',
      repo: 'thinkingmachines/Inkling-2-Mini',
      repoKey: 'thinkingmachines/inkling-2-mini',
    });
    expect(() => parseHuggingFaceModelUrl('https://example.com/org/model')).toThrow(/huggingface\.co/);
    expect(() => parseHuggingFaceModelUrl('https://huggingface.co/datasets/tner/ontonotes5')).toThrow(/model repository/);
    expect(() => parseHuggingFaceModelUrl('')).toThrow(/Enter a Hugging Face/);
  });
});

describe('projectModelDirectory and createModelsController', () => {
  it('projects live availability, honest unknown fields, declared context note, and compatible adapters', () => {
    const directory = projectModelDirectory({
      models: SAMPLE_MODELS,
      peers: [{ peerId: 'peer:suby', name: 'Suby M3', model: 'inkling-2-mini-text-bf16-af32', modelIdentity: 'sha256:' + 'a'.repeat(64) }],
    }, { selectedId: 'inkling-2-mini-text-bf16-af32' });

    expect(directory.models.map((m) => m.id)).toEqual(['inkling-2-mini-text-bf16-af32', 'qwen-3-8-27b-text-q4k-ef16-af32']);
    expect(directory.selected).toMatchObject({
      id: 'inkling-2-mini-text-bf16-af32',
      availability: 'Ready',
      tone: 'ready',
      providerCount: 1,
      providerLabel: '1 computer ready',
      providers: ['Suby M3'],
      expectedLatency: 'Unknown (not measured on this route)',
      qualityEvidence: 'Unqualified (no frozen held-out quality receipt linked)',
    });
    expect(directory.selected.declaredContext).toContain('not a qualified envelope');
    expect(directory.selected.disclosure).toContain('answering computer can read your prompt');
    expect(directory.selected.adapters).toHaveLength(1);
    expect(directory.selected.adapters[0].evaluationLabel).toBe('No evaluation evidence');
  });

  it('deduplicates providerIds across live peers and hides raw UUID peer identifiers', () => {
    const uuid = '2a77f0db-f03d-4eb0-8e97-98ce30f41a76';
    const directory = projectModelDirectory({
      models: [{ ...SAMPLE_MODELS[0], providerIds: [uuid, 'peer:orin', uuid] }],
      peers: [
        { peerId: uuid, name: uuid, model: 'inkling-2-mini-text-bf16-af32', modelIdentity: 'sha256:' + 'a'.repeat(64) },
        { peerId: 'peer:bee', name: 'Bee Host', model: 'inkling-2-mini-text-bf16-af32', modelIdentity: 'sha256:' + 'a'.repeat(64) },
      ],
    });
    expect(directory.models[0]).toMatchObject({
      providerCount: 3,
      providerLabel: '3 computers ready',
      providers: ['Bee Host'],
    });
  });

  it('reports Preparing, Queued, Unavailable, and notFoundId explicitly', () => {
    const busy = projectModelDirectory({ models: [{ ...SAMPLE_MODELS[1], networkAvailability: 'busy' }] });
    const loading = projectModelDirectory({ models: [{ ...SAMPLE_MODELS[1], networkAvailability: 'loading' }] });
    const missing = projectModelDirectory({ models: SAMPLE_MODELS }, { selectedId: 'no-such-model' });
    expect(busy.models[0]).toMatchObject({ availability: 'Queued', tone: 'pending' });
    expect(loading.models[0]).toMatchObject({ availability: 'Preparing', tone: 'pending' });
    expect(missing.selected).toBeNull();
    expect(missing.notFoundId).toBe('no-such-model');
  });

  it('deduplicates local HF requests and votes and hands off explicit Ask picks to chat', () => {
    const storage = memoryStorage();
    const listeners = new Set();
    let state = { models: SAMPLE_MODELS, peers: [] };
    const onNavigateModel = vi.fn();
    const onOpenChat = vi.fn();
    const controller = createModelsController(
      {
        chat: {
          getState: () => state,
          subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
        },
      },
      { storage, onNavigateModel, onOpenChat },
    );

    const bad = controller.submitRequest({ url: 'https://github.com/org/repo', task: 'Coding', alternative: '', acceptableWait: '', willingness: 'either' });
    expect(bad.ok).toBe(false);
    expect(controller.getSnapshot().formError).toContain('huggingface.co');

    expect(controller.submitRequest({
      url: 'https://huggingface.co/Qwen/Qwen3.5-9B',
      task: 'First task',
      alternative: 'API',
      acceptableWait: '10s',
      willingness: 'pay',
    }).ok).toBe(true);
    expect(controller.submitRequest({
      url: 'https://huggingface.co/qwen/qwen3.5-9b/tree/main',
      task: 'Updated task',
      alternative: 'Local',
      acceptableWait: '30s',
      willingness: 'serve',
    }).ok).toBe(true);

    const reqs = controller.getSnapshot().requests;
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({
      repoKey: 'qwen/qwen3.5-9b',
      task: 'Updated task',
      voted: true,
      sharedDemand: false,
    });
    expect(JSON.parse(storage.getItem(MODEL_REQUESTS_DRAFT_KEY))).toHaveLength(1);

    controller.toggleVote('model:qwen-3-8-27b-text-q4k-ef16-af32');
    expect(controller.getSnapshot().models[1].voted).toBe(true);
    expect(JSON.parse(storage.getItem(MODEL_VOTES_DRAFT_KEY))).toContain('model:qwen-3-8-27b-text-q4k-ef16-af32');

    controller.selectModel('inkling-2-mini-text-bf16-af32');
    expect(onNavigateModel).toHaveBeenCalledWith('inkling-2-mini-text-bf16-af32');

    controller.askModel('inkling-2-mini-text-bf16-af32');
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    const savedChoice = JSON.parse(storage.getItem(ANSWER_CHOICE_STORAGE_KEY));
    expect(savedChoice).toMatchObject({
      selectionId: 'inkling-2-mini-text-bf16-af32',
      picked: true,
      route: 'contributors',
    });

    controller.askModel('inkling-2-mini-text-bf16-af32', 'grounded-writer');
    expect(onOpenChat).toHaveBeenCalledTimes(2);
    const savedAdapterChoice = JSON.parse(storage.getItem(ANSWER_CHOICE_STORAGE_KEY));
    expect(savedAdapterChoice).toMatchObject({
      selectionId: 'inkling-2-mini-text-bf16-af32/grounded-writer',
      adapterIdentities: ['sha256:' + 'b'.repeat(64)],
      picked: true,
      route: 'contributors',
    });

    state = { models: [{ ...SAMPLE_MODELS[1], networkAvailability: 'ready' }], peers: [] };
    for (const fn of listeners) fn();
    expect(controller.getSnapshot().models[0].availability).toBe('Ready');
    controller.dispose();
  });
});
