import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { createGenerationRecovery, createMemoryGenerationJournal } from '../../packages/reploid/src/mesh/generation-recovery.js';
import applicationProfile from '../../shared/config/reploid-library.json' with { type: 'json' };
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

afterEach(() => vi.useRealTimers());

function fixture({ failChannel = false, profile, getRtcConfig, connectTimeoutMs = 30000, peerId = 'local', remotePeerId = 'direct', peerTimeoutMs = 500 } = {}) {
  const sockets = [], connections = [], events = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { sockets.push(this); }
    send = vi.fn();
    close() { this.readyState = 3; this.onclose?.(); }
    receive(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  }
  class Connection {
    channel = { label: 'reploid', readyState: 'open', send: vi.fn(), close: vi.fn() };
    constructor() { connections.push(this); }
    close = vi.fn();
    createDataChannel(label, options) {
      this.createdChannelOptions = structuredClone(options);
      if (label === 'reploid' && failChannel) throw new Error('native channel adaptation failed');
      if (label === 'reploid') return this.channel;
      return Object.assign(new EventTarget(), { label, ...options, readyState: 'open',
        close: vi.fn(), send: vi.fn(), maxRetransmits: null, maxPacketLifeTime: null });
    }
    async createOffer() { return { type: 'offer', sdp: '' }; }
    async createAnswer() { return { type: 'answer', sdp: '' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
  }
  const config = resolveConfig({ profile, overrides: { mesh: { enabled: true, roomId: 'test' },
    webrtc: { signalingUrl: 'wss://fixture.invalid', heartbeatIntervalMs: 100, peerTimeoutMs,
      reconnectBaseMs: 1000, connectTimeoutMs } } });
  const swarm = createWebRTCSwarm({ config, peerId, getSessionId: () => 'session',
    getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }),
    WebSocket: Socket, RTCPeerConnection: Connection, getRtcConfig,
    Utils: { generateId: () => peerId, logger: { info() {}, debug() {}, warn() {}, error() {} } },
    EventBus: { emit: (...args) => events.push(args) } });
  async function open(incoming = false) {
    const pending = swarm.init(); sockets[0].onopen();
    await sockets[0].receive({ type: 'joined', peerId, roomId: 'test', peers: incoming ? [] : [remotePeerId] });
    if (incoming) {
      await sockets[0].receive({ type: 'offer', peerId: remotePeerId, offer: { type: 'offer', sdp: '' } });
      connections[0].ondatachannel({ channel: connections[0].channel });
    }
    connections[0].channel.onopen();
    expect(await pending).toBe(true);
    await sockets[0].receive({ type: 'peer-joined', peerId: 'relay', metadata: { transport: 'signaling-relay' } });
  }
  return { swarm, sockets, connections, events, open };
}

const relayedEnvelope = (peerId, type, payload) => {
  const size = JSON.stringify(payload).length;
  return { protocolVersion: 1, type, peerId, timestamp: 1, payload, payloadSize: size };
};
const signalingFrames = f => f.sockets[0].send.mock.calls.map(([value]) => JSON.parse(value)).filter(frame => frame.type === 'relay-message');

it('signaling cannot turn a closing direct connection into a relay route for output', async () => {
  const f = fixture();
  try {
    await f.open();
    // The control: a peer that is a relay peer is reached through signaling.
    expect(f.swarm.sendToPeer('relay', 'sync-request', { marker: 'relay-control' })).toBe(true);
    expect(signalingFrames(f)).toHaveLength(1);
    f.connections[0].channel.readyState = 'closing';
    await f.sockets[0].receive({ type: 'peer-joined', peerId: 'direct', metadata: { transport: 'signaling-relay' } });
    expect(f.swarm.sendToPeer('direct', 'sync-request', { marker: 'conversation' })).toBe(false);
    expect(signalingFrames(f)).toHaveLength(1);
  } finally { f.swarm.disconnect(); }
});

it('a frame relayed in the name of a direct peer is not delivered while its channel is not open', async () => {
  const f = fixture();
  try {
    await f.open();
    const delivered = [];
    f.swarm.onMessage('sync-request', (peerId, payload) => delivered.push([peerId, payload.marker]));
    // The control: the same envelope from a relay peer is delivered, so the refusal below is not a malformed frame.
    const protocolVersion = JSON.parse((f.swarm.sendToPeer('relay', 'sync-request', {}), f.sockets[0].send.mock.calls.at(-1)[0])).envelope.protocolVersion;
    await f.sockets[0].receive({ type: 'relay-message', peerId: 'relay', envelope: { ...relayedEnvelope('relay', 'sync-request', { marker: 'control' }), protocolVersion } });
    expect(delivered).toEqual([['relay', 'control']]);
    f.connections[0].channel.readyState = 'closing';
    await f.sockets[0].receive({ type: 'relay-message', peerId: 'direct', envelope: { ...relayedEnvelope('direct', 'sync-request', { marker: 'forged' }), protocolVersion } });
    expect(delivered).toEqual([['relay', 'control']]);
  } finally { f.swarm.disconnect(); }
});

it.each(['close', 'error'])('keeps direct traffic and heartbeats after signaling %s, removes dependent relay routes', async failure => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.open();
    if (failure === 'close') f.sockets[0].close(); else f.sockets[0].onerror(new Error('lost signaling'));
    expect(f.swarm.getConnectedPeers().map(p => p.id)).toEqual(['direct']);
    expect(f.swarm.sendToPeer('direct', 'sync-request', { test: true })).toBe(true);
    expect(f.swarm.sendToPeer('relay', 'sync-request', {})).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.connections[0].channel.send.mock.calls.map(([value]) => JSON.parse(value).type)).toContain('ping');
    expect(f.connections[0].close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(f.connections[0].close).toHaveBeenCalledOnce();
    expect(f.events).toContainEqual(['swarm:peer-timeout', { peerId: 'direct' }]);
  } finally { f.swarm.disconnect(); }
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.sockets).toHaveLength(1);
});

it.each([false, true])('allows transient ICE recovery within the liveness deadline (incoming=%s)', async incoming => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.open(incoming);
    const connection = f.connections[0];
    connection.connectionState = 'disconnected'; connection.onconnectionstatechange();
    await vi.advanceTimersByTimeAsync(300);
    expect(connection.close).not.toHaveBeenCalled();
    expect(connection.channel.close).not.toHaveBeenCalled();
    connection.connectionState = 'connected'; connection.onconnectionstatechange();
    connection.channel.onmessage({ data: JSON.stringify({ protocolVersion: 1, type: 'pong',
      peerId: 'direct', timestamp: 1, payload: { ts: Date.now() }, payloadSize: 0 }) });
    await vi.advanceTimersByTimeAsync(300);
    expect(f.swarm.sendToPeer('direct', 'sync-request', {})).toBe(true);
    expect(connection.close).not.toHaveBeenCalled();
  } finally { f.swarm.disconnect(); }
});

it.each([false, true])('still retires an unresponsive disconnected peer at the existing deadline (incoming=%s)', async incoming => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.open(incoming);
    const connection = f.connections[0];
    connection.connectionState = 'disconnected'; connection.onconnectionstatechange();
    expect(connection.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(connection.close).toHaveBeenCalledOnce();
    expect(f.swarm.sendToPeer('direct', 'sync-request', {})).toBe(false);
    expect(f.events).toContainEqual(['swarm:peer-timeout', { peerId: 'direct' }]);
  } finally { f.swarm.disconnect(); }
});

it.each(['failed', 'closed', 'manual'])('retires a peer immediately on %s during ICE interruption', async reason => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.open();
    const connection = f.connections[0];
    connection.connectionState = 'disconnected'; connection.onconnectionstatechange();
    expect(connection.close).not.toHaveBeenCalled();
    if (reason === 'manual') f.swarm.disconnect();
    else { connection.connectionState = reason; connection.onconnectionstatechange(); }
    expect(connection.close).toHaveBeenCalledOnce();
    expect(f.swarm.sendToPeer('direct', 'sync-request', {})).toBe(false);
  } finally { f.swarm.disconnect(); }
});

it('retains direct peers across directory departure and rejoin without replacing their channels', async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.open();
    await f.sockets[0].receive({ type: 'peer-left', peerId: 'direct' });
    await f.sockets[0].receive({ type: 'peer-joined', peerId: 'direct', metadata: { transport: 'signaling-relay' } });
    expect(f.swarm.sendToPeer('direct', 'sync-request', {})).toBe(true);
    expect(f.connections[0].close).not.toHaveBeenCalled();
    f.sockets[0].close();
    for (let i = 0; i < 10; i++) {
      f.connections[0].channel.onmessage({ data: JSON.stringify({ protocolVersion: 1, type: 'pong',
        peerId: 'direct', timestamp: i, payload: { ts: Date.now() }, payloadSize: 0 }) });
      await vi.advanceTimersByTimeAsync(100);
    }
    f.sockets[1].onopen();
    await f.sockets[1].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['direct'] });
    expect(f.connections).toHaveLength(1);
    expect(f.swarm.getConnectedPeers().map(p => p.id)).toEqual(['direct']);
  } finally { f.swarm.disconnect(); }
  expect(f.connections[0].close).toHaveBeenCalledOnce();
});

it('admits through an injected introduction adapter without a WebSocket or company credential port', async () => {
  let listener;
  const unsubscribe = vi.fn(), messages = [];
  const adapter = { subscribe: callback => { listener = callback; return unsubscribe; },
    publish: message => { messages.push(message); if (message.type === 'join') queueMicrotask(() => listener({ ...message, type: 'joined', peers: [] })); } };
  const swarm = createWebRTCSwarm({
    config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'independent' }, webrtc: { sessionId: 'local' } } }),
    peerId: 'local', signalingAdapter: adapter,
    Utils: { generateId: () => 'local', logger: { info() {}, debug() {}, warn() {}, error() {} } }, EventBus: { emit() {} },
    WebSocket: class { constructor() { throw new Error('Company signaling blocked'); } }
  });
  try { expect(await swarm.init()).toBe(true); expect(messages).toContainEqual({ type: 'join', peerId: 'local', roomId: 'independent' }); }
  finally { swarm.disconnect(); }
  expect(unsubscribe).toHaveBeenCalledOnce();
  await listener({ type: 'joined', peerId: 'local', roomId: 'independent', peers: ['late'] });
  expect(swarm.getConnectedPeers()).toEqual([]);
});


it('admits only registered bounded job channels and closes them on peer shutdown', async () => {
  const f = fixture(), handler = vi.fn();
  try {
    await f.open();
    const connection = f.connections[0];
    const unregistered = connection.createDataChannel('reploid-jobs', { ordered: true });
    connection.ondatachannel({ channel: unregistered });
    expect(unregistered.close).toHaveBeenCalledOnce();
    f.swarm.onDataChannel('reploid-jobs', handler);
    const channel = connection.createDataChannel('reploid-jobs', { ordered: true });
    connection.ondatachannel({ channel });
    expect(handler).toHaveBeenCalledWith('direct', channel);
    const duplicate = connection.createDataChannel('reploid-jobs', { ordered: true });
    connection.ondatachannel({ channel: duplicate });
    expect(duplicate.close).toHaveBeenCalled();
    expect(handler).toHaveBeenCalledOnce();
    expect(() => f.swarm.onDataChannel('arbitrary-work', handler)).toThrow('Explicit auxiliary');
    expect(() => f.swarm.openDataChannel('direct', 'arbitrary-work')).toThrow('Connected WebRTC');
    f.swarm.disconnect();
    expect(connection.close).toHaveBeenCalled();
    const late = connection.createDataChannel('reploid-jobs', { ordered: true });
    connection.ondatachannel({ channel: late });
    expect(late.close).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    expect(() => f.swarm.openDataChannel('direct', 'reploid-jobs')).toThrow('Connected WebRTC');
  } finally { f.swarm.disconnect(); }
});

it('creates dedicated job channels with the existing reliable ordered delivery contract', async () => {
  const f = fixture();
  try {
    await f.open();
    const channel = f.swarm.openDataChannel('direct', 'reploid-jobs');
    expect(channel).toMatchObject({ label: 'reploid-jobs', ordered: true,
      maxRetransmits: null, maxPacketLifeTime: null });
    expect(() => f.swarm.openDataChannel('direct', 'reploid-jobs')).toThrow('duplicate auxiliary');
  } finally { f.swarm.disconnect(); }
});

it('takes the next auxiliary channel while the last one is closing, and still only one open channel', async () => {
  const f = fixture(), handler = vi.fn();
  try {
    await f.open();
    f.swarm.onDataChannel('reploid-jobs', handler);
    const arrive = () => {
      const channel = f.connections[0].createDataChannel('reploid-jobs', { ordered: true });
      channel.readyState = 'open'; f.connections[0].ondatachannel({ channel }); return channel;
    };
    const first = arrive(); first.readyState = 'closing';
    const second = arrive(), third = arrive();
    expect(handler.mock.calls.map(call => call[1])).toEqual([first, second]);
    expect(second.close).not.toHaveBeenCalled(); expect(third.close).toHaveBeenCalled();
  } finally { f.swarm.disconnect(); }
});

const pong = (connection, peerId, i) => connection.channel.onmessage({ data: JSON.stringify({ protocolVersion: 1, type: 'pong',
  peerId, timestamp: i, payload: { ts: Date.now() }, payloadSize: 0 }) });
const keepAlive = async (connection, peerId, ms) => {
  for (let i = 0; i < ms / 100; i++) { pong(connection, peerId, i); await vi.advanceTimersByTimeAsync(100); }
};

it('recovers a failed channel by offering it again directly, without rejoining healthy discovery', async () => {
  vi.useFakeTimers();
  // The lower peer ID re-offers; the higher one waits for it, so the two never cross offers.
  const f = fixture({ peerId: 'alpha', peerTimeoutMs: 600000 });
  try {
    await f.open();
    await f.sockets[0].receive({ type: 'peer-joined', peerId: 'healthy' });
    await f.sockets[0].receive({ type: 'offer', peerId: 'healthy', offer: { type: 'offer', sdp: '' } });
    const healthy = f.connections[1];
    healthy.ondatachannel({ channel: healthy.channel }); healthy.channel.onopen();
    f.connections[0].connectionState = 'failed'; f.connections[0].onconnectionstatechange();
    expect(f.connections[0].close).toHaveBeenCalledOnce();
    await keepAlive(healthy, 'healthy', 1100);
    // The control: a dead connection is still recovered, through the discovery connection it already has.
    expect(f.sockets).toHaveLength(1);
    expect(f.connections).toHaveLength(3);
    expect(f.sockets[0].send.mock.calls.map(([data]) => JSON.parse(data)).filter(frame => frame.type === 'offer').map(frame => frame.targetPeer))
      .toEqual(['direct', 'direct']);
    f.connections[2].channel.onopen();
    expect(f.swarm.getConnectedPeers().map(peer => peer.id).filter(id => id !== 'relay').sort()).toEqual(['direct', 'healthy']);
    expect(healthy.close).not.toHaveBeenCalled();
    // Recovery restores transport capacity, without replaying application requests.
    expect(f.connections[2].channel.send.mock.calls.map(([message]) => JSON.parse(message).type).filter(type => type !== 'ping')).toEqual(['sync-request']);
  } finally { f.swarm.disconnect(); }
});

it('rejoins discovery to recover a failed channel when discovery itself is down', async () => {
  vi.useFakeTimers();
  const f = fixture({ peerTimeoutMs: 600000 });
  try {
    await f.open();
    f.sockets[0].close();
    f.connections[0].connectionState = 'failed'; f.connections[0].onconnectionstatechange();
    await vi.advanceTimersByTimeAsync(1100);
    expect(f.sockets).toHaveLength(2);
    f.sockets[1].onopen();
    await f.sockets[1].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['direct'] });
    expect(f.connections).toHaveLength(2);
    f.connections[1].channel.onopen();
    expect(f.swarm.getConnectedPeers().map(peer => peer.id)).toEqual(['direct']);
  } finally { f.swarm.disconnect(); }
});

describe('healthy discovery is not rejoined', () => {
  const offersTo = f => f.sockets[0].send.mock.calls.map(([data]) => JSON.parse(data)).filter(frame => frame.type === 'offer').map(frame => frame.targetPeer);

  it('when a visitor offers and leaves before its channel opens', async () => {
    vi.useFakeTimers();
    const f = fixture({ peerTimeoutMs: 600000 });
    try {
      await f.open();
      for (const visitor of ['visitor-1', 'visitor-2', 'visitor-3']) {
        await f.sockets[0].receive({ type: 'peer-joined', peerId: visitor });
        await f.sockets[0].receive({ type: 'offer', peerId: visitor, offer: { type: 'offer', sdp: '' } });
        await f.sockets[0].receive({ type: 'peer-left', peerId: visitor });
      }
      // Its unfinished negotiation ends at once, so neither ICE failure nor the connect deadline can follow it.
      expect(f.connections.slice(1).every(connection => connection.close.mock.calls.length === 1)).toBe(true);
      expect(f.swarm.getPeerStates().filter(peer => peer.id.startsWith('visitor')).every(peer => peer.phase === 'disconnected')).toBe(true);
      f.connections[1].connectionState = 'failed'; f.connections[1].onconnectionstatechange();
      await keepAlive(f.connections[0], 'direct', 40000);
      expect(f.sockets).toHaveLength(1);
      expect(f.connections).toHaveLength(4);
      expect(f.connections[0].close).not.toHaveBeenCalled();
      expect(f.swarm.getConnectedPeers().map(peer => peer.id).filter(id => id !== 'relay')).toEqual(['direct']);
    } finally { f.swarm.disconnect(); }
  });

  it('when a connected peer closes its page', async () => {
    vi.useFakeTimers();
    const f = fixture({ peerId: 'alpha', peerTimeoutMs: 600000 });
    try {
      await f.open();
      await f.sockets[0].receive({ type: 'offer', peerId: 'leaving', offer: { type: 'offer', sdp: '' } });
      const leaving = f.connections[1];
      leaving.ondatachannel({ channel: leaving.channel }); leaving.channel.onopen();
      await f.sockets[0].receive({ type: 'peer-joined', peerId: 'leaving' });
      // The channel closes before the directory reports the departure, the order a page close produces.
      leaving.channel.onclose();
      await f.sockets[0].receive({ type: 'peer-left', peerId: 'leaving' });
      await keepAlive(f.connections[0], 'direct', 40000);
      expect(f.sockets).toHaveLength(1);
      expect(offersTo(f)).toEqual(['direct']);
      expect(f.connections).toHaveLength(2);
    } finally { f.swarm.disconnect(); }
  });

  it('and the higher peer ID waits for the other side to offer again, keeping its other channels', async () => {
    vi.useFakeTimers();
    const f = fixture({ peerId: 'zulu', peerTimeoutMs: 600000 });
    try {
      await f.open();
      f.connections[0].connectionState = 'failed'; f.connections[0].onconnectionstatechange();
      await vi.advanceTimersByTimeAsync(40000);
      expect(f.sockets).toHaveLength(1);
      expect(offersTo(f)).toEqual(['direct']);
      await f.sockets[0].receive({ type: 'offer', peerId: 'direct', offer: { type: 'offer', sdp: '' } });
      f.connections[1].ondatachannel({ channel: f.connections[1].channel }); f.connections[1].channel.onopen();
      expect(f.swarm.getConnectedPeers().map(peer => peer.id).filter(id => id !== 'relay')).toEqual(['direct']);
    } finally { f.swarm.disconnect(); }
  });

  it('and gives up a direct reconnection after its bounded attempts', async () => {
    vi.useFakeTimers();
    const f = fixture({ peerId: 'alpha', peerTimeoutMs: 600000 });
    try {
      await f.open();
      // Every attempt fails, as one to a computer that can never be reached would.
      for (let i = 0; i < 8; i++) {
        const latest = f.connections.at(-1);
        latest.connectionState = 'failed'; latest.onconnectionstatechange();
        await vi.advanceTimersByTimeAsync(40000);
      }
      expect(f.sockets).toHaveLength(1);
      // The first offer, then five bounded re-offers with growing delays.
      expect(offersTo(f)).toHaveLength(6);
      // The directory reporting the peer again starts over: it offers itself, and this side accepts.
      await f.sockets[0].receive({ type: 'peer-joined', peerId: 'direct' });
      await f.sockets[0].receive({ type: 'offer', peerId: 'direct', offer: { type: 'offer', sdp: '' } });
      f.connections.at(-1).ondatachannel({ channel: f.connections.at(-1).channel }); f.connections.at(-1).channel.onopen();
      expect(f.swarm.getConnectedPeers().map(peer => peer.id).filter(id => id !== 'relay')).toEqual(['direct']);
    } finally { f.swarm.disconnect(); }
  });
});

it('cancels terminal peer recovery on explicit disconnect', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.open();
  f.connections[0].connectionState = 'failed'; f.connections[0].onconnectionstatechange();
  f.swarm.disconnect();
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.sockets).toHaveLength(1);
  expect(f.connections).toHaveLength(1);
});

// Channel construction can throw before the peer is registered for disconnect.
it('closes a newly allocated connection when primary channel creation fails', async () => {
  vi.useFakeTimers();
  const f = fixture({ failChannel: true });
  try {
    const pending = f.swarm.init(); f.sockets[0].onopen();
    await f.sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['direct'] });
    await pending;
    expect(f.connections).toHaveLength(1);
    expect(f.connections[0].close).toHaveBeenCalledOnce();
    expect(f.swarm.getConnectedPeers()).toEqual([]);
  } finally { f.swarm.disconnect(); }
  expect(f.connections[0].close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});


it('negotiates the application control channel as reliable ordered without a retransmission cap', async () => {
  const resolved = resolveConfig({profile: applicationProfile.profile});
  expect(resolved.value.webrtc.dataChannelOptions).toEqual({ordered:true,maxRetransmits:null});
  const f=fixture({profile:applicationProfile.profile});
  try {
    await f.open();
    expect(f.connections[0].createdChannelOptions).toEqual({ordered:true});
  } finally {f.swarm.disconnect();}
});


it('publishes an attempt before configuration resolves, coalesces duplicates, and distinguishes channel readiness', async () => {
  let resolve;
  const f = fixture({ getRtcConfig: () => new Promise(done => { resolve = done; }) });
  try {
    const pending = f.swarm.init(); f.sockets[0].onopen();
    const joined = { type: 'joined', peerId: 'local', roomId: 'test', peers: ['direct'] };
    const first = f.sockets[0].receive(joined);
    expect(f.swarm.getPeerStates()).toMatchObject([{ id: 'direct', phase: 'preparing' }]);
    expect(f.swarm.getConnectedPeers()).toEqual([]);
    await f.sockets[0].receive(joined);
    resolve({ iceServers: [] }); await first; await pending;
    expect(f.connections).toHaveLength(1);
    expect(f.swarm.getPeerStates()[0].phase).toBe('awaiting-answer');
    expect(f.swarm.getConnectedPeers()).toEqual([]);
    await f.sockets[0].receive(joined);
    expect(f.connections).toHaveLength(1);
    f.connections[0].channel.onopen();
    expect(f.swarm.getPeerStates()[0].phase).toBe('connected');
    f.connections[0].connectionState = 'disconnected'; f.connections[0].onconnectionstatechange();
    expect(f.swarm.getPeerStates()[0].phase).toBe('interrupted');
    expect(f.connections[0].close).not.toHaveBeenCalled();
    expect(f.events.some(([type, detail]) => type === 'swarm:peer-progress' && detail.phase === 'preparing')).toBe(true);
  } finally { f.swarm.disconnect(); }
  expect(f.swarm.getPeerStates()).toMatchObject([{ id: 'direct', phase: 'disconnected' }]);
  expect(f.swarm.getConnectedPeers()).toEqual([]);
});

it('cancels preparation before RTC construction on disconnect and times out stalled configuration', async () => {
  vi.useFakeTimers();
  let resolve;
  const configuration = new Promise(done => { resolve = done; });
  const f = fixture({ connectTimeoutMs: 300, getRtcConfig: () => configuration });
  try {
    const pending = f.swarm.init(); f.sockets[0].onopen();
    const first = f.sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['direct'] });
    await vi.advanceTimersByTimeAsync(301);
    expect(f.swarm.getPeerStates()).toMatchObject([{ id: 'direct', phase: 'failed' }]);
    expect(f.swarm.getConnectedPeers()).toEqual([]);
    expect(f.events.some(([type]) => type === 'swarm:connection-failed')).toBe(true);
    f.swarm.disconnect(); resolve({ iceServers: [] }); await first; await pending;
    expect(f.connections).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { f.swarm.disconnect(); }
});

it('retains attempt identity through disconnect and ignores stale channel and authentication callbacks after reconnect', async () => {
  vi.useFakeTimers(); const f = fixture();
  try {
    await f.open();
    const first = f.swarm.getPeerStates().find(peer => peer.id === 'direct'), stale = f.connections[0];
    expect(first.authenticated).toBe(false);
    f.swarm.observePeerAuthentication('direct', first.attemptId);
    expect(f.swarm.getPeerStates().find(peer => peer.id === 'direct').authenticated).toBe(true);
    // Discovery is down too, so recovery rejoins it and offers again from the fresh peer list.
    f.sockets[0].close();
    stale.connectionState = 'failed'; stale.onconnectionstatechange();
    expect(f.swarm.getPeerStates().find(peer => peer.id === 'direct')).toMatchObject({ attemptId: first.attemptId, phase: 'failed' });
    await vi.advanceTimersByTimeAsync(1000); f.sockets[1].onopen();
    await f.sockets[1].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['direct'] });
    const second = f.swarm.getPeerStates().find(peer => peer.id === 'direct');
    expect(second.attemptId).not.toBe(first.attemptId);
    f.swarm.observePeerAuthentication('direct', first.attemptId);
    stale.channel.onopen(); stale.channel.onclose(); stale.onconnectionstatechange();
    expect(f.swarm.getPeerStates().find(peer => peer.id === 'direct')).toEqual(second);
    expect(f.swarm.getConnectedPeers()).toEqual([]);
    // A replacement must remain usable after old callbacks arrive, including
    // callbacks delivered after its own authentication has completed.
    const current = f.connections[1];
    current.channel.onopen();
    f.swarm.observePeerAuthentication('direct', second.attemptId);
    const connected = f.swarm.getPeerStates().find(peer => peer.id === 'direct');
    expect(connected).toMatchObject({ attemptId: second.attemptId, phase: 'connected', authenticated: true });
    const receive = vi.fn();
    f.swarm.onMessage('sync-request', receive);
    const message = { data: JSON.stringify({ protocolVersion: 1, type: 'sync-request',
      peerId: 'direct', timestamp: Date.now(), payload: {}, payloadSize: 2 }) };
    stale.channel.onmessage(message);
    stale.channel.onclose(); stale.onconnectionstatechange();
    expect(receive).not.toHaveBeenCalled();
    expect(f.swarm.getPeerStates().find(peer => peer.id === 'direct')).toEqual(connected);
    expect(current.close).not.toHaveBeenCalled();
    current.channel.onmessage(message);
    expect(receive).toHaveBeenCalledOnce();
    expect(f.swarm.sendToPeer('direct', 'sync-request', {})).toBe(true);
  } finally { f.swarm.disconnect(); }
});

it('delivers generation recovery queries and outcomes across direct WebRTC data channels', async () => {
  const requester = fixture({ peerId: 'requester', remotePeerId: 'provider' });
  const provider = fixture({ peerId: 'provider', remotePeerId: 'requester' });
  try {
    await requester.open(false);
    await provider.open(true);
    requester.connections[0].channel.send.mockImplementation((data) => {
      queueMicrotask(() => provider.connections[0].channel.onmessage({ data }));
    });
    provider.connections[0].channel.send.mockImplementation((data) => {
      queueMicrotask(() => requester.connections[0].channel.onmessage({ data }));
    });
    const journal = createMemoryGenerationJournal(4);
    const binding = { provider: 'peer:provider-identity', consumer: 'peer:requester-identity', requestId: 'req-recover-1' };
    await journal.claim(binding);
    await journal.finish(binding, { type: 'reploid:generation-result', payload: { requestId: 'req-recover-1', content: 'recovered' } });
    const requesterRecovery = createGenerationRecovery({
      transport: requester.swarm,
      getIdentity: () => ({ peerId: 'peer:requester-identity' }),
      verifyPeer: async (peerId) => peerId === 'provider' ? 'peer:provider-identity' : null,
      journal: createMemoryGenerationJournal(4),
      timeoutMs: 1000,
      maxPending: 4
    });
    const providerRecovery = createGenerationRecovery({
      transport: provider.swarm,
      getIdentity: () => ({ peerId: 'peer:provider-identity' }),
      verifyPeer: async (peerId) => peerId === 'requester' ? 'peer:requester-identity' : null,
      journal,
      timeoutMs: 1000,
      maxPending: 4
    });
    const outcome = await requesterRecovery.read({
      requestId: 'req-recover-1',
      providerId: 'provider',
      providerIdentity: 'peer:provider-identity'
    });
    expect(outcome).toEqual({
      type: 'reploid:generation-result',
      payload: { requestId: 'req-recover-1', content: 'recovered' }
    });
    expect(requester.swarm.getStats().rejected).toBe(0);
    expect(provider.swarm.getStats().rejected).toBe(0);
    await requesterRecovery.close();
    await providerRecovery.close();
  } finally {
    requester.swarm.disconnect();
    provider.swarm.disconnect();
  }
});

it('keeps actual client signaling and surviving peers after nonfatal missing-target notification', async () => {
  vi.useFakeTimers(); const f = fixture();
  try {
    await f.open();
    await f.sockets[0].receive({ type: 'peer-unavailable', code: 'peer_unavailable', error: 'Target peer is not in this namespace' });
    expect(f.sockets[0].readyState).toBe(1);
    expect(f.swarm.getConnectionState()).toBe('connected');
    expect(f.swarm.sendToPeer('direct', 'sync-request', { afterDeparture: true })).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.sockets).toHaveLength(1);
    expect(f.connections[0].close).not.toHaveBeenCalled();
    expect(f.sockets[0].send.mock.calls.map(([data]) => JSON.parse(data).type)).toContain('heartbeat');
  } finally { f.swarm.disconnect(); }
});

describe('a computer ICE reports as disconnected', () => {
  const channelFrames = f => f.connections[0].channel.send.mock.calls.map(([value]) => JSON.parse(value));
  const named = (f, name) => f.events.filter(([event]) => event === name);
  const ice = (f, state) => { f.connections[0].iceConnectionState = state; f.connections[0].oniceconnectionstatechange(); };
  const inbound = (f, type) => f.connections[0].channel.onmessage({ data: JSON.stringify({
    ...relayedEnvelope('direct', type, { ts: 1 }), protocolVersion: channelFrames(f)[0].protocolVersion }) });
  // A long stale-peer deadline, so only the probe can end anything here.
  const opened = async () => { vi.useFakeTimers(); const f = fixture({ peerTimeoutMs: 600000 }); await f.open(); return f; };

  it('is asked once, and 1.5 seconds of silence ends its requests without closing the connection', async () => {
    const f = await opened();
    try {
      const pings = () => channelFrames(f).filter(frame => frame.type === 'ping').length, atOpen = pings();
      ice(f, 'disconnected'); ice(f, 'disconnected');
      expect(pings() - atOpen).toBe(1);
      await vi.advanceTimersByTimeAsync(1499);
      expect(named(f, 'swarm:peer-unresponsive')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(named(f, 'swarm:peer-unresponsive')).toHaveLength(1);
      expect(f.connections[0].close).not.toHaveBeenCalled();
      expect(f.swarm.getConnectedPeers().map(peer => peer.id)).toContain('direct');
    } finally { f.swarm.disconnect(); }
  });

  it.each([['a reply', f => inbound(f, 'pong')], ['any other message', f => inbound(f, 'sync-response')], ['ICE recovering', f => ice(f, 'connected')]])(
    'is not failed after %s, however long its next token takes', async (_name, answer) => {
      const f = await opened();
      try {
        ice(f, 'disconnected');
        await vi.advanceTimersByTimeAsync(1400);
        answer(f);
        await vi.advanceTimersByTimeAsync(5000);
        expect(named(f, 'swarm:peer-unresponsive')).toHaveLength(0);
      } finally { f.swarm.disconnect(); }
    });

  it.each([['a 45 second prefill with nothing arriving', [45000]], ['32-token batches arriving seconds apart', [8000, 8000, 8000, 8000, 8000]]])(
    'is not failed during %s while ICE stays connected', async (_name, gaps) => {
      const f = await opened();
      try {
        ice(f, 'connected');
        for (const gap of gaps) { await vi.advanceTimersByTimeAsync(gap); if (gaps.length > 1) inbound(f, 'sync-response'); }
        expect(named(f, 'swarm:peer-unresponsive')).toHaveLength(0);
        expect(f.connections[0].close).not.toHaveBeenCalled();
      } finally { f.swarm.disconnect(); }
    });

  it('can take new work again once it answers', async () => {
    const f = await opened();
    try {
      ice(f, 'disconnected');
      await vi.advanceTimersByTimeAsync(1500);
      inbound(f, 'pong');
      expect(named(f, 'swarm:peer-responsive')).toHaveLength(1);
    } finally { f.swarm.disconnect(); }
  });

  it('leaves no probe running after it is removed', async () => {
    const f = await opened();
    ice(f, 'disconnected');
    f.swarm.disconnect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(named(f, 'swarm:peer-unresponsive')).toHaveLength(0);
  });
});

describe('the delay to a computer', () => {
  const pings = f => f.connections[0].channel.send.mock.calls.map(([value]) => JSON.parse(value)).filter(frame => frame.type === 'ping');
  const pong = (f, ts) => f.connections[0].channel.onmessage({ data: JSON.stringify({ ...relayedEnvelope('direct', 'pong', { ts, received: 1 }),
    protocolVersion: pings(f)[0].protocolVersion }) });
  const delay = f => f.swarm.getPeerStates().find(peer => peer.id === 'direct').roundTripMs;
  const opened = async () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const f = fixture({ peerTimeoutMs: 600000 }); await f.open(); return f; };

  it('is measured from the moment the connection opens and smoothed after that', async () => {
    const f = await opened();
    try {
      expect(delay(f)).toBeNull();
      expect(pings(f)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(40);
      pong(f, pings(f)[0].payload.ts);
      expect(delay(f)).toBeCloseTo(40);
      expect(f.swarm.getStats().latencyByPeer.direct.roundTripMs).toBeCloseTo(40);
      await vi.advanceTimersByTimeAsync(60); // The next heartbeat, at 100 ms, asks again.
      expect(pings(f)).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(80);
      pong(f, pings(f)[1].payload.ts);
      expect(delay(f)).toBeCloseTo(50);
    } finally { f.swarm.disconnect(); }
  });

  it('cannot be shortened by a reply that was not asked for, guessed, or already used', async () => {
    const f = await opened();
    try {
      for (const ts of [Date.now(), 0, null, undefined, 'guess']) pong(f, ts);
      expect(delay(f)).toBeNull();
      await vi.advanceTimersByTimeAsync(90);
      const { ts } = pings(f)[0].payload;
      pong(f, ts); pong(f, ts); pong(f, Date.now());
      expect(delay(f)).toBeCloseTo(90);
      await vi.advanceTimersByTimeAsync(5);
      pong(f, ts);
      expect(delay(f)).toBeCloseTo(90);
    } finally { f.swarm.disconnect(); }
  });

  it('sends each ping its own value and remembers only the last few unanswered', async () => {
    const f = await opened();
    try {
      await vi.advanceTimersByTimeAsync(500);
      const sent = pings(f).map(frame => frame.payload.ts);
      expect(new Set(sent).size).toBe(6);
      expect(sent.every(value => Number.isSafeInteger(value) && value > 0)).toBe(true);
      pong(f, sent[0]);
      expect(delay(f)).toBeNull();
      pong(f, sent.at(-1));
      expect(delay(f)).toBeCloseTo(0);
    } finally { f.swarm.disconnect(); }
  });
});

it('tries standby routes only while signaling is down, with each reconnect, and keeps retrying signaling', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const sockets = [], states = [], open = vi.fn(async () => { throw new Error('unreachable'); });
  class Socket {
    static OPEN = 1; readyState = 1; send = vi.fn();
    constructor() { sockets.push(this); }
    close() { this.readyState = 3; }
  }
  const signer = await createSigningIdentity({ algorithm: 'ECDSA' });
  const swarm = createWebRTCSwarm({
    config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'test' },
      webrtc: { signalingUrl: 'wss://fixture.invalid', sessionId: 'session', reconnectBaseMs: 1000, connectTimeoutMs: 30000 } } }),
    peerId: 'local', getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }), WebSocket: Socket,
    introductions: { getIdentity: () => signer, authorize: async () => true },
    introductionBootstrap: { standby: true, routes: [{ id: 'desk', open }] },
    Utils: { generateId: () => 'local', logger: { info() {}, debug() {}, warn() {}, error() {} } },
    EventBus: { emit: (name, value) => { if (name.startsWith('swarm:bootstrap')) states.push([name, value]); } } });
  const settled = count => vi.waitFor(() => expect(states.filter(([name]) => name === 'swarm:bootstrap-error')).toHaveLength(count));
  try {
    const first = swarm.init();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].onopen(); sockets[0].onmessage({ data: JSON.stringify({ type: 'joined', peerId: 'local', roomId: 'test', peers: [] }) });
    expect(await first).toBe(true);
    expect(open).not.toHaveBeenCalled(); // Signaling answered: the routes stay unused.
    sockets[0].onclose(); await settled(1);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets).toHaveLength(2); // Signaling is still retried beside the routes.
    sockets[1].onerror(new Error('refused')); await settled(2);
    expect(open).toHaveBeenCalledTimes(2);
  } finally { swarm.disconnect(); }
  await vi.advanceTimersByTimeAsync(60000);
  expect(sockets).toHaveLength(2); expect(open).toHaveBeenCalledTimes(2);
});
