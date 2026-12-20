// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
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
