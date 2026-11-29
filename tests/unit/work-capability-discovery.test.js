import { afterEach, expect, it, vi } from 'vitest';
import { localCapabilitySelectors, createWorkCapabilityDiscovery } from '../../apps/poolday/host/work-capability-discovery.js';

const model = { id: 'pinned', identity: 'sha256:' + 'b'.repeat(64) };
const selector = { kind: 'whole-model', modelIdentity: model.identity };
const candidate = (peerId, participantId = peerId) => ({ ...selector, peerId, participantId });
const owners = [];
afterEach(() => { owners.splice(0).forEach(owner => owner.close()); });
function requester(directory, available = () => false) {
  const host = createWorkCapabilityDiscovery({ catalog: [model], directory, available, hasPeers: () => true,
    blocked: id => id === 'blocked' });
  owners.push(host);
  return host;
}

it('advertises only ready local roles on the connection that actually owns them', () => {
  const stage = { phase: 'ready', offering: true, modelId: model.id, descriptor: { modelIdentity: model.identity, planId: 'plan' } };
  const files = { sharing: true, model };
  expect(localCapabilitySelectors([model], { supplierModel: model, ready: true, stage, files })).toEqual([selector]);
  expect(localCapabilitySelectors([model], { supplierModel: model, ready: false, stage, files })).toEqual([]);
  expect(localCapabilitySelectors([model], { stage, files })).toEqual([
    { kind: 'model-stage', modelIdentity: model.identity, planId: 'plan' }, { kind: 'model-files', modelIdentity: model.identity }]);
  expect(localCapabilitySelectors([model], { stage: { ...stage, phase: 'loading' }, files: { ...files, stopping: true } })).toEqual([]);
  expect(localCapabilitySelectors([], { stage, files })).toEqual([]);
});

it('uses bounded pages, keeps the cursor for the next lookup and probes a permitted, ready provider', async () => {
  let live = false;
  const pages = [
    [candidate('blocked'), candidate('stale', 'allowed')],
    [candidate('other', 'not-allowed')],
    [candidate('real', 'allowed')]
  ];
  const directory = { lookupCapabilities: vi.fn(async (_request, { cursor }) => {
    const index = cursor?.bucket || 0;
    return { candidates: pages[index], nextCursor: index + 1 < pages.length ? { bucket: index + 1, after: '' } : null };
  }), connectCapability: vi.fn(async item => (live = item.peerId === 'real')) };
  const host = requester(directory, () => live);
  const options = { recipientIds: ['allowed'] };
  expect(await host.discover('unlisted', options)).toBe(false);
  expect(directory.lookupCapabilities).not.toHaveBeenCalled();
  expect(await host.discover(model.identity, options)).toBe(false);
  expect(directory.lookupCapabilities).toHaveBeenCalledTimes(2);
  expect(await host.discover(model.identity, options)).toBe(true);
  expect(directory.lookupCapabilities.mock.calls.map(([request, opts]) => [request, opts.cursor?.bucket ?? null]))
    .toEqual([[selector, null], [selector, 1], [selector, 2]]);
  expect(directory.connectCapability.mock.calls.map(([row]) => row.peerId)).toEqual(['stale', 'real']);
});

it('coalesces matching requests, lets one caller cancel, and aborts directory work when the room closes', async () => {
  let signal;
  const directory = { lookupCapabilities: vi.fn((_request, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }) };
  const host = requester(directory), caller = new AbortController();
  const cancelled = host.discover(model.identity, { signal: caller.signal });
  const shared = host.discover(model.identity);
  caller.abort();
  await expect(cancelled).rejects.toThrow();
  expect(directory.lookupCapabilities).toHaveBeenCalledTimes(1);
  expect(signal.aborted).toBe(false);
  host.close();
  expect(await shared).toBe(false);
  expect(signal.aborted).toBe(true);
});

it('can retry as soon as the last caller cancels, even while the previous lookup settles', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const directory = { lookupCapabilities: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
    connectCapability: async () => true };
  const host = requester(directory, (_model, peerId) => peerId === 'serving');
  const caller = new AbortController();
  const cancelled = host.discover(model.identity, { signal: caller.signal });
  caller.abort();
  await expect(cancelled).rejects.toThrow();
  const retry = host.discover(model.identity);
  expect(directory.lookupCapabilities).toHaveBeenCalledTimes(2);
  first.resolve({ candidates: [], nextCursor: null });
  second.resolve({ candidates: [candidate('serving')], nextCursor: null });
  expect(await retry).toBe(true);
});

it('keeps the requested adapter local and tries the next computer when the first serves only the base model', async () => {
  const directory = { lookupCapabilities: vi.fn(async () => ({
    candidates: [candidate('base'), candidate('adapted')], nextCursor: null
  })), connectCapability: vi.fn(async () => true) };
  const adapterIdentities = ['sha256:' + 'c'.repeat(64)];
  const host = requester(directory, (_model, peerId, options) =>
    peerId === 'adapted' && options?.adapterIdentities?.[0] === adapterIdentities[0]);
  expect(await host.discover(model.identity, { adapterIdentities })).toBe(true);
  expect(directory.lookupCapabilities.mock.calls[0][0]).toEqual(selector);
  expect(directory.connectCapability.mock.calls.map(([row]) => row.peerId)).toEqual(['base', 'adapted']);
});
