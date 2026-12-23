import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import webAccess from '../../packages/reploid/src/mesh/web-access-policy.json' with { type: 'json' };
import { localCapabilitySelectors, createWorkCapabilityDiscovery } from '../../shared/host/work-capability-discovery.js';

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

it('advertises a search service only under its own identifier', () => {
  expect(localCapabilitySelectors([model], { searchService: 'bing' })).toEqual([{ kind: 'web-search', modelIdentity: webAccess.directoryIdentities.bing }]);
  expect(localCapabilitySelectors([model], { searchService: 'unlisted' })).toEqual([]);
  // Each identifier is the digest of the service and version an offer names, so a new version gets a new one.
  expect(webAccess.directoryIdentities).toEqual(Object.fromEntries(Object.entries(webAccess.services).map(([service, version]) =>
    [service, 'sha256:' + createHash('sha256').update(JSON.stringify({ service, version })).digest('hex')])));
});

describe('background lookups', () => {
  const row = name => ({ id: name, identity: 'sha256:' + createHash('sha256').update(name).digest('hex') });
  const catalog = ['small', 'medium', 'star-f16', 'large', 'wanted'].map(row);
  const nameOf = request => request.kind === 'web-search' ? 'search:' + Object.entries(webAccess.directoryIdentities).find(([, id]) => id === request.modelIdentity)[0]
    : catalog.find(item => item.identity === request.modelIdentity).id;
  function background(options = {}) {
    vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0);
    const looked = [], directory = { connectCapability: vi.fn(async () => true),
      lookupCapabilities: vi.fn(async request => { looked.push(nameOf(request)); return { candidates: options.found?.(request) ?? [], nextCursor: null }; }) };
    const host = createWorkCapabilityDiscovery({ catalog, directory, hasPeers: () => true, blocked: () => false, available: () => false, featured: ['star'], ...options });
    owners.push(host);
    return { host, looked, directory, ticks: async count => { for (let i = 0; i < count; i++) await vi.advanceTimersByTimeAsync(i || looked.length ? 5000 : 1000); } };
  }
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('gives every other lookup to requested and featured models and still reaches the whole catalog', async () => {
    const f = background();
    expect(await f.host.discover(catalog[4].identity)).toBe(false);
    f.looked.length = 0;
    await f.ticks(11);
    const wanted = f.looked.filter((_, index) => index % 2 === 0);
    expect(new Set(wanted)).toEqual(new Set(['wanted', 'star-f16']));
    expect(new Set(f.looked.filter((_, index) => index % 2))).toEqual(new Set(catalog.map(item => item.id)));
  });

  it('skips models that already have a provider', async () => {
    const f = background({ available: item => item.id !== 'large' });
    await f.ticks(4);
    expect(new Set(f.looked)).toEqual(new Set(['large']));
  });

  it('connects a search contributor only while none is connected', async () => {
    let connected = false;
    const f = background({ needsSearch: () => !connected, available: () => true,
      found: request => request.kind === 'web-search' && request.modelIdentity === webAccess.directoryIdentities.bing
        ? [{ ...request, peerId: 'searcher', participantId: 'searcher' }] : [] });
    await f.ticks(2);
    expect(f.looked).toEqual(['search:google-browser', 'search:bing']);
    expect(f.directory.connectCapability).toHaveBeenCalledOnce();
    connected = true; f.looked.length = 0;
    await vi.advanceTimersByTimeAsync(30000);
    expect(f.looked).toEqual([]);
  });
});
