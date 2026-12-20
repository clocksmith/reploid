// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { openNetworkInference } from '../../packages/reploid/src/inference/network.js';
import { openRequestInference } from '../../self/zero/request-inference.js';

const identity = 'sha256:' + 'a'.repeat(64);
const listing = async peers => {
  const host = openRequestInference({ location: new URL('https://replo.id/zero'), storage: null,
    createMesh: () => ({ connect: async () => {}, close: async () => {}, getSwarmSnapshot: () => ({ peers }), hasAvailableProvider: () => true }) });
  try { return (await host.inference.listModels()).models.map(model => model.id); } finally { await host.close(); }
};

describe('the models a request-only tab lists', () => {
  it.each([['an untrimmed name', ' served'], ['a name over 256 characters', 'x'.repeat(257)], ['a name that is not text', 7]])(
    'leaves out a computer that advertises %s and keeps the others', async (_label, model) => {
      expect(await listing([{ peerId: 'bad', model, modelIdentity: identity }, { peerId: 'good', model: 'served', modelIdentity: identity }])).toEqual(['served']);
    });
});

describe('what a request-only tab refuses before it connects', () => {
  it.each(['split', 'split-local-edges'])('a %s route', async route => {
    const createMesh = vi.fn(), host = openRequestInference({ location: new URL('https://replo.id/zero'), storage: null, createMesh });
    await expect(host.inference.prepare({ model: { id: 'served', identity }, execution: { protection: 'plaintext', route,
      participants: { kind: 'open' }, allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] } })).rejects.toMatchObject({ code: 'EXECUTION_ROUTE_UNAVAILABLE' });
    expect(createMesh).not.toHaveBeenCalled();
  });
});

describe('a request for a named computer', () => {
  const named = { protection: 'plaintext', route: 'remote', participants: { kind: 'named', ids: ['peer:' + '1'.repeat(24)] }, allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] };
  const [wanted] = named.participants.ids;
  /** `answers` maps a connection to the key it proves; a connection not in it never answers. */
  const boot = answers => {
    const proven = new Map(), waiting = [], dropped = [];
    const host = openRequestInference({ location: new URL('https://replo.id/zero'), storage: null, createMesh: () => ({ connect: async () => {}, close: async () => {},
      getSwarmSnapshot: () => ({ peers: ['silent', 'other', 'wanted'].map(peerId => ({ peerId, model: 'served', modelIdentity: identity })) }),
      getVerifiedPeerIdentity: peerId => proven.get(peerId) ?? null,
      hasAvailableProvider: (_id, { recipientIds }) => !recipientIds || [...proven.values()].some(id => recipientIds.includes(id)),
      verifyPeerIdentity: (peerId, signal) => answers[peerId] ? (proven.set(peerId, answers[peerId]), Promise.resolve(answers[peerId]))
        : new Promise((_resolve, reject) => { waiting.push(peerId); signal.addEventListener('abort', () => { dropped.push(peerId); reject(signal.reason); }); }) }) });
    return { waiting, dropped, plan: () => host.inference.prepare({ model: { id: 'served', identity }, execution: named }) };
  };

  it('is planned as soon as that computer proves itself, whoever else stays silent', async () => {
    const tab = boot({ other: 'peer:' + '2'.repeat(24), wanted });
    expect((await tab.plan()).route.participants).toEqual([wanted]);
    expect(tab.dropped).toEqual(['silent']);
  });

  it('is refused after a few seconds when nobody proves to be that computer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const tab = boot({ other: 'peer:' + '2'.repeat(24) });
      const refused = expect(tab.plan()).rejects.toMatchObject({ code: 'EXECUTION_ROUTE_UNAVAILABLE' });
      while (tab.waiting.length < 2) await new Promise(resolve => { setImmediate(resolve); });
      await vi.advanceTimersByTimeAsync(5000);
      await refused;
    } finally { vi.useRealTimers(); }
  });
});

describe('what a page that only asks sends the network', () => {
  it('cannot be configured to answer for others', async () => {
    const createMesh = vi.fn(() => ({ connect: async () => {}, close: async () => {} }));
    const host = openNetworkInference({ room: () => ({ signalingUrl: 'wss://example.invalid/', roomId: 'room' }), mesh: { executeJobs: true }, createMesh });
    await host.connect();
    expect(createMesh.mock.calls[0][0].config.value.mesh).toMatchObject({ enabled: true, executeJobs: false, roomId: 'room' });
    await host.close();
    expect(() => openNetworkInference()).toThrow('The network to join is required');
  });
});

describe('closing a request-only tab', () => {
  const closed = 'The network connection is closed';
  const open = createMesh => openRequestInference({ location: new URL('https://replo.id/zero'), storage: null, createMesh });

  it('stops a connection that is still opening, and refuses every later call', async () => {
    let end; const connect = vi.fn(() => new Promise((_resolve, reject) => { end = reject; }));
    const close = vi.fn(async () => end?.(new Error('disconnected'))), createMesh = vi.fn(() => ({ connect, close }));
    const host = open(createMesh), opening = expect(host.connect()).rejects.toThrow('disconnected');
    await vi.waitFor(() => expect(connect).toHaveBeenCalled());
    await host.close(); await opening;
    await expect(host.connect()).rejects.toThrow(closed);
    await expect(host.inference.listModels()).rejects.toThrow(closed);
    expect(createMesh).toHaveBeenCalledOnce();
  });

  it('does not hand out a network whose connection finished as it closed', async () => {
    let finish; const close = vi.fn(async () => finish?.());
    const host = open(() => ({ connect: () => new Promise(resolve => { finish = resolve; }), close }));
    const opening = expect(host.connect()).rejects.toThrow(closed);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await host.close(); await opening;
    await expect(host.connect()).rejects.toThrow(closed);
  });

  it('never joins when it was closed first', async () => {
    const createMesh = vi.fn(), host = open(createMesh);
    await host.close();
    await expect(host.connect()).rejects.toThrow(closed);
    await expect(host.inference.listModels()).rejects.toThrow(closed);
    expect(createMesh).not.toHaveBeenCalled();
  });
});
