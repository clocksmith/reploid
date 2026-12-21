import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPeerRoomBusFactory, createSdkPeerRoomRelayBus } from '../../shared/pool/peer-rendezvous.js';
import { openPeerRoomWake, peerRoomSocketUrl } from '../../shared/pool/peer-room-wake.js';

/** A WebSocket stand-in the test drives: open(), hint(), drop(). */
function fakeSockets() {
  const sockets = [];
  class FakeSocket {
    constructor(url) { this.url = url; this.handlers = {}; sockets.push(this); }
    addEventListener(type, handler) { (this.handlers[type] ||= []).push(handler); }
    emit(type, event = {}) { for (const handler of this.handlers[type] || []) handler(event); }
    open() { this.emit('open'); }
    hint(fields = {}) { this.emit('message', { data: JSON.stringify({ type: 'relay-wake', ...fields }) }); }
    drop() { this.emit('close', { code: 1006 }); }
    close() { this.closed = true; }
  }
  return { sockets, FakeSocket };
}

const advert = (n) => ({ relaySequence: n, createdAt: n, relayId: `relay-${n}`,
  message: { peerRoomVersion: 'reploid_peer_room/v1', roomId: 'room', type: 'provider-advert', body: { n } } });

afterEach(() => vi.useRealTimers());

describe('room push hints (peer-room-wake.js)', () => {
  it('names the room socket under the relay base URL', () => {
    expect(peerRoomSocketUrl('https://api.example/pool', 'a b')).toBe('wss://api.example/pool/peer/rooms/a%20b/socket');
    expect(peerRoomSocketUrl('http://127.0.0.1:8796/pool/', 'r')).toBe('ws://127.0.0.1:8796/pool/peer/rooms/r/socket');
    expect(peerRoomSocketUrl('/pool', 'r', 'https://replo.id')).toBe('wss://replo.id/pool/peer/rooms/r/socket');
    expect(peerRoomSocketUrl('/pool', 'r', undefined)).toBeNull();
  });

  it('stops trying after repeated failed handshakes, so a relay without sockets is only polled', async () => {
    vi.useFakeTimers();
    const { sockets, FakeSocket } = fakeSockets();
    const states = [];
    const wake = openPeerRoomWake({ url: 'ws://relay/socket', onWake() {}, onState: state => states.push(state), WebSocketImpl: FakeSocket,
      maxFailures: 3, retryMs: 100 });
    sockets.at(-1).drop();
    await vi.advanceTimersByTimeAsync(100);
    sockets.at(-1).drop();
    await vi.advanceTimersByTimeAsync(200);
    sockets.at(-1).drop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(sockets).toHaveLength(3);
    expect(states).toEqual([]);
    wake.close();
  });

  it('reads on each hint, polls rarely while hints arrive, and polls as before once they stop', async () => {
    vi.useFakeTimers();
    const { sockets, FakeSocket } = fakeSockets();
    let stored = [];
    const list = vi.fn(async (roomId, { afterSequence }) => ({ messages: stored.filter(record => record.relaySequence > (afterSequence ?? 0)) }));
    const bus = createSdkPeerRoomRelayBus({ sdk: { listPeerRoomMessages: list, publishPeerRoomMessage: async () => ({}) }, roomId: 'room',
      localPeerId: 'me', pollIntervalMs: 1000, pushedPollIntervalMs: 5000,
      wake: ({ onWake, onState }) => openPeerRoomWake({ url: 'ws://relay/socket', onWake, onState, WebSocketImpl: FakeSocket }) });
    const received = [];
    bus.addEventListener('message', event => received.push(event.data.body.n));
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets[0];
    socket.open();
    await vi.advanceTimersByTimeAsync(0);
    const afterOpen = list.mock.calls.length;
    expect(bus.getStatus().pushed).toBe(true);

    // Four idle seconds with the socket open: no poll.
    await vi.advanceTimersByTimeAsync(4000);
    expect(list.mock.calls.length).toBe(afterOpen);
    // A message and its hint: read at once.
    stored = [advert(1)];
    socket.hint();
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toEqual([1]);
    // Hints for its own message, or for one already read, cost no read.
    const beforeSkips = list.mock.calls.length;
    socket.hint({ from: 'me', sequence: 9 });
    socket.hint({ from: 'peer-b', sequence: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(list.mock.calls.length).toBe(beforeSkips);
    // A hint lost: the slow poll still finds the message.
    stored.push(advert(2));
    await vi.advanceTimersByTimeAsync(5000);
    expect(received).toEqual([1, 2]);

    // The socket drops: back to one-second polls, and a reconnect is tried.
    socket.drop();
    await vi.advanceTimersByTimeAsync(0);
    expect(bus.getStatus().pushed).toBe(false);
    stored.push(advert(3));
    await vi.advanceTimersByTimeAsync(1000);
    expect(received).toEqual([1, 2, 3]);
    expect(sockets.length).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets.length).toBe(2);
    bus.close();
    expect(sockets[1].closed).toBe(true);
  });

  it('uses hints only where the SDK names a socket and push is not turned off', () => {
    const { sockets, FakeSocket } = fakeSockets();
    const saved = globalThis.WebSocket;
    globalThis.WebSocket = FakeSocket;
    try {
      const sdk = { listPeerRoomMessages: async () => ({ messages: [] }), publishPeerRoomMessage: async () => ({}),
        peerRoomSocketUrl: roomId => `ws://relay/${roomId}/socket` };
      for (const [options, expected] of [[{ sdk }, 1], [{ sdk, push: false }, 0], [{ sdk: { ...sdk, peerRoomSocketUrl: undefined } }, 0]]) {
        sockets.length = 0;
        const bus = createPeerRoomBusFactory({ relay: 'sdk', ...options })({ roomId: 'r', localPeerId: 'me' });
        bus.addEventListener('message', () => {});
        expect(sockets.length, JSON.stringify(Object.keys(options))).toBe(expected);
        bus.close();
      }
    } finally {
      globalThis.WebSocket = saved;
    }
  });

  it('polls at the normal interval after it sends, so a lost answer hint costs at most that', async () => {
    vi.useFakeTimers();
    const { sockets, FakeSocket } = fakeSockets();
    let stored = [];
    const list = vi.fn(async (roomId, { afterSequence }) => ({ messages: stored.filter(record => record.relaySequence > (afterSequence ?? 0)) }));
    const bus = createSdkPeerRoomRelayBus({ sdk: { listPeerRoomMessages: list, publishPeerRoomMessage: async () => ({}) }, roomId: 'room',
      localPeerId: 'me', pollIntervalMs: 1000, pushedPollIntervalMs: 5000, answerWindowMs: 10000, now: () => Date.now(),
      wake: ({ onWake, onState }) => openPeerRoomWake({ url: 'ws://relay/socket', onWake, onState, WebSocketImpl: FakeSocket }) });
    const received = [];
    bus.addEventListener('message', event => received.push(event.data.body.n));
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(2000);
    await bus.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', type: 'provider-advert-request', body: {} });
    // The answer is stored, and its hint lost.
    stored = [advert(1)];
    await vi.advanceTimersByTimeAsync(1000);
    expect(received).toEqual([1]);
    // Past the answer window, back to the slow poll: two reads in ten seconds, not ten.
    await vi.advanceTimersByTimeAsync(11000);
    const settled = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(list.mock.calls.length - settled).toBe(2);
    bus.close();
  });

  it('polls at the normal interval when the socket drops during a read', async () => {
    vi.useFakeTimers();
    const { sockets, FakeSocket } = fakeSockets();
    let release = null;
    const list = vi.fn(() => new Promise(resolve => { release = () => resolve({ messages: [] }); }));
    const bus = createSdkPeerRoomRelayBus({ sdk: { listPeerRoomMessages: list, publishPeerRoomMessage: async () => ({}) }, roomId: 'room',
      localPeerId: 'me', pollIntervalMs: 1000, pushedPollIntervalMs: 5000, pollTimeoutMs: 60000,
      wake: ({ onWake, onState }) => openPeerRoomWake({ url: 'ws://relay/socket', onWake, onState, WebSocketImpl: FakeSocket }) });
    bus.addEventListener('message', () => {});
    release();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);
    // A read is in flight while pushed; the socket drops before it ends.
    const inFlight = list.mock.calls.length;
    sockets[0].drop();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(list.mock.calls.length).toBe(inFlight + 1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(list.mock.calls.length).toBe(inFlight + 2);
    bus.close();
  });

  it('sends no state or hint after it is closed', () => {
    const { sockets, FakeSocket } = fakeSockets();
    const events = [];
    const wake = openPeerRoomWake({ url: 'ws://relay/socket', onWake: () => events.push('wake'), onState: state => events.push(state), WebSocketImpl: FakeSocket });
    sockets[0].open();
    wake.close();
    sockets[0].hint();
    sockets[0].drop();
    sockets[0].open();
    expect(events).toEqual(['open']);
  });

  it('keeps the slow poll for an idle provider that advertises every ten seconds', async () => {
    vi.useFakeTimers();
    const { sockets, FakeSocket } = fakeSockets();
    const list = vi.fn(async () => ({ messages: [] }));
    const bus = createSdkPeerRoomRelayBus({ sdk: { listPeerRoomMessages: list, publishPeerRoomMessage: async () => ({}) }, roomId: 'room',
      localPeerId: 'provider', pollIntervalMs: 1000, pushedPollIntervalMs: 5000, now: () => Date.now(),
      wake: ({ onWake, onState }) => openPeerRoomWake({ url: 'ws://relay/socket', onWake, onState, WebSocketImpl: FakeSocket }) });
    bus.addEventListener('message', () => {});
    sockets[0].open();
    await vi.advanceTimersByTimeAsync(0);
    const start = list.mock.calls.length;
    for (let i = 0; i < 6; i += 1) {
      await bus.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', type: 'provider-advert', body: {} });
      await vi.advanceTimersByTimeAsync(10000);
    }
    // One minute: 12 reads at the slow poll, not 60.
    expect(list.mock.calls.length - start).toBe(12);
    bus.close();
  });

  it('retries after a handshake reported only as an error, and counts the end of a socket once', async () => {
    vi.useFakeTimers();
    const { sockets, FakeSocket } = fakeSockets();
    const states = [];
    const wake = openPeerRoomWake({ url: 'ws://relay/socket', onWake() {}, onState: state => states.push(state), WebSocketImpl: FakeSocket,
      maxFailures: 3, retryMs: 100 });
    // Refused (Node: error, no close); then an error and a close for the same socket count once.
    sockets[0].emit('error');
    await vi.advanceTimersByTimeAsync(100);
    expect(sockets).toHaveLength(2);
    sockets[1].emit('error');
    sockets[1].drop();
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets).toHaveLength(3);
    // A late close of an earlier socket does not end the current one.
    sockets[0].drop();
    sockets[2].open();
    expect(states).toEqual(['open']);
    wake.close();
  });
});
