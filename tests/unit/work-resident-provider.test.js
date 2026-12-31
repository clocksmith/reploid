import { createExecutionPolicy, bindExecutionRoute, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { projectContextBudget } from '../../apps/poolday/host/decisions/context-budget.js';
import { describe, expect, it, vi } from 'vitest';
import { createWorkResidentProvider as createBrowserResidentProvider } from '../../shared/providers/work-resident-provider.js';
import { createNativeResidentProvider } from '../../server/native-resident-provider.js';
import { withDevice } from '../../packages/reploid/src/adapters/device-lane.js';
import providerPolicy from '../../shared/config/work-profile.json' with { type: 'json' };

describe.each([
  ['browser', createBrowserResidentProvider],
  ['native', options => createNativeResidentProvider({ ...options, providerPolicy })]
])('%s resident host', (host, createWorkResidentProvider) => {
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const signal = () => new AbortController().signal;
const fixture = (overrides = {}, options = {}) => {
  const model = { id: 'fixture', provider: 'doppler', identity: 'sha256:' + 'a'.repeat(64) };
  const session = { loaded: true, modelId: model.id, manifestHash: 'a'.repeat(64),
    advanced: { createIncrementalDecoder: () => ({ push: token => token, finish: () => '' }) },
    async generate(messages, options) {
      let outputText = '';
      for await (const event of this.stream(messages)) { if (event.type === 'text-delta') { outputText += event.text; options.onToken?.(event.text); } }
      return { outputText, evidence: { runtimeProfile: { model: { modelId: this.modelId,
        manifestHash: this.manifestHash, activeAdapterDigest: this.adapterDigest?.() || null } } } };
    },
    resetGenerationState: vi.fn(), async *stream(messages) { yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: messages[0].content }; yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: messages[0].content }; }, ...overrides };
  const service = { open: vi.fn(async () => session), close: vi.fn(async () => {}) };
  const owner = createWorkResidentProvider({ service, model, generation: {}, maxOutcomeCharacters: 100, ...options });
  return { owner, service, session };
};

it('passes a bounded isolated context to each conversation and releases every context on close', async () => {
  const seen = [], contexts = [];
  const f = fixture({ supports: capability => capability === 'generationContext',
    createGenerationContext: vi.fn(() => {
      const context = { close: vi.fn(), getStats: () => ({ reusedTokens: 0 }) }; contexts.push(context); return context;
    }),
    async *stream(messages, options) {
      seen.push(options.generationContext);
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: messages[0].content };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: messages[0].content };
    },
  });
  await f.owner.prepare();
  for (const contextOwner of ['alice', 'bob', 'alice']) {
    await f.owner.generate([{ content: 'hello' }], () => {}, { signal: signal(), contextOwner, contextId: 'same-thread-id' });
  }
  expect(seen[0]).toBe(seen[2]); expect(seen[0]).not.toBe(seen[1]);
  await f.owner.close();
  expect(contexts.every(context => context.close.mock.calls.length === 1)).toBe(true);
});

it('answers after the request that started the model is stopped, and lets that request cancel the start', async () => {
  const f = fixture(), first = new AbortController();
  await f.owner.prepare({ signal: first.signal });
  first.abort(new Error('Response stopped'));
  await expect(f.owner.generate([{ content: 'next' }], () => {}, { signal: signal() })).resolves.toMatchObject({ content: 'next' });
  await f.owner.close();

  const opening = deferred(), g = fixture(), second = new AbortController();
  g.service.open.mockImplementation(async ({ options }) => { opening.resolve(options.signal); await new Promise((_, no) => options.signal.addEventListener('abort', () => no(options.signal.reason))); });
  const starting = g.owner.prepare({ signal: second.signal });
  await opening.promise;
  second.abort(new Error('Start stopped'));
  await expect(starting).rejects.toThrow('Start stopped');
});

it('isolates retained generation context across policies for the same tenant and conversation', async () => {
  const seen = [];
  const f = fixture({ supports: capability => capability === 'generationContext',
    createGenerationContext: () => ({ close() {}, getStats: () => ({ reusedTokens: 0 }) }),
    async *stream(messages, options) {
      seen.push(options.generationContext);
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'answer' };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'answer' };
    } });
  await f.owner.prepare();
  for (const privacy of [createExecutionPolicy(), createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }), createExecutionPolicy()]) {
    await f.owner.generate([{ content: 'private prompt' }], () => {}, { signal: signal(), contextOwner: 'alice', contextId: 'thread', privacy });
  }
  expect(seen[0]).toBe(seen[2]); expect(seen[0]).not.toBe(seen[1]);
  await f.owner.close();
});

it('isolates actual generation context by route while reusing public model weights', async () => {
  const seen = [];
  const f = fixture({ supports: capability => capability === 'generationContext',
    createGenerationContext: () => ({ close() {}, getStats: () => ({ reusedTokens: 0 }) }),
    async *stream(_messages, options) {
      seen.push(options.generationContext);
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'answer' };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'answer' };
    } });
  await f.owner.prepare();
  const request = { model: { id: 'fixture', identity: 'sha256:' + 'a'.repeat(64) }, privacy: createExecutionPolicy() };
  for (const offerId of ['a', 'b', 'a']) {
    const binding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { local: true, route: { offerId } }));
    await f.owner.generate([{ content: 'private prompt' }], () => {}, { signal: signal(), contextOwner: 'alice', contextId: 'thread',
      privacy: request.privacy, privacyBinding: binding });
  }
  expect(seen[0]).toBe(seen[2]); expect(seen[0]).not.toBe(seen[1]); expect(f.service.open).toHaveBeenCalledOnce();
  await f.owner.close();
});

it('reports the loaded session GPU without opening another device and clears it on retirement', async () => {
  const f = fixture({ deviceInfo: { vendor: 'AMD', description: 'Reported GPU', hostname: 'private-host' } });
  expect(f.owner.getState().hardware).toBeNull();
  await f.owner.prepare();
  expect(f.owner.getState().hardware).toEqual({ vendor: 'AMD', description: 'Reported GPU' });
  const result = await f.owner.generate([{ content: 'hello' }], () => {}, { signal: signal() });
  expect(result.hardware).toEqual(f.owner.getState().hardware);
  expect(f.service.open).toHaveBeenCalledOnce();
  await f.owner.close();
  expect(f.owner.getState().hardware).toBeNull();
});

it('coalesces preparation and retirement while preserving a resident between requests', async () => {
  const f = fixture(); await Promise.all([f.owner.prepare(), f.owner.prepare()]);
  const results = await Promise.all(['A', 'B'].map(content => f.owner.generate([{ role: 'user', content }], () => {}, { signal: signal() })));
  expect(results.map(result => result.content)).toEqual(['A', 'B']);
  expect(f.service.open).toHaveBeenCalledOnce(); expect(f.service.close).not.toHaveBeenCalled();
  expect(f.session.resetGenerationState).toHaveBeenCalledTimes(5);
  expect(f.owner.close()).toBe(f.owner.close()); await f.owner.close();
  expect(f.service.close).toHaveBeenCalledOnce(); expect(f.owner.getState().ready).toBe(false);
  await expect(f.owner.prepare()).rejects.toThrow('stopped');
});

it('applies a verified adapter per request and restores the base model without another model load', async () => {
  const selected = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64) };
  let active = null;
  const resolveAdapter = vi.fn(async () => ({ manifest: { baseModel: 'fixture' }, options: {} }));
  const f = fixture({
    loadLoRA: vi.fn(async () => { active = { digest: selected.identity }; }),
    unloadLoRA: vi.fn(async () => { active = null; }),
    async *stream(messages) { yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: (active ? 'adapted ' : 'base ') + messages[0].content }; yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: (active ? 'adapted ' : 'base ') + messages[0].content }; }
  }, { resolveAdapter });
  Object.defineProperties(f.session, {
    activeLoRA: { get: () => active ? 'fixture-adapter' : null },
    adapterDigest: { value: () => active?.digest }
  });
  await f.owner.prepare();
  const [adapted, base] = await Promise.all([
    f.owner.generate([{ content: 'A' }], () => {}, { signal: signal(), adapters: [selected] }),
    f.owner.generate([{ content: 'B' }], () => {}, { signal: signal() })
  ]);
  expect(adapted).toMatchObject({ content: 'adapted A', adapterIdentities: [selected.identity] });
  expect(base).toMatchObject({ content: 'base B', adapterIdentities: [] });
  expect(f.service.open).toHaveBeenCalledOnce(); expect(active).toBeNull();
  await f.owner.close();
});

it('keeps an evidenced adapter warm for consecutive turns and unloads it for a base request', async () => {
  const selected = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64), publication: {} };
  let active = null;
  const loadLoRA = vi.fn(async () => { active = selected.identity; });
  const f = fixture({ loadLoRA, unloadLoRA: async () => { active = null; } },
    { retainGovernedAdapter: true, resolveAdapter: async () => ({ manifest: { baseModel: 'fixture' }, options: {} }) });
  Object.defineProperties(f.session, { activeLoRA: { get: () => active }, adapterDigest: { value: () => active } });
  await f.owner.prepare();
  const run = adapters => f.owner.generate([{ content: 'answer' }], () => {}, { adapters, signal: signal() });
  try {
    await run([selected]); expect(f.owner.getState().activeAdapterIdentity).toBe(selected.identity);
    await run([selected]); expect(loadLoRA).toHaveBeenCalledOnce();
    expect((await run([])).adapterIdentities).toEqual([]);
    expect(f.owner.getState().activeAdapterIdentity).toBe(null);
  } finally { await f.owner.close(); }
});

it('rejects mismatched Doppler execution evidence and retires the session', async () => {
  const selected = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64) };
  let active = null; const streamed = vi.fn();
  const f = fixture({ loadLoRA: async () => { active = { digest: 'sha256:' + 'c'.repeat(64) }; },
    unloadLoRA: async () => { active = null; },
    async *stream() { streamed(); yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'must not run' }; }
  }, { resolveAdapter: async () => ({ manifest: { baseModel: 'fixture' }, options: {} }) });
  Object.defineProperties(f.session, { activeLoRA: { get: () => active && 'wrong' }, adapterDigest: { value: () => active?.digest } });
  await f.owner.prepare();
  await expect(f.owner.generate([], () => {}, { signal: signal(), adapters: [selected] })).rejects.toThrow('different adapter');
  expect(streamed).toHaveBeenCalledOnce(); expect(active).toBeNull();
  expect(f.owner.getState().ready).toBe(false); await f.owner.close();
});

it('qualifies adapter readiness through the pinned scoped API evidence without an identity getter', async () => {
  const selected = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64) };
  let active = null;
  const f = fixture({ loadLoRA: async () => { active = selected.identity; }, unloadLoRA: async () => { active = null; } }, {
    model: { id: 'fixture', provider: 'doppler', identity: selected.baseModelIdentity, adapters: [selected] },
    resolveAdapter: async () => ({ manifest: { baseModel: 'fixture' }, options: {} })
  });
  Object.defineProperties(f.session, { activeLoRA: { get: () => active && 'adapter' }, adapterDigest: { value: () => active } });
  expect(f.session.activeLoRAIdentity).toBeUndefined();
  await f.owner.prepare();
  expect(f.owner.getState()).toMatchObject({ ready: true, adapterIdentities: [selected.identity] });
  expect(active).toBeNull(); await f.owner.close();
});

it('does not reuse a session when adapter removal fails', async () => {
  const selected = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64) };
  let active = null;
  const f = fixture({ loadLoRA: async () => { active = { digest: selected.identity }; },
    unloadLoRA: async () => { throw new Error('adapter removal failed'); }
  }, { resolveAdapter: async () => ({ manifest: { baseModel: 'fixture' }, options: {} }) });
  Object.defineProperties(f.session, { activeLoRA: { get: () => active && 'adapter' }, adapterDigest: { value: () => active?.digest } });
  await f.owner.prepare();
  await expect(f.owner.generate([{ content: 'A' }], () => {}, { signal: signal(), adapters: [selected] })).rejects.toThrow('adapter removal failed');
  expect(f.owner.getState().ready).toBe(false); expect(f.service.close).toHaveBeenCalledOnce();
  await f.owner.close();
});

describe('an adapter that cannot be switched to', () => {
  const adapter = digit => ({ identity: 'sha256:' + digit.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64), publication: {} });
  const kept = adapter('b'), wanted = adapter('c');
  // Like Doppler, the session replaces its adapter in one step, after everything that can fail.
  const switching = async ({ fetchAdapter = () => {}, load = () => {}, ...overrides } = {}) => {
    const s = { active: null, calls: [], failing: true };
    const failOnWanted = async (selected, step) => { if (s.failing && selected.identity === wanted.identity) await step(s); };
    s.f = fixture({
      loadLoRA: async manifest => { s.calls.push('load'); await failOnWanted(manifest, load); s.active = manifest.identity; },
      unloadLoRA: async () => { s.calls.push('unload'); s.active = null; }, ...overrides
    }, { retainGovernedAdapter: true, resolveAdapter: async (selected, { signal: stop }) => {
      await failOnWanted(selected, () => fetchAdapter(stop));
      return { manifest: { baseModel: 'fixture', identity: selected.identity }, options: {} };
    } });
    Object.defineProperties(s.f.session, { activeLoRA: { get: () => s.active }, adapterDigest: { value: () => s.active } });
    await s.f.owner.prepare();
    s.ask = (adapters, stop = signal()) => s.f.owner.generate([{ content: 'answer' }], () => {}, { adapters, signal: stop });
    expect((await s.ask([kept])).adapterIdentities).toEqual([kept.identity]);
    s.calls.length = 0;
    return s;
  };
  const stillServes = async s => {
    expect(s.active).toBe(kept.identity); expect(s.calls).not.toContain('unload');
    expect(s.f.owner.getState()).toMatchObject({ ready: true, phase: 'ready', error: null, activeAdapterIdentity: kept.identity });
    s.calls.length = 0;
    expect((await s.ask([kept])).adapterIdentities).toEqual([kept.identity]);
    expect(s.calls).toEqual([]);
    s.failing = false;
    expect((await s.ask([wanted])).adapterIdentities).toEqual([wanted.identity]);
    expect((await s.ask([])).adapterIdentities).toEqual([]);
    expect(s.f.service.open).toHaveBeenCalledOnce();
  };

  it.each([
    ['cannot be fetched', { fetchAdapter: () => { throw new Error('refused'); } }],
    ['does not fit', { load: () => { throw new Error('refused'); } }],
    ['fails with an error that cannot be marked', { load: () => { throw Object.freeze(new Error('refused')); } }],
    ['fails without an error object', { fetchAdapter: () => { throw 'refused'; } }],
  ])('fails its own request only and leaves the kept adapter in place when it %s', async (_name, failure) => {
    const s = await switching(failure);
    try {
      await expect(s.ask([wanted])).rejects.toThrow('refused');
      await stillServes(s);
    } finally { await s.f.owner.close(); }
  });

  it('leaves the kept adapter in place when its request is stopped during the fetch', async () => {
    const entered = deferred(), stop = new AbortController();
    const s = await switching({ fetchAdapter: stopped => new Promise((_, reject) => {
      stopped.addEventListener('abort', () => reject(stopped.reason), { once: true }); entered.resolve();
    }) });
    try {
      const asked = expect(s.ask([wanted], stop.signal)).rejects.toThrow('stopped');
      await entered.promise; stop.abort(new Error('stopped')); await asked;
      expect(stop.signal.reason.recoverableSession).toBeUndefined();
      await stillServes(s);
    } finally { await s.f.owner.close(); }
  });

  it('keeps the base model open when no adapter was active', async () => {
    const load = vi.fn(), f = fixture({ loadLoRA: load }, { resolveAdapter: async () => { throw new Error('refused'); } });
    await f.owner.prepare();
    await expect(f.owner.generate([{ content: 'A' }], () => {}, { signal: signal(), adapters: [wanted] })).rejects.toThrow('refused');
    await expect(f.owner.generate([{ content: 'B' }], () => {}, { signal: signal() })).resolves.toMatchObject({ content: 'B', adapterIdentities: [] });
    expect(load).not.toHaveBeenCalled(); expect(f.service.open).toHaveBeenCalledOnce();
    await f.owner.close();
  });

  it('retires the model when the failed switch changed the session', async () => {
    const s = await switching({ load: state => { state.active = 'half'; throw new Error('broke halfway'); } });
    await expect(s.ask([wanted])).rejects.toThrow('broke halfway');
    expect(s.active).toBe(null);
    expect(s.f.owner.getState()).toMatchObject({ ready: false, phase: 'failed', error: 'broke halfway' });
    await s.f.owner.close();
  });

  it('retires the model when the session cannot be reset after the failed switch', async () => {
    let lost = false;
    const s = await switching({ load: () => { lost = true; throw new Error('refused'); },
      resetGenerationState: vi.fn(() => { if (lost) throw new Error('device lost'); }) });
    await expect(s.ask([wanted])).rejects.toThrow('device lost');
    expect(s.f.owner.getState()).toMatchObject({ ready: false, phase: 'failed' });
    await s.f.owner.close();
  });
});

it('retires a failed resident and prevents queued work from borrowing the retired handle', async () => {
  const gate = deferred(), entered = deferred(), calls = [];
  const f = fixture({ async *stream(messages) { calls.push(messages); entered.resolve(); await gate.promise; throw new Error('GPU lost'); } });
  await f.owner.prepare();
  const first = f.owner.generate([{ content: 'A' }], () => {}, { signal: signal() });
  const failed = expect(first).rejects.toThrow('GPU lost'); await entered.promise;
  const second = f.owner.generate([{ content: 'B' }], () => {}, { signal: signal() });
  const retired = expect(second).rejects.toThrow('retired'); gate.resolve(); await failed; await retired;
  expect(calls).toHaveLength(1); expect(f.owner.getState()).toMatchObject({ ready: false, phase: 'failed' });
  await f.owner.close(); expect(f.service.close).toHaveBeenCalledOnce();
});

// Doppler refused one of Inkling 2 Mini's answers on 2026-12-24, and that one answer stopped the server.
it.each([['cannot be read', 'Invalid Inkling 2 text response boundary.'], ['is blank', 'Provider returned no text']])(
  'fails only the request whose answer %s and keeps serving', async (_name, message) => {
    const f = fixture({ async *stream(messages) {
      const bad = messages[0].content === 'A', text = bad ? '' : messages[0].content;
      if (bad && message.startsWith('Invalid')) throw Object.assign(new Error(message), { code: 'DOPPLER_GENERATION_OUTPUT_INVALID' });
      if (text) yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: text,
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'stop-token', promptTokenCount: 1, generatedTokenCount: 1 } };
    } });
    await f.owner.prepare();
    f.session.resetGenerationState.mockClear();
    const first = f.owner.generate([{ content: 'A' }], () => {}, { signal: signal() });
    const second = f.owner.generate([{ content: 'B' }], () => {}, { signal: signal() });
    await expect(first).rejects.toThrow(message);
    // The answer that waited behind it is given, after the session was reset before and after each.
    await expect(second).resolves.toMatchObject({ content: 'B' });
    expect(f.session.resetGenerationState).toHaveBeenCalledTimes(4);
    expect(f.owner.getState()).toMatchObject({ ready: true, phase: 'ready', error: null, completed: 1 });
    expect(f.service.close).not.toHaveBeenCalled();
    await f.owner.close();
  });

it('retires a model whose answers cannot be read for three people in a row, not for one who asks again', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    // The words before the refusal reach the requester, as Inkling's did.
    const f = fixture({ async *stream(messages) {
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: messages[0].content };
      if (messages[0].content === 'bad') throw Object.assign(new Error('unreadable'), { code: 'DOPPLER_GENERATION_OUTPUT_INVALID' });
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: messages[0].content };
    } });
    await f.owner.prepare();
    const ask = (content, contextOwner) => f.owner.generate([{ content }], () => {}, { signal: signal(), contextOwner });
    for (const owner of ['a', 'a', 'a', 'a', 'b']) await expect(ask('bad', owner)).rejects.toThrow('unreadable');
    await expect(ask('good', 'c')).resolves.toMatchObject({ content: 'good' });
    for (const owner of ['a', 'b']) await expect(ask('bad', owner)).rejects.toThrow('unreadable');
    expect(f.owner.getState()).toMatchObject({ ready: true, phase: 'ready', error: null });
    await expect(ask('bad', 'c')).rejects.toThrow('unreadable');
    expect(f.owner.getState()).toMatchObject({ ready: false, phase: 'failed', error: 'unreadable' });
    // Each is logged with the model and the reason, never with what was asked or answered.
    expect(warn).toHaveBeenCalledTimes(8);
    expect(warn.mock.calls.at(-1)).toEqual(['[Model] fixture: an answer could not be read (3 of 3 requesters): unreadable']);
    await f.owner.close();
  } finally { warn.mockRestore(); }
});

it('removes a kept adapter after an answer that cannot be read, and loads it again for the next', async () => {
  const selected = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: 'sha256:' + 'a'.repeat(64), publication: {} };
  let active = null, bad = false;
  const loadLoRA = vi.fn(async () => { active = selected.identity; });
  const f = fixture({ loadLoRA, unloadLoRA: async () => { active = null; },
    async *stream(messages) {
      if (bad) throw Object.assign(new Error('unreadable'), { code: 'DOPPLER_GENERATION_OUTPUT_INVALID' });
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: messages[0].content };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: messages[0].content };
    } }, { retainGovernedAdapter: true, resolveAdapter: async () => ({ manifest: { baseModel: 'fixture' }, options: {} }) });
  Object.defineProperties(f.session, { activeLoRA: { get: () => active }, adapterDigest: { value: () => active } });
  await f.owner.prepare();
  const run = () => f.owner.generate([{ content: 'answer' }], () => {}, { adapters: [selected], signal: signal() });
  try {
    await run(); expect(active).toBe(selected.identity);
    bad = true; await expect(run()).rejects.toThrow('unreadable');
    expect(active).toBe(null);
    bad = false; expect((await run()).adapterIdentities).toEqual([selected.identity]);
    expect(loadLoRA).toHaveBeenCalledTimes(2);
  } finally { await f.owner.close(); }
});

it('retires the model when an answer cannot be read and the session cannot be reset', async () => {
  let failing = false;
  const f = fixture({ resetGenerationState: vi.fn(() => { if (failing) throw new Error('reset failed'); }),
    async *stream() { failing = true; throw Object.assign(new Error('unreadable'), { code: 'DOPPLER_GENERATION_OUTPUT_INVALID' }); } });
  await f.owner.prepare();
  await expect(f.owner.generate([{ content: 'A' }], () => {}, { signal: signal() })).rejects.toThrow('reset failed');
  expect(f.owner.getState()).toMatchObject({ ready: false, phase: 'failed' });
  await f.owner.close();
});

it('close keeps ownership through running execution and a failed cleanup stays observable', async () => {
  const gate = deferred(), entered = deferred();
  const f = fixture({ async *stream() { entered.resolve(); await gate.promise; yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'late' }; } });
  await f.owner.prepare();
  const request = f.owner.generate([{ content: 'A' }], () => {}, { signal: signal() });
  const cancelled = expect(request).rejects.toThrow('stopped'); await entered.promise;
  f.service.close.mockRejectedValue(new Error('cleanup failed'));
  const close = f.owner.close(), failure = expect(close).rejects.toThrow('cleanup failed');
  expect(f.service.close).not.toHaveBeenCalled(); expect(f.owner.getState().ready).toBe(false);
  gate.resolve(); await cancelled; await failure;
  expect(f.owner.getState()).toMatchObject({ phase: 'failed', error: 'cleanup failed', ready: false });
  expect(f.service.close).toHaveBeenCalledOnce();
});

it('removes a waiter whose progress observer throws without wedging the device', async () => {
  const service = {}, gate = deferred(), started = deferred(), called = vi.fn();
  const first = withDevice(service, signal(), async () => { started.resolve(); await gate.promise; });
  await started.promise;
  await expect(withDevice(service, signal(), called, () => { throw new Error('observer'); })).rejects.toThrow('observer');
  const next = withDevice(service, signal(), called); gate.resolve(); await first; await next;
  expect(called).toHaveBeenCalledOnce();
});

it('installs single-flight promises before notifying reentrant lifecycle observers', async () => {
  const f = fixture(); let owner, reenteredPrepare, reenteredClose;
  owner = createWorkResidentProvider({ service: f.service,
    model: { id: 'fixture', provider: 'doppler' }, generation: {}, maxOutcomeCharacters: 100,
    onChange(state) {
      if (state.phase === 'loading') reenteredPrepare = owner.prepare();
      if (state.phase === 'stopping') reenteredClose = owner.close();
    } });
  const preparing = owner.prepare(); expect(reenteredPrepare).toBe(preparing); await preparing;
  const closing = owner.close(); expect(reenteredClose).toBe(closing); await closing;
  expect(f.service.open).toHaveBeenCalledOnce(); expect(f.service.close).toHaveBeenCalledOnce();
});

it('snapshots queued conversation input before the caller can mutate it', async () => {
  const gate = deferred(), started = deferred();
  const f = fixture(); await f.owner.prepare();
  const held = withDevice(f.service, signal(), async () => { started.resolve(); await gate.promise; });
  await started.promise;
  const messages = [{ role: 'user', content: 'original' }];
  const request = f.owner.generate(messages, () => {}, { signal: signal() });
  messages[0].content = 'mutated'; gate.resolve(); await held;
  expect((await request).content).toBe('original'); await f.owner.close();
});

it('captures runtime timing before cleanup resets it, without counting text chunks as tokens', async () => {
  let stats = null;
  const f = fixture({
    advanced: { getStats: () => stats },
    resetGenerationState() { stats = null; },
    async *stream() {
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'One chunk, several tokens \u{1F30D}' };
      stats = { totalTimeMs: 400, prefillTimeMs: 100, decodeTimeMs: 300, ttftMs: 110, tokensGenerated: 7 };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'One chunk, several tokens \u{1F30D}' };
    }
  });
  await f.owner.prepare();
  const result = await f.owner.generate([], () => {}, { signal: signal() });
  expect(stats).toBeNull();
  expect(result.timing).toEqual({ totalMs: 400, prefillMs: 100, decodeMs: 300, firstTokenMs: 110, generatedTokenCount: 7 });
  expect(f.owner.getState().production).toEqual({ outputTokens: 7, missingTokenCounts: 0 });
  await f.owner.close();
});

it('marks output counts missing when a completed result carries no token measurement', async () => {
  const onComplete = vi.fn(), f = fixture({}, { onComplete }); await f.owner.prepare();
  await f.owner.generate([{ content: 'not a token count' }], () => {}, { signal: signal() });
  expect(f.owner.getState()).toMatchObject({ completed: 1, production: { outputTokens: 0, missingTokenCounts: 1 } });
  expect(onComplete).toHaveBeenCalledExactlyOnceWith({ modelId: 'fixture', modelIdentity: 'sha256:' + 'a'.repeat(64), outputTokens: null });
  await f.owner.close();
});

it('does not record failed or cancelled execution as completed contribution', async () => {
  const onComplete = vi.fn();
  const f = fixture({ async *stream() { throw Error('execution failed'); } }, { onComplete });
  await f.owner.prepare();
  await expect(f.owner.generate([], () => {}, { signal: signal() })).rejects.toThrow('execution failed');
  expect(onComplete).not.toHaveBeenCalled(); await f.owner.close();
  const cancelled = fixture({}, { onComplete }); await cancelled.owner.prepare();
  await expect(cancelled.owner.generate([], () => {}, { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(onComplete).not.toHaveBeenCalled(); await cancelled.owner.close();
});


it('rejects loader callbacks after preparation settles without altering ready execution', async () => {
  const gate = deferred(), f = fixture();
  f.service.open.mockImplementation(() => gate.promise);
  const preparing = f.owner.prepare();
  await vi.waitFor(() => expect(f.service.open).toHaveBeenCalledOnce());
  const report = f.service.open.mock.calls[0][0].options.onProgress;
  report({ kind: 'receiving', receivedBytes: 60, totalBytes: 100, path: 'one' });
  report({ kind: 'receiving', receivedBytes: 10, totalBytes: 100, path: 'one' });
  expect(f.owner.getState().progress.receivedBytes).toBe(60);
  gate.resolve(f.session); await preparing;
  const before = f.owner.getState();
  report({ kind: 'receiving', receivedBytes: 1, totalBytes: 100, path: 'late' });
  expect(f.owner.getState()).toEqual(before);
  expect((await f.owner.generate([{ content: 'Still usable' }], () => {}, { signal: signal() })).content).toBe('Still usable');
  await f.owner.close();
});

it.skipIf(host === 'native')('keeps the cache lease through failed GPU cleanup and releases it only after successful retirement', async () => {
  const { withUnusedModelStorage, MODEL_STORAGE_LOCK } = await import('../../shared/infrastructure/model-storage-lock.js');
  let held = false;
  const locks = { async request(name, options, operation) {
    if (name !== MODEL_STORAGE_LOCK) return operation({ name });
    if (held && options.ifAvailable) return operation(null);
    held = true; try { return await operation({ name }); } finally { held = false; }
  } };
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  const f = fixture();
  try {
    await f.owner.prepare();
    await expect(withUnusedModelStorage(() => 'remove', locks)).rejects.toThrow('in use');
    f.service.close.mockRejectedValueOnce(Error('GPU cleanup incomplete'));
    await expect(f.owner.close()).rejects.toThrow('GPU cleanup incomplete');
    await expect(withUnusedModelStorage(() => 'remove', locks)).rejects.toThrow('in use');
    await f.owner.close();
    expect(await withUnusedModelStorage(() => 'remove', locks)).toBe('remove');
  } finally {
    await f.owner.close();
    if (descriptor) Object.defineProperty(navigator, 'locks', descriptor); else delete navigator.locks;
  }
});

it('rejects requests whose prompt plus output budget exceed maxSeqLen without clamping or retiring the resident', async () => {
  const seenMaxTokens = [];
  const f = fixture({
    supports: capability => capability === 'advanced' || capability === 'generationContext',
    createGenerationContext: vi.fn(() => ({ close: vi.fn(), getStats: () => ({ allocatedBytes: 4096, cachedTokens: 32 }) })),
    advanced: {
      createIncrementalDecoder: () => ({ push: token => token, finish: () => '' }),
      getGenerationGeometry: () => ({ vocabSize: 151936, maxSeqLen: 2048 }),
      tokenizePrompt: messages => new Array(Number(messages[0].tokenCount))
    },
    async *stream(_messages, options) {
      seenMaxTokens.push(options.maxTokens);
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'admitted reply' };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'admitted reply',
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'stop-token', promptTokenCount: 1070, generatedTokenCount: 48 } };
    }
  }, {
    generation: { maxTokens: 512, useChatTemplate: true },
    loadOptions: { runtimeConfig: { shared: { bufferPool: { budget: { maxTotalBytes: 400000000 } } } } }
  });
  await f.owner.prepare();
  expect(f.owner.getState().contextCache?.maxBytes).toBe(100000000);
  // The context preview measures with the same chat-template count and limit, on this computer, without generating.
  const measured = await f.owner.measurePrompt([{ role: 'user', content: 'full envelope', tokenCount: 1645 }]);
  expect(measured).toEqual({ promptTokens: 1645, maxSeqLen: 2048, useChatTemplate: true, defaultOutputTokens: 512 });
  expect(projectContextBudget({ messages: [], model: { name: 'Fixture' }, route: 'local',
    measured: { promptTokens: measured.promptTokens, limit: measured.maxSeqLen, outputTokens: 512 } }).state).toBe('over');
  expect(projectContextBudget({ messages: [], model: { name: 'Fixture' }, route: 'local',
    measured: { promptTokens: 1536, limit: measured.maxSeqLen, outputTokens: 512 } }).state).not.toBe('over');
  expect(seenMaxTokens).toEqual([]);

  // Full-envelope request (1645 + 512 = 2157 > 2048) is rejected outright rather than silently clamping maxTokens.
  await expect(f.owner.generate([{ role: 'user', content: 'full envelope', tokenCount: 1645 }], () => {},
    { signal: signal(), maxOutputTokens: 512, contextOwner: 'peer:u1', contextId: 'thread-1' }))
    .rejects.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', recoverableSession: true, status: 400 });
  expect(seenMaxTokens).toEqual([]);

  // Over-ceiling prompt (2048 + 512 > 2048) is also rejected without retiring the resident.
  await expect(f.owner.generate([{ role: 'user', content: 'over limit', tokenCount: 2048 }], () => {},
    { signal: signal(), maxOutputTokens: 512, contextOwner: 'peer:u1', contextId: 'thread-1' }))
    .rejects.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', recoverableSession: true, status: 400 });

  expect(f.owner.getState()).toMatchObject({ phase: 'ready', ready: true, error: null });
  // Per-candidate prompt (1070 + 512 = 1582 <= 2048) fits and executes with the full 512-token budget.
  const admitted = await f.owner.generate([{ role: 'user', content: 'per-candidate', tokenCount: 1070 }], () => {},
    { signal: signal(), maxOutputTokens: 512, contextOwner: 'peer:u2', contextId: 'thread-2' });
  expect(admitted.content).toBe('admitted reply');
  expect(seenMaxTokens).toEqual([512]);
  // Exact boundary (1536 + 512 = 2048) is also admitted with the full 512-token budget.
  await f.owner.generate([{ role: 'user', content: 'exact fit', tokenCount: 1536 }], () => {},
    { signal: signal(), maxOutputTokens: 512, contextOwner: 'peer:u2', contextId: 'thread-3' });
  expect(seenMaxTokens).toEqual([512, 512]);
  // Without a request budget the configured default is a ceiling: it shrinks to the remaining context,
  // and only a prompt that leaves no room is rejected.
  await f.owner.generate([{ role: 'user', content: 'default ceiling', tokenCount: 1800 }], () => {},
    { signal: signal(), contextOwner: 'peer:u3', contextId: 'thread-4' });
  expect(seenMaxTokens).toEqual([512, 512, 248]);
  await expect(f.owner.generate([{ role: 'user', content: 'no room', tokenCount: 2048 }], () => {},
    { signal: signal(), contextOwner: 'peer:u3', contextId: 'thread-5' }))
    .rejects.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', recoverableSession: true, status: 400 });
  expect(f.owner.getState()).toMatchObject({ phase: 'ready', ready: true, error: null });
  await f.owner.close();
});

// Doppler 0.3.0 reports context-limit when an answer has used the last token there is room for: one more than fits
// behind the prompt, because that token is sampled and never read (its decode loop and tests/inference/context-limit-gpu.test.js).
const dopplerEnding = (prompt, budget, holds) => {
  const room = holds - prompt + 1, made = Math.min(budget, room);
  return { schema: 'doppler.generation-completion/v1', stopReason: made >= room ? 'context-limit' : 'max-tokens',
    promptTokenCount: prompt, generatedTokenCount: made };
};

it('never lets a budgeted answer end in context-limit, which an older requester would refuse', async () => {
  const holds = 2048, budgets = [];
  const f = fixture({
    supports: capability => capability === 'advanced',
    advanced: { createIncrementalDecoder: () => ({ push: token => token, finish: () => '' }),
      getGenerationGeometry: () => ({ vocabSize: 151936, maxSeqLen: holds }),
      tokenizePrompt: messages => new Array(Number(messages[0].tokenCount)) },
    async *stream(messages, options) {
      budgets.push(options.maxTokens);
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'long' };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'long', completion: dopplerEnding(messages[0].tokenCount, options.maxTokens, holds) };
    }
  }, { generation: { maxTokens: 512, useChatTemplate: true } });
  await f.owner.prepare();
  for (const [tokenCount, maxOutputTokens] of [[1536, 512], [1800, undefined], [2046, undefined], [2047, undefined], [2047, 1]]) {
    const result = await f.owner.generate([{ role: 'user', content: 'x', tokenCount }], () => {}, { signal: signal(), maxOutputTokens });
    expect(result.completion.stopReason).toBe('max-tokens');
  }
  expect(budgets).toEqual([512, 248, 2, 1, 1]);
  await f.owner.close();
});

it('stays loaded when thinking alone fills the context for several people', async () => {
  let text = '';
  const f = fixture({ async *stream() {
    if (text) yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text };
    yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: text, completion: dopplerEnding(10, 99, 20) };
  } });
  await f.owner.prepare();
  for (const contextOwner of ['peer:a', 'peer:b', 'peer:c', 'peer:d']) {
    expect(await f.owner.generate([{ content: 'hello' }], () => {}, { signal: signal(), contextOwner }))
      .toMatchObject({ content: '', completion: { stopReason: 'context-limit', promptTokenCount: 10, generatedTokenCount: 11 } });
  }
  expect(f.owner.getState()).toMatchObject({ phase: 'ready', ready: true, error: null });
  text = 'an answer';
  expect((await f.owner.generate([{ content: 'hello' }], () => {}, { signal: signal(), contextOwner: 'peer:a' })).content).toBe('an answer');
  await f.owner.close();
});

it('projects the shared device queue rather than counting only this provider calls', async () => {
  const f = fixture(); await f.owner.prepare();
  const hold = deferred(), entered = deferred();
  const otherWork = withDevice(f.service, signal(), async () => { entered.resolve(); await hold.promise; });
  await entered.promise;
  const pending = f.owner.generate([{ content: 'hello' }], () => {}, { signal: signal() });
  expect(f.owner.getState().deviceQueue).toEqual({ capacity: 1, active: 1, queued: 1 });
  hold.resolve(); await Promise.all([otherWork, pending]);
  expect(f.owner.getState().deviceQueue).toEqual({ capacity: 1, active: 0, queued: 0 });
  await f.owner.close();
});

});
