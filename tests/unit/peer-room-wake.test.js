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
      localPeerId: 'me', pollIntervalMs: 1000, pushedPollIntervalMs: 15000,
      wake: ({ onWake, onState }) => openPeerRoomWake({ url: 'ws://relay/socket', onWake, onState, WebSocketImpl: FakeSocket }) });
    const received = [];
    bus.addEventListener('message', event => received.push(event.data.body.n));
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets[0];
    socket.open();
    await vi.advanceTimersByTimeAsync(0);
    const afterOpen = list.mock.calls.length;
    expect(bus.getStatus().pushed).toBe(true);

    // Ten idle seconds with the socket open: no poll.
    await vi.advanceTimersByTimeAsync(10000);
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
    await vi.advanceTimersByTimeAsync(15000);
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
});
