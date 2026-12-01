import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

const LIMIT = 1024, quiet = { debug() {}, info() {}, warn() {}, error() {} };
const open = new Set();
afterEach(() => { for (const swarm of open) swarm.disconnect(); open.clear(); });

/** A real transport with one direct peer, `remote`, and a signaling socket that can deliver relayed frames. */
async function openSwarm() {
  const sockets = [], connections = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { sockets.push(this); }
    send = vi.fn();
    close() { this.readyState = 3; this.onclose?.(); }
    receive(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  class Connection extends EventTarget {
    channel = Object.assign(new EventTarget(), { label: 'reploid', readyState: 'open', send: vi.fn(), close: vi.fn() });
    signalingState = 'stable'; iceConnectionState = 'connected'; connectionState = 'connected';
    constructor() { super(); connections.push(this); }
    close = vi.fn();
    createDataChannel() { return this.channel; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async addIceCandidate() {}
  }
  const config = resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'test' },
    webrtc: { signalingUrl: 'wss://fixture.invalid', heartbeatIntervalMs: 60000, connectTimeoutMs: 5000, maxMessageBytes: LIMIT } } });
  const swarm = createWebRTCSwarm({ config, peerId: 'local', getSessionId: () => 'session',
    getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }), WebSocket: Socket, RTCPeerConnection: Connection,
    Utils: { generateId: () => 'local', logger: quiet }, EventBus: { emit() {} } });
  open.add(swarm);
  const pending = swarm.init(); sockets[0].onopen();
  await sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['remote'] });
  await sockets[0].receive({ type: 'answer', peerId: 'remote', answer: { type: 'answer', sdp: 'first' } });
  connections[0].channel.onopen();
  expect(await pending).toBe(true);
  const delivered = [];
  swarm.onMessage('ping', (peer, payload) => delivered.push(payload));
  return { swarm, delivered, routes: {
    direct: async envelope => connections[0].channel.onmessage({ data: JSON.stringify({ ...envelope, peerId: 'remote' }) }),
    relayed: envelope => sockets[0].receive({ type: 'relay-message', peerId: 'relay-peer', envelope: { ...envelope, peerId: 'relay-peer' } })
  }, channel: connections[0].channel };
}

/** A payload whose JSON text is exactly `length` UTF-16 units. */
const payloadOf = (length, fill = 'x') => ({ pad: fill.repeat(length - '{"pad":""}'.length) });
const envelope = (payload, declared) => {
  const frame = { protocolVersion: 1, type: 'ping', timestamp: 1, payload, payloadSize: declared };
  if (declared === undefined) delete frame.payloadSize;
  return frame;
};

describe.each(['direct', 'relayed'])('%s frame payload limit', route => {
  it.each([['missing', undefined], ['zero', 0], ['false', false], ['null', null], ['empty', ''], ['negative', -1],
    ['too small', 2], ['text', 'small'], ['an object', {}]])('measures the payload when payloadSize is %s', async (_name, declared) => {
    const { swarm, delivered, routes } = await openSwarm(), before = swarm.getStats().rejected;
    await routes[route](envelope(payloadOf(LIMIT + 1), declared));
    expect(delivered).toEqual([]);
    expect(swarm.getStats().rejected).toBe(before + 1);
    await routes[route](envelope({ ts: 1 }, declared));
    expect(delivered).toEqual([{ ts: 1 }]);
  });

  it('accepts exactly what a sender may send, in any script, and refuses one unit more', async () => {
    const { swarm, delivered, routes, channel } = await openSwarm();
    for (const fill of ['x', 'あ']) {
      const largest = payloadOf(LIMIT, fill);
      expect(swarm.sendToPeer('remote', 'ping', largest)).toBe(true);
      const sent = JSON.parse(channel.send.mock.lastCall[0]);
      delivered.length = 0;
      await routes[route](sent);
      expect(delivered).toEqual([largest]);
      await routes[route](envelope(payloadOf(LIMIT + 1, fill), 2));
      expect(delivered).toEqual([largest]);
      expect(swarm.sendToPeer('remote', 'ping', payloadOf(LIMIT + 1, fill))).toBe(false);
    }
  });

  it('bounds the whole envelope, not only its payload', async () => {
    const { delivered, routes } = await openSwarm();
    await routes[route]({ ...envelope({ ts: 1 }, 8), extra: 'x'.repeat(2 * LIMIT) });
    expect(delivered).toEqual([]);
    await routes[route]({ ...envelope({ ts: 1 }, 8), extra: true });
    expect(delivered).toEqual([{ ts: 1 }]);
  });

  it('still refuses a declared size over the limit', async () => {
    const { delivered, routes } = await openSwarm();
    await routes[route](envelope({ ts: 1 }, LIMIT + 1));
    expect(delivered).toEqual([]);
  });

  it('leaves the connection and the clock alone when it refuses a frame', async () => {
    const { swarm, delivered, routes } = await openSwarm(), clock = swarm.getClock();
    await routes[route]({ ...envelope(payloadOf(LIMIT + 1), 0), timestamp: 900 });
    expect(swarm.getClock()).toBe(clock);
    expect(delivered).toEqual([]);
    await routes[route](envelope({ ts: 2 }, 8));
    expect(delivered).toEqual([{ ts: 2 }]);
  });
});
