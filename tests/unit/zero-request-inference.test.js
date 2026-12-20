// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { openNetworkInference } from '../../packages/reploid/src/inference/network.js';
import { openRequestInference, openZeroHost } from '../../self/zero/request-inference.js';
import { chosenServer } from '../../shared/capabilities/communication/chosen-server.js';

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

describe('the Node server a page URL chooses', () => {
  it('is the loopback origin ?server= names, and nothing without it', () => {
    expect(chosenServer(new URL('https://replo.id/zero'))).toBeNull();
    expect(chosenServer(new URL('https://replo.id/x?server=http%3A%2F%2F127.0.0.1%3A8000'))).toBe('http://127.0.0.1:8000');
    expect(chosenServer(new URL('https://replo.id/x?server=http://localhost:8000/'))).toBe('http://localhost:8000');
    expect(chosenServer(new URL('https://replo.id/x?server=http://[::1]:8000'))).toBe('http://[::1]:8000');
    expect(chosenServer(new URL('https://box.example:8443/zero?server=https://box.example:8443'))).toBe('https://box.example:8443');
    // A link cannot send the person's goals to another machine: that needs a choice they can see.
    for (const named of ['https://box.example', 'http://10.0.0.2:8000', 'ftp://127.0.0.1', 'http://127.0.0.1:8000/v1', 'http://127.0.0.1?x=1', 'not a url']) {
      expect(() => chosenServer(new URL(`https://replo.id/zero?server=${encodeURIComponent(named)}`)), named).toThrow(/Node server on this computer/);
    }
  });

  it('is asked over HTTP, and the page opens no network connection of its own', async () => {
    const asked = [], createTransport = vi.fn();
    const host = openZeroHost({ location: new URL('https://replo.id/zero?server=http://127.0.0.1:8000'), createTransport,
      fetch: async (url, init) => { asked.push([String(url), init.method]); return new Response(JSON.stringify({ models: [] }), { headers: { 'content-type': 'application/json' } }); } });
    expect(host.server).toBe('http://127.0.0.1:8000');
    expect(host.connect).toBeUndefined();
    await host.inference.listModels();
    expect(asked).toEqual([['http://127.0.0.1:8000/v1/reploid/inference/models', 'POST']]);
    expect(createTransport).not.toHaveBeenCalled();
  });
});
