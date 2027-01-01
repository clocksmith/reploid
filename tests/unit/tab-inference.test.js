import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTabInference } from '../../shared/host/tab-inference.js';
import { createHeldModels } from '../../shared/host/held-models.js';
import { openBrowserTab } from '../../shared/host/browser-tab.js';
import { orderedChatModel } from '../fixtures/ordered-chat-model.js';

const approvals = vi.hoisted(() => []);
vi.mock('../../shared/config/partition-releases.json', () => ({ default: { approvals } }));
afterEach(() => { approvals.length = 0; });

const adapter = { id: 'adapter', identity: 'sha256:' + 'b'.repeat(64) };
const model = { id: 'model', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler' };
const tuned = { ...model, availableAdapters: [{ ...adapter, baseModelIdentity: model.identity }] };
const splitModel = { ...model, availability: 'ready', adapters: [], partition: { planId: 'sha256:plan', participantA: 'a', participantB: 'b' } };
const pin = { id: model.id, identity: model.identity };
const allowMetadata = ['model-id', 'timing', 'length', 'access-patterns'];
const asks = route => ({ protection: 'plaintext', route, ...(route === 'local' ? {} : { participants: { kind: 'open' } }), allowMetadata });
const messages = [{ role: 'user', content: 'private question' }];
const NOWHERE = { code: 'EXECUTION_ROUTE_UNAVAILABLE' };

function boot({ stored = [], serving = false, models = [model], partitionModels = [], ...options } = {}) {
  const ran = [];
  const scheduler = { getState: () => ({}), async schedule(request, controls) {
    ran.push(request); controls.onState('executing'); controls.onDelta('lo'); controls.onDelta('cal');
    return { model: request.model.id, modelIdentity: request.model.identity, provider: 'doppler', content: 'local',
      adapterIdentities: (request.model.adapters || []).map(item => item.identity) };
  } };
  const swarm = { generate: vi.fn(async () => { throw new Error('not reached in these tests'); }), hasProvider: () => serving };
  const partitions = { getModels: () => partitionModels, generate: vi.fn(async () => { throw new Error('split ran'); }) };
  const scan = vi.fn(async () => stored), eventTarget = new EventTarget();
  const held = createHeldModels({ scan, eventTarget });
  const tab = createTabInference({ swarm, partitions, scheduler, held, models, ...options });
  return { ...tab, ran, swarm, partitions, scan, eventTarget };
}
const ask = async (tab, route, input = {}) => {
  const plan = await tab.inference.prepare({ model: pin, execution: asks(route), ...input });
  const run = await tab.inference.run({ planId: plan.id, requestId: 'r-' + route, input: { messages } }, { approve: () => true });
  const events = [];
  for await (const event of run.events) events.push(event.type);
  return { plan, events, result: await run.result };
};

describe('the client API of a browser tab', () => {
  it('answers on this computer when it holds the model, and the network hears nothing', async () => {
    const tab = boot({ stored: [model], serving: true });
    const { plan, events, result } = await ask(tab, 'auto', { generation: { maxOutputTokens: 5 } });
    expect(plan.routeKind).toBe('local');
    expect(events).toEqual(['admitted', 'output.delta', 'output.delta', 'completed']);
    expect(result).toMatchObject({ status: 'completed', output: { text: 'local' } });
    expect(tab.ran[0]).toMatchObject({ maxOutputTokens: 5, messages, privacy: { placement: 'network-allowed' } });
    expect(tab.swarm.generate).not.toHaveBeenCalled();
    await tab.close();
  });

  it('keeps an explicit route: local never leaves this computer, remote never runs on it', async () => {
    const empty = boot({ serving: true });
    await expect(empty.inference.prepare({ model: pin, execution: asks('local') })).rejects.toMatchObject(NOWHERE);
    expect((await empty.inference.prepare({ model: pin, execution: asks('auto') })).routeKind).toBe('remote');
    await empty.close();
    const holder = boot({ stored: [model], serving: true });
    const { result } = await ask(holder, 'remote');
    expect(result.status).toBe('failed');
    expect(holder.swarm.generate).toHaveBeenCalledTimes(1);
    expect(holder.ran).toEqual([]);
    await holder.close();
  });

  describe('after this computer failed to load a model it holds', () => {
    /** A scheduler whose load fails while `broken.reason` is set. */
    const failing = broken => ({ getState: () => ({}), async schedule(request, controls) {
      controls.onState('queued'); controls.onState('loading');
      await broken.wait?.(controls.signal);
      if (broken.reason) throw new Error(broken.reason);
      controls.onState('executing');
      if (broken.answer) throw new Error(broken.answer);
      return { model: request.model.id, modelIdentity: request.model.identity, provider: 'doppler', content: 'local', adapterIdentities: [] };
    } });
    const prepare = (tab, route) => tab.inference.prepare({ model: pin, execution: asks(route) });

    it('refuses auto with the reason and sends nothing, although another computer could answer', async () => {
      const tab = boot({ stored: [model], serving: true, scheduler: failing({ reason: 'out of memory' }) });
      const early = await prepare(tab, 'auto');
      expect((await ask(tab, 'auto')).result).toMatchObject({ status: 'failed', error: { message: 'out of memory' } });
      await expect(prepare(tab, 'auto')).rejects.toMatchObject({ ...NOWHERE, message: expect.stringMatching(/could not load this model \(out of memory\).*Nothing was sent/) });
      // A plan made before the failure is checked again when it runs.
      await expect(tab.inference.run({ planId: early.id, requestId: 'early', input: { messages } })).rejects.toMatchObject(NOWHERE);
      expect(tab.swarm.generate).not.toHaveBeenCalled();
      // The person may still name either computer.
      expect((await prepare(tab, 'remote')).routeKind).toBe('remote');
      expect((await prepare(tab, 'local')).routeKind).toBe('local');
      await tab.close();
    });

    it('takes this computer again once an explicit local request loaded the model', async () => {
      const broken = { reason: 'out of memory' }, tab = boot({ stored: [model], scheduler: failing(broken) });
      await ask(tab, 'auto');
      broken.reason = null;
      expect((await ask(tab, 'local')).result.status).toBe('completed');
      expect((await prepare(tab, 'auto')).routeKind).toBe('local');
      await tab.close();
    });

    it('does not count a stopped load or an answer that failed after loading', async () => {
      const answered = boot({ stored: [model], scheduler: failing({ answer: 'answer failed' }) });
      expect((await ask(answered, 'auto')).result.status).toBe('failed');
      expect((await prepare(answered, 'auto')).routeKind).toBe('local');
      await answered.close();
      const began = Promise.withResolvers();
      const stopped = boot({ stored: [model], scheduler: failing({ wait: signal => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }); began.resolve();
      }) }) });
      const plan = await prepare(stopped, 'auto');
      const run = await stopped.inference.run({ planId: plan.id, requestId: 'stopped', input: { messages } });
      await began.promise; run.cancel();
      expect((await run.result).status).toBe('cancelled');
      expect((await prepare(stopped, 'auto')).routeKind).toBe('local');
      await stopped.close();
    });
  });

  it('never runs on this computer when the app turned that off', async () => {
    const tab = boot({ stored: [model], serving: true, localExecution: false });
    await expect(tab.inference.prepare({ model: pin, execution: asks('local') })).rejects.toMatchObject(NOWHERE);
    expect((await tab.inference.prepare({ model: pin, execution: asks('auto') })).routeKind).toBe('remote');
    expect((await tab.inference.listModels()).models[0].routes).toEqual([{ route: 'remote', availability: 'ready' }]);
    expect(tab.scan).not.toHaveBeenCalled();
    await tab.close();
  });

  it('lists and plans the private split only while the tab is in that room', async () => {
    const tab = boot({ models: [], partitionModels: [orderedChatModel()], localExecution: false });
    let discoveryScope = 'private';
    tab.swarm.getState = () => ({ discoveryScope });
    const prepare = () => tab.inference.prepare({ model: pin, execution: asks('split') });
    expect((await tab.inference.listModels()).models).toMatchObject([{ ...pin, routes: [{ route: 'split', availability: 'ready' }] }]);
    const plan = await prepare();
    expect(plan.routeKind).toBe('split');
    discoveryScope = 'public';
    expect((await tab.inference.listModels()).models).toEqual([]);
    await expect(prepare()).rejects.toMatchObject(NOWHERE);
    await expect(tab.inference.run({ planId: plan.id, requestId: 'left', input: { messages } })).rejects.toMatchObject(NOWHERE);
    expect(tab.partitions.generate).not.toHaveBeenCalled();
    await tab.close();
  });

  it('never substitutes a restarted private stage between preparation and dispatch', async () => {
    const partitionModels = [orderedChatModel()];
    const tab = boot({ models: [], partitionModels, localExecution: false });
    tab.swarm.getState = () => ({ discoveryScope: 'private' });
    const plan = await tab.inference.prepare({ model: pin, execution: asks('split') });
    partitionModels[0].partition.route.stages[1].executionId = 'restarted';
    await expect(tab.inference.run({ planId: plan.id, requestId: 'restart', input: { messages } })).rejects.toMatchObject(NOWHERE);
    expect(tab.partitions.generate).not.toHaveBeenCalled();
    await tab.close();
  });

  it('runs a public split only on an approved plan', async () => {
    const tab = boot({ models: [], partitionModels: [splitModel] });
    await expect(tab.inference.prepare({ model: pin, execution: asks('split') })).rejects.toMatchObject(NOWHERE);
    expect((await tab.inference.listModels()).models).toEqual([]);
    approvals.push({ modelId: model.id, modelIdentity: model.identity, partition: splitModel.partition, adapterIdentities: [], evidence: 'test-fixture://split' });
    const { plan, result } = await ask(tab, 'split');
    // A split cannot apply an output limit, so the plan is refused, not the running answer.
    for (const route of ['split', 'auto']) {
      await expect(tab.inference.prepare({ model: pin, generation: { maxOutputTokens: 5 }, execution: asks(route) })).rejects.toMatchObject(NOWHERE);
    }
    expect(plan.route.participants).toEqual(['a', 'b']);
    expect(result).toMatchObject({ status: 'failed', error: { message: 'split ran' } });
    expect(tab.partitions.generate.mock.calls[0][0]).toMatchObject({ model: splitModel, messages });
    await tab.close();
  });

  it('lists one row a model, with every route that can serve it now', async () => {
    approvals.push({ modelId: model.id, modelIdentity: model.identity, partition: splitModel.partition, adapterIdentities: [], evidence: 'test-fixture://split' });
    const tab = boot({ stored: [model], serving: true, partitionModels: [splitModel] });
    expect((await tab.inference.listModels()).models).toEqual([{ ...pin, adapterIdentities: [],
      routes: ['local', 'remote', 'split'].map(route => ({ route, availability: 'ready' })) }]);
    await tab.close();
  });

  it('applies exactly the adapters a pin names, or refuses', async () => {
    const tab = boot({ stored: [tuned], models: [tuned] });
    const plan = await tab.inference.prepare({ model: { ...pin, adapterIdentities: [adapter.identity] }, execution: asks('local') });
    const run = await tab.inference.run({ planId: plan.id, requestId: 'tuned', input: { messages } });
    expect((await run.result).status).toBe('completed');
    expect(tab.ran[0].model.adapters).toMatchObject([adapter]);
    await expect(tab.inference.prepare({ model: { ...pin, adapterIdentities: ['sha256:' + 'c'.repeat(64)] }, execution: asks('local') }))
      .rejects.toMatchObject(NOWHERE);
    await tab.close();
  });

  it('reads browser storage only when a question needs it, then keeps up with it', async () => {
    const tab = boot({ serving: true });
    await tab.inference.prepare({ model: pin, execution: asks('remote') });
    expect(tab.scan).not.toHaveBeenCalled();
    await tab.inference.listModels();
    await tab.inference.listModels();
    expect(tab.scan).toHaveBeenCalledTimes(1);
    tab.scan.mockResolvedValue([model]);
    tab.eventTarget.dispatchEvent(new Event('reploid:model-cache-changed'));
    await vi.waitFor(async () => expect((await tab.inference.prepare({ model: pin, execution: asks('auto') })).routeKind).toBe('local'));
    await tab.close();
  });
});

it('opens stored files without ever allowing a download, and closes them', async () => {
  const files = { prepareSource: vi.fn(async () => 'source'), close: vi.fn(async () => {}) };
  const held = createHeldModels({ scan: async () => [model], eventTarget: new EventTarget(), openFiles: () => files });
  expect(await held.source(model, { cacheOnly: false })).toBe('source');
  expect(files.prepareSource).toHaveBeenCalledWith(model, { cacheOnly: true, trustChecked: true });
  await held.close();
  expect(files.close).toHaveBeenCalledTimes(1);
  expect(() => held.source(model, {})).toThrow('closed');
  expect(await held.list()).toBe(null);
});

it('a browser without WebGPU never looks at stored models or offers to answer itself', async () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const stored = { list: vi.fn(async () => [model]), has: () => true, source: vi.fn(), close: vi.fn() };
  const open = options => openBrowserTab({ models: () => [model], storage, held: stored, eventTarget: new EventTarget(),
    service: { getState: () => ({ phase: 'idle' }), subscribe: () => () => {} },
    createPartitions: () => ({ getModels: () => [], stop: async () => {}, close: async () => {} }),
    createModelFiles: () => ({ attach: async () => {}, announce() {}, stop: async () => {}, close: async () => {}, getState: () => ({}) }), ...options });
  const tab = open();
  expect((await tab.inference.listModels()).models).toEqual([]);
  await expect(tab.inference.prepare({ model: pin, execution: asks('local') })).rejects.toMatchObject(NOWHERE);
  expect(stored.list).not.toHaveBeenCalled();
  await tab.close();
  const able = open({ localExecution: true });
  expect((await able.inference.listModels()).models[0].routes).toEqual([{ route: 'local', availability: 'ready' }]);
  await able.close();
});
