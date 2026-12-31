// When a direct connection may end before ICE gives up on it: only when its computer has left the room, ICE reports it
// as disconnected and it leaves two questions unanswered. Each test below takes one of these away.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

afterEach(() => vi.useRealTimers());

const CERT = `\r\na=fingerprint:sha-256 ${Array(32).fill('ab').join(':')}`, SILENCE = 1500;

async function connected() {
  vi.useFakeTimers();
  const sockets = [], connections = [], events = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { sockets.push(this); }
    send = vi.fn();
    close() { this.readyState = 3; this.onclose?.(); }
    receive(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  const channel = label => {
    const made = Object.assign(new EventTarget(), { label, readyState: 'open', ordered: true, maxRetransmits: null, maxPacketLifeTime: null, send: vi.fn() });
    made.close = vi.fn(() => { if (made.readyState !== 'closed') { made.readyState = 'closed'; made.dispatchEvent(new Event('close')); } });
    return made;
  };
  class Connection extends EventTarget {
    channel = Object.assign(channel('reploid'), { readyState: 'connecting' });
    signalingState = 'stable'; iceConnectionState = 'connected'; connectionState = 'connected';
    constructor() { super(); connections.push(this); }
    close = vi.fn();
    createDataChannel(label) { return label === 'reploid' ? this.channel : channel(label); }
    async createOffer() { return { type: 'offer', sdp: 'offer' + CERT }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer' + CERT }; }
    async setLocalDescription(description) { this.localDescription = description; this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable'; }
    async setRemoteDescription(description) { this.remoteDescription = description; this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable'; }
    async addIceCandidate() {}
  }
  // Deadlines far away, so that only the questions of these tests can end anything.
  const config = resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'test' },
    webrtc: { signalingUrl: 'wss://fixture.invalid', heartbeatIntervalMs: 600000, peerTimeoutMs: 600000, connectTimeoutMs: 30000 } } });
  const swarm = createWebRTCSwarm({ config, peerId: 'local', getSessionId: () => 'session',
    getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }), WebSocket: Socket, RTCPeerConnection: Connection,
    Utils: { generateId: () => 'local', logger: { info() {}, debug() {}, warn() {}, error() {} } },
    EventBus: { emit: (name, detail) => events.push([name, detail]) } });
  const pending = swarm.init(); sockets[0].onopen();
  await sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['remote'] });
  await sockets[0].receive({ type: 'answer', peerId: 'remote', answer: { type: 'answer', sdp: 'first' + CERT } });
  const [connection] = connections;
  connection.channel.readyState = 'open'; connection.channel.onopen();
  expect(await pending).toBe(true);
  connection.channel.send.mockClear();
  const count = name => events.filter(([event]) => event === name).length;
  const pings = () => connection.channel.send.mock.calls.map(([data]) => JSON.parse(data)).filter(frame => frame.type === 'ping');
  return { swarm, sockets, connection, connections, count, pings,
    ice(state) { connection.iceConnectionState = state; connection.oniceconnectionstatechange(); connection.dispatchEvent(new Event('iceconnectionstatechange')); },
    left: () => sockets[0].receive({ type: 'peer-left', peerId: 'remote' }),
    joined: () => sockets[0].receive({ type: 'peer-joined', peerId: 'remote' }),
    hear: () => connection.channel.onmessage({ data: JSON.stringify({ protocolVersion: 1, type: 'pong', peerId: 'remote', timestamp: 1, payload: { ts: 1 }, payloadSize: 8 }) }),
    ended: () => connection.close.mock.calls.length > 0 };
}
const using = run => async (...args) => { const f = await connected(); try { await run(f, ...args); } finally { f.swarm.disconnect(); expect(vi.getTimerCount()).toBe(0); } };
const pass = ms => vi.advanceTimersByTimeAsync(ms);
// Well past both questions, and before anything else in this fixture can act.
const LONG = 20000;

describe('a computer that left the room, is disconnected and stays silent', () => {
  it('ends after a second unanswered question when it left first, and its waiting requests still end after the first', using(async f => {
    await f.left();
    f.ice('disconnected');
    expect(f.pings()).toHaveLength(1);
    await pass(SILENCE);
    expect(f.count('swarm:peer-unresponsive')).toBe(1);
    expect(f.pings()).toHaveLength(2);
    await pass(SILENCE - 1);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
    expect(f.count('swarm:peer-disconnected')).toBe(1);
    expect(f.swarm.getConnectedPeers()).toEqual([]);
    // It is not in the room, so nothing dials it again.
    await pass(LONG);
    expect(f.connections).toHaveLength(1);
  }));

  it('ends after the second question when the news arrives during the first', using(async f => {
    f.ice('disconnected');
    await pass(1000);
    await f.left();
    expect(f.pings()).toHaveLength(1);
    await pass(500 + SILENCE - 1);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
  }));

  it('is asked again, not ended at once, when the news arrives after the first question ran out', using(async f => {
    f.ice('disconnected');
    await pass(5000);
    expect(f.pings()).toHaveLength(1);
    await f.left();
    expect(f.ended()).toBe(false);
    expect(f.pings()).toHaveLength(2);
    await pass(SILENCE - 1);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
    expect(f.count('swarm:peer-unresponsive')).toBe(1);
  }));

  it('is asked twice from the start when it answered while disconnected and left only then', using(async f => {
    f.ice('disconnected');
    await pass(500);
    f.hear();
    await pass(5000);
    await f.left();
    await pass(2 * SILENCE - 1);
    expect(f.pings()).toHaveLength(3);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
  }));

  it('is asked again when ICE tries once more and gives up again', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 1000);
    f.ice('checking');
    await pass(5000);
    expect(f.ended()).toBe(false);
    f.ice('disconnected');
    await pass(SILENCE - 1);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
  }));

  it('closes the channels that carry its parts of a split model', using(async f => {
    const channel = f.swarm.openDataChannel('remote', 'reploid-jobs'), closed = vi.fn();
    channel.addEventListener('close', closed);
    await f.left();
    f.ice('disconnected');
    await pass(2 * SILENCE);
    expect(closed).toHaveBeenCalledOnce();
  }));
});

describe('a direct connection stays as long as ICE keeps it', () => {
  it('when its computer only left the room', using(async f => {
    await f.left();
    await pass(LONG);
    expect(f.pings()).toHaveLength(0);
    expect(f.ended()).toBe(false);
  }));

  it('when its computer is silent and disconnected but still in the room', using(async f => {
    f.ice('disconnected');
    await pass(LONG);
    expect(f.pings()).toHaveLength(1);
    expect(f.ended()).toBe(false);
  }));

  it.each([['the first', 1000], ['the second', SILENCE + 1000]])('when anything arrives during %s question', (_name, at) => using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(at);
    f.hear();
    await pass(LONG);
    expect(f.ended()).toBe(false);
    expect(f.count('swarm:peer-responsive')).toBe(at > SILENCE ? 1 : 0);
  })());

  it.each(['connected', 'completed', 'checking'])('when ICE is %s again before the second question runs out', state => using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 1000);
    f.ice(state);
    await pass(LONG);
    expect(f.ended()).toBe(false);
  })());

  it('when its computer joins again during the second question', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 1000);
    await f.joined();
    await pass(LONG);
    expect(f.ended()).toBe(false);
    // Leaving once more asks once more; the question from before does not count.
    await f.left();
    await pass(SILENCE - 1);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
  }));

  it('for a whole new question when its computer comes and goes during the second one', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 1000);
    await f.joined();
    await f.left();
    await pass(SILENCE - 1);
    expect(f.ended()).toBe(false);
    await pass(1);
    expect(f.ended()).toBe(true);
  }));

  it('when it answers after ICE reported the same trouble twice', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 700);
    f.ice('disconnected');
    expect(f.pings()).toHaveLength(2);
    f.hear();
    await pass(LONG);
    expect(f.ended()).toBe(false);
  }));

  it('while the signaling connection is closing, before the page has heard of it', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 1000);
    f.sockets[0].readyState = 2;
    await pass(LONG);
    expect(f.ended()).toBe(false);
  }));

  it('when its computer joins again during the first question, which still decides about its waiting requests', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(1000);
    await f.joined();
    await pass(LONG);
    expect(f.count('swarm:peer-unresponsive')).toBe(1);
    expect(f.ended()).toBe(false);
  }));

  it('when the signaling server is lost, because who left is then not known any more', using(async f => {
    await f.left();
    f.ice('disconnected');
    await pass(SILENCE + 1000);
    f.sockets[0].close();
    await pass(LONG);
    expect(f.ended()).toBe(false);
    // Back on the signaling server, only a new departure counts.
    expect(f.sockets.length).toBeGreaterThan(1);
    f.sockets.at(-1).onopen();
    await f.sockets.at(-1).receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: [] });
    f.ice('disconnected');
    await pass(LONG);
    expect(f.ended()).toBe(false);
  }));

  it('when it is kept for path recovery', using(async f => {
    f.swarm.allowPathRecovery('remote');
    await f.left();
    f.ice('disconnected');
    await pass(LONG);
    expect(f.count('swarm:peer-unresponsive')).toBe(1);
    expect(f.pings()).toHaveLength(1);
    expect(f.ended()).toBe(false);
  }));

  it('while an ICE restart is running', using(async f => {
    await f.left();
    void f.swarm.restartPath('remote', { timeoutMs: 10000 });
    f.ice('disconnected');
    await pass(2 * SILENCE + 1000);
    expect(f.count('swarm:peer-unresponsive')).toBe(1);
    expect(f.ended()).toBe(false);
  }));
});
