import { expect, it, vi } from 'vitest';
import { createPartitionNetwork } from '../../packages/reploid/src/mesh/partitions/partition-network.js';
import { createPartitionDataChannel } from '../../packages/reploid/src/transport/partition-data-channel.js';
import { channels } from '../helpers/memory-peer-network.js';

// The accepting peer may send right after its READY, while the dialing side is still verifying who it is.
const READY = 'reploid.partition-channel-ready/v1';
const dialer = 'peer:' + 'a'.repeat(24), accepter = 'peer:' + 'b'.repeat(24);
const limits = { maxFrameBytes: 1024, maxControlBytes: 8192, maxPayloadBytes: 8192, maxPendingBytes: 65536, maxPendingRequests: 32,
  maxRequestsPerChannel: 64, maxBufferedBytes: 65536, maxTransferBytes: 1048576, timeoutMs: 1000 };
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

/** One dialing network whose peer verification waits for `verify.resolve(id)` or `verify.reject(error)`. */
function dial({ channel = channels(), createEndpoint } = {}) {
  const [near, far] = channel, verify = Promise.withResolvers(), served = [];
  const state = { binding: { local: 'local', remote: 'remote' } };
  const endpoint = vi.fn(createEndpoint ?? (({ channel: owned, remoteParticipantId }) => createPartitionDataChannel({ channel: owned,
    localParticipantId: dialer, remoteParticipantId, limits, authorize: async () => true,
    serve: async (metadata, bytes) => { served.push([metadata.n, bytes.length]); return { n: metadata.n }; } })));
  const network = createPartitionNetwork({ maxPeers: 1, timeoutMs: 1000, createEndpoint: endpoint,
    transport: { onDataChannel: () => () => {}, openDataChannel: () => near, getPeerBinding: () => state.binding },
    verifyPeer: () => verify.promise });
  const connecting = network.connect('transport-b');
  connecting.catch(() => { /* Each test asserts the outcome later; this only marks the rejection as handled. */ });
  return { near, far, verify, served, state, endpoint, network, connecting };
}
const accept = far => createPartitionDataChannel({ channel: far, localParticipantId: accepter, remoteParticipantId: dialer, limits,
  authorize: async () => true, serve: async () => ({}) });

it('answers requests that arrive before the peer is verified exactly as it does on an open channel', async () => {
  const run = async early => {
    const f = dial(), arrived = [];
    f.near.addEventListener('message', ({ data }) => { if (data !== READY) arrived.push(data); });
    f.far.send(READY);
    if (!early) { f.verify.resolve(accepter); await f.connecting; }
    const remote = accept(f.far);
    // The second request carries bytes in several frames, so text and binary messages are both held.
    const replies = Promise.all([0, 3000, 0].map((size, n) => remote.request({ n }, new Uint8Array(size).fill(7))));
    await settled();
    if (early) {
      expect(f.endpoint).not.toHaveBeenCalled(); expect(f.served).toEqual([]);
      expect(arrived.length).toBeGreaterThan(4);
      f.verify.resolve(accepter); await f.connecting;
    }
    expect(await replies).toEqual([{ n: 0 }, { n: 1 }, { n: 2 }]);
    expect(await remote.request({ n: 3 }, new Uint8Array())).toEqual({ n: 3 });
    await f.network.close();
    return f.served;
  };
  const open = await run(false);
  expect(open).toHaveLength(4); expect(open).toContainEqual([1, 3000]);
  expect(await run(true)).toEqual(open);
});

it('keeps arrival order when the channel delivers events a tick later, as node-webrtc does', async () => {
  const pair = channels(), [near] = pair, now = near.dispatchEvent.bind(near), order = [];
  near.dispatchEvent = event => { process.nextTick(() => now(event)); return true; };
  // `authorize` sees each request as it arrives.
  const f = dial({ channel: pair, createEndpoint: options => {
    return createPartitionDataChannel({ channel: options.channel, localParticipantId: dialer, remoteParticipantId: accepter, limits,
      authorize: async ({ metadata }) => { order.push(metadata.n); return false; }, serve: async () => ({}) });
  } });
  const message = n => new MessageEvent('message', { data: JSON.stringify({ schema: 'reploid.partition-channel/v2', type: 'request', id: n,
    metadata: { n }, size: 0, responseBytes: 0 }) });
  near.dispatchEvent(new MessageEvent('message', { data: READY }));
  near.dispatchEvent(message(1)); near.dispatchEvent(message(2));
  await settled();
  // Message 3 is already queued for the next tick when verification completes, but has not been delivered.
  await Promise.resolve().then(() => { near.dispatchEvent(message(3)); f.verify.resolve(accepter); });
  await f.connecting; await settled();
  expect(order).toEqual([1, 2, 3]);
  await f.network.close();
});

it.each([
  ['message count', far => { for (let i = 0; i < 17; i++) far.send('x'); }],
  ['byte total', far => { for (let i = 0; i < 3; i++) far.send(new ArrayBuffer(100000)); }],
  ['text size in bytes, not characters', far => far.send('\u00e9'.repeat(140000))],
  ['message type', far => far.send({ not: 'text or bytes' })]
])('closes the channel and refuses the peer when early messages exceed the %s', async (_name, flood) => {
  const f = dial();
  f.far.send(READY); flood(f.far);
  await settled();
  expect(f.near.readyState).toBe('closed');
  f.verify.resolve(accepter);
  await expect(f.connecting).rejects.toThrow('sent too much before the channel was ready');
  expect(f.endpoint).not.toHaveBeenCalled();
  await f.network.close();
});

it('holds exactly the allowed number of early messages', async () => {
  const f = dial();
  f.far.send(READY);
  const remote = accept(f.far), requests = Array.from({ length: 16 }, (_, n) => remote.request({ n }, new Uint8Array()));
  await settled();
  expect(f.near.readyState).toBe('open');
  f.verify.resolve(accepter); await f.connecting;
  expect((await Promise.all(requests)).map(reply => reply.n)).toEqual(Array.from({ length: 16 }, (_, n) => n));
  await f.network.close();
});

it.each([
  ['verification fails', f => f.verify.reject(new Error('unverified')), 'unverified'],
  ['verification names no participant', f => f.verify.resolve(null), 'identity or certificate changed'],
  ['the certificate changed meanwhile', f => { f.state.binding = { local: 'local', remote: 'other' }; f.verify.resolve(accepter); }, 'certificate changed'],
  ['the network closes first', f => { f.network.close(); f.verify.resolve(accepter); }, 'Partition network closed'],
  ['the peer leaves first', f => { f.far.close(); f.verify.resolve(accepter); }, 'Partition channel closed during authentication']
])('delivers no early message when %s', async (_name, end, reason) => {
  const removed = vi.fn(), f = dial(), remove = f.near.removeEventListener.bind(f.near);
  f.near.removeEventListener = (type, ...rest) => { if (type === 'message') removed(); remove(type, ...rest); };
  f.far.send(READY);
  const request = accept(f.far).request({ n: 1 }, new Uint8Array());
  request.catch(() => { /* Asserted at the end of the test. */ });
  await settled();
  removed.mockClear();
  end(f);
  await expect(f.connecting).rejects.toThrow(reason);
  await settled();
  expect(f.endpoint).not.toHaveBeenCalled(); expect(f.served).toEqual([]);
  expect(removed).toHaveBeenCalled(); expect(f.near.readyState).toBe('closed');
  await expect(request).rejects.toThrow();
  await f.network.close();
});

it('refuses the connection rather than dropping messages when the endpoint cannot take them', async () => {
  const close = vi.fn(async () => {}), f = dial({ createEndpoint: () => ({ close }) });
  f.far.send(READY); f.far.send('early');
  await settled();
  f.verify.resolve(accepter);
  await expect(f.connecting).rejects.toThrow('cannot take the messages received before it');
  expect(close).toHaveBeenCalledOnce(); expect(f.near.readyState).toBe('closed');
  await f.network.close();
});
