import { describe, expect, it, vi } from 'vitest';
import { createSwarmInferencePeer } from '../../server/swarm-inference-peer.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

describe('server relay inference peer', () => {
  it('runs one request per room member and a bounded number overall', async () => {
    const gates = [];
    const inferenceService = { getConfig: () => ({}), isPeerAvailable: () => true,
      generate: vi.fn(() => { const gate = deferred(); gates.push(gate); return gate.promise; }) };
    const peer = createSwarmInferencePeer({ inferenceService, maxActive: 2 });
    const sent = [];
    const send = (sourcePeerId, n) => peer.onMessage({ sourcePeerId, sendEnvelope: (to, envelope) => sent.push({ to, envelope }),
      envelope: { type: 'reploid:generation-request', payload: { requestId: `r${n}`, messages: [] } } });

    const first = send('alice', 1);
    await send('alice', 2);
    expect(sent.at(-1).envelope.payload.error).toMatch(/previous answer/);
    const second = send('bob', 3);
    await send('carol', 4);
    expect(sent.at(-1).envelope.payload.error).toMatch(/other requests/);
    expect(inferenceService.generate).toHaveBeenCalledTimes(2);

    gates.forEach(gate => gate.resolve({ content: 'ok' }));
    await Promise.all([first, second]);
    const again = send('alice', 5);
    gates[2].resolve({ content: 'ok' });
    await again;
    expect(inferenceService.generate).toHaveBeenCalledTimes(3);
    expect(sent.filter(({ envelope }) => envelope.type === 'reploid:generation-result')).toHaveLength(3);
  });

  it('does not send provider error text to the room', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const peer = createSwarmInferencePeer({ inferenceService: { getConfig: () => ({}), isPeerAvailable: () => true,
      generate: async () => { throw new Error('401 invalid key sk-live-123'); } } });
    const sent = [];
    await peer.onMessage({ sourcePeerId: 'alice', sendEnvelope: (to, envelope) => sent.push(envelope),
      envelope: { type: 'reploid:generation-request', payload: { requestId: 'r', messages: [] } } });
    expect(sent[0].payload.error).toBe('Server generation failed');
    vi.restoreAllMocks();
  });
});
