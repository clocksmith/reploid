import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { publicNeighborSample } from '../../packages/reploid/src/transport/public-neighbors.js';
import limits from '../../packages/reploid/src/transport/public-mesh-policy.json' with { type: 'json' };

afterEach(() => vi.useRealTimers());
const ids = n => Array.from({ length: n }, (_, i) => 'computer-' + String(i).padStart(3, '0'));

async function fixture(members, roomId = limits.publicRoomId, getRtcConfig, extraDeps = {}) {
  const peers = [], sent = [], frames = [];
  let receive;
  class Connection {
    constructor() { peers.push(this); }
    close = vi.fn();
    createDataChannel(label) {
      if (label === 'reploid') this.channel = { label, send: vi.fn(), close: vi.fn(), readyState: 'connecting' };
      return this.channel;
    }
    async createOffer() { return { type: 'offer', sdp: 'sdp' }; }
    async createAnswer() { return { type: 'answer', sdp: 'sdp' }; }
    async setLocalDescription() {}
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async addIceCandidate() {}
  }
  const config = resolveConfig({ overrides: { mesh: { enabled: true, roomId },
    webrtc: { connectTimeoutMs: 30000, heartbeatIntervalMs: 30000, peerTimeoutMs: 600000 } } });
  const peerId = 'local-page';
  const swarm = createWebRTCSwarm({ config, peerId, getRtcConfig, getSessionId: () => 'session',
    RTCPeerConnection: Connection, signalingAdapter: {
      subscribe(callback) { receive = callback; return () => {}; },
      publish(message) { sent.push(message); return true; }
    },
    Utils: { generateId: () => peerId, logger: { info() {}, debug() {}, warn() {}, error() {} } },
    EventBus: { emit: (...args) => frames.push(args) }, ...extraDeps });
  const started = swarm.init();
  // With a negotiation limit the join handler keeps dialling as slots free, so only admission is awaited.
  const joined = receive({ type: 'joined', roomId, peerId, peers: members });
  if (!extraDeps.maxConcurrentNegotiations) await joined;
  expect(await started).toBe(true);
  const offered = () => sent.filter(message => message.type === 'offer').map(message => message.targetPeer);
  function open(id) {
    const peer = peers[offered().indexOf(id)];
    peer.channel.readyState = 'open'; peer.channel.onopen();
    return peer;
  }
  return { swarm, receive, peers, sent, frames, offered, open };
}

it('bounds a legacy roster, incoming offers, virtual relays, early ICE and concurrent on-demand lookups together', async () => {
  const f = await fixture(ids(128));
  const controls = [];
  try {
    expect(f.offered()).toHaveLength(limits.neighborTarget);
    const healthy = f.open(f.offered()[0]);
    const relay = 'relay-control';
    await f.receive({ type: 'peer-joined', peerId: relay, metadata: { transport: 'signaling-relay' } });
    const savedIce = 'pre-offer';
    await f.receive({ type: 'ice-candidate', peerId: savedIce, candidate: { candidate: 'early' } });
    // Reserve three provider dials before any of their asynchronous negotiations prepares a connection.
    const requested = ['provider-one', 'provider-two', 'provider-three'];
    const pending = requested.map(id => {
      const controller = new AbortController(); controls.push(controller);
      return f.swarm.ensurePeer(id, { signal: controller.signal });
    });
    const duplicate = f.swarm.ensurePeer(requested[0], { signal: controls[0].signal });
    await Promise.all(ids(100).map((id, i) => f.receive({ type: 'offer', peerId: 'legacy-' + id,
      offer: { type: 'offer', sdp: String(i) } })));
    for (const peerId of ids(100)) {
      await f.receive({ type: 'ice-candidate', peerId: 'ice-' + peerId, candidate: { candidate: 'ice' } });
      await f.receive({ type: 'relay-message', peerId: 'relay-' + peerId, envelope: {
        protocolVersion: 1, type: 'ping', peerId: 'relay-' + peerId, timestamp: 1, payload: {}, payloadSize: 2 } });
    }
    expect(f.swarm.getStats()).toMatchObject({ connectionSlots: limits.maxConnections, totalPeers: limits.maxConnections - 1,
      pendingIceCandidateCount: 1, neighborCandidates: limits.neighborTarget });
    expect(f.offered().filter(id => id === requested[0])).toHaveLength(1);
    expect(await f.swarm.ensurePeer('one-too-many')).toBe(false);
    expect(healthy.close).not.toHaveBeenCalled();
    expect(f.swarm.getStats().relayMessagesSent).toBe(0);
    for (const controller of controls) controller.abort();
    expect(await Promise.all([...pending, duplicate])).toEqual([false, false, false, false]);
    expect(f.swarm.getStats().connectionSlots).toBe(limits.maxConnections - requested.length);
  } finally { f.swarm.disconnect(); }
});

it('keeps redundant neighbors, rotates idle links, protects active work and repairs a failed sampled peer with a spare', async () => {
  vi.useFakeTimers();
  // Start where the rotating long links (offsets 4 and 5) lie outside the nearer ring neighbours.
  const start = 20 * limits.rotationMs;
  vi.setSystemTime(start);
  const members = ids(64), sample = publicNeighborSample('local-page', members, start);
  const f = await fixture(sample);
  try {
    const connected = new Map(f.offered().map(id => [id, f.open(id)]));
    const [right, left, , , active, idle] = f.offered();
    expect(right).not.toBe(left);
    expect(f.swarm.sendToPeer(active, 'reploid:generation-request', { requestId: 'running' })).toBe(true);
    await vi.advanceTimersByTimeAsync(limits.rotationMs);
    expect(f.sent.some(message => message.type === 'heartbeat' && message.sampleNeighbors)).toBe(true);
    const next = publicNeighborSample('local-page', members, Date.now());
    expect(next.slice(0, 4)).toEqual(sample.slice(0, 4));
    expect(next.slice(4, 6)).not.toEqual(sample.slice(4, 6));
    await f.receive({ type: 'neighbor-sample', peers: next });
    expect(connected.get(active).close).not.toHaveBeenCalled();
    expect(connected.get(idle).close).toHaveBeenCalledOnce();
    expect(connected.get(right).close).not.toHaveBeenCalled();
    expect(connected.get(left).close).not.toHaveBeenCalled();
    const alternate = 'replacement-peer';
    await f.receive({ type: 'neighbor-sample', peers: [...next.slice(0, limits.neighborTarget), alternate] });
    const unavailable = next[4];
    expect(f.offered()).not.toContain(alternate);
    await f.receive({ type: 'peer-unavailable', targetPeer: unavailable });
    await vi.waitFor(() => expect(f.offered()).toContain(alternate));
    expect(f.swarm.getStats().connectionSlots).toBeLessThanOrEqual(limits.maxConnections);
  } finally { f.swarm.disconnect(); }
});

describe('links the directory no longer lists', () => {
  const relayStats = new Map([['t', { type: 'transport', selectedCandidatePairId: 'p' }],
    ['p', { type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r' }], ['l', { candidateType: 'relay' }], ['r', { candidateType: 'host' }]]);
  const directStats = new Map([...relayStats, ['l', { candidateType: 'host' }]]);
  /** Opens every link of a full sample; `links` maps an offered position to its path and delay (null never answers). */
  async function meshOf(links) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const members = ids(limits.neighborTarget), f = await fixture(members);
    const connections = members.map((id, index) => {
      f.peers[f.offered().indexOf(id)].getStats = async () => links[index]?.path === 'relayed' ? relayStats : directStats;
      return f.open(id);
    });
    const pongs = Object.entries(links).filter(([, link]) => link.delay !== null).sort(([, a], [, b]) => a.delay - b.delay);
    let at = 0;
    for (const [index, { delay }] of pongs) {
      await vi.advanceTimersByTimeAsync(delay - at); at = delay;
      const ping = connections[index].channel.send.mock.calls.map(([data]) => JSON.parse(data)).find(frame => frame.type === 'ping');
      const payload = { ts: ping.payload.ts, received: 1 };
      connections[index].channel.onmessage({ data: JSON.stringify({ ...ping, type: 'pong', peerId: members[index], payload, payloadSize: JSON.stringify(payload).length }) });
    }
    await vi.advanceTimersByTimeAsync(limits.rotationMs);
    const closed = () => members.map((_, index) => index).filter(index => connections[index].close.mock.calls.length);
    return { ...f, members, closed };
  }
  const spare = limits.maxConnections - limits.onDemandReserve - limits.neighborTarget;

  it('keeps only the nearest direct ones, up to the slots the sample leaves over', async () => {
    const links = { 0: { path: 'relayed', delay: 1 }, 1: { path: 'direct', delay: null }, 2: { path: 'direct', delay: 90 } };
    for (let index = 3; index < 3 + spare; index += 1) links[index] = { path: 'direct', delay: 10 + index };
    const f = await meshOf(links), dropped = Object.keys(links).length;
    try {
      const next = [...f.members.slice(dropped), ...ids(200).slice(100, 100 + dropped)];
      await f.receive({ type: 'neighbor-sample', peers: next });
      expect(f.closed()).toEqual([0, 1, 2]);
      expect(f.offered()).toEqual(expect.arrayContaining(next));
      expect(f.swarm.getStats().totalPeers).toBe(limits.neighborTarget + spare);
    } finally { f.swarm.disconnect(); }
  });

  it('gives a slot to every sampled computer before keeping a near one', async () => {
    const f = await meshOf({ 0: { path: 'direct', delay: 1 }, 1: { path: 'direct', delay: 2 } });
    try {
      // Relay peers use the slots the near links would have had.
      for (let index = 0; index < spare; index += 1) await f.receive({ type: 'peer-joined', peerId: 'relay-' + index, metadata: { transport: 'signaling-relay' } });
      const next = [...f.members.slice(2), 'new-one', 'new-two'];
      await f.receive({ type: 'neighbor-sample', peers: next });
      expect(f.closed()).toEqual([0, 1]);
      expect(f.offered()).toEqual(expect.arrayContaining(['new-one', 'new-two']));
    } finally { f.swarm.disconnect(); }
  });
});

it('connects a selected provider outside the sample and keeps independent deadlines on a shared dial', async () => {
  vi.useFakeTimers();
  const f = await fixture(ids(48));
  try {
    const provider = 'selected-provider';
    const first = f.swarm.ensurePeer(provider, { timeoutMs: 20 });
    const second = f.swarm.ensurePeer(provider, { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(20);
    expect(await first).toBe(false);
    expect(f.offered().filter(id => id === provider)).toHaveLength(1);
    f.open(provider);
    expect(await second).toBe(true);
    expect(await f.swarm.ensurePeer(provider)).toBe(true);
    expect(f.swarm.getStats().totalPeers).toBe(limits.neighborTarget + 1);
  } finally { f.swarm.disconnect(); }
});

it('keeps private room membership and connection behavior intact', async () => {
  const members = ids(24), f = await fixture(members, 'private-pairing');
  try {
    expect(f.offered()).toEqual(members);
    expect(f.swarm.getStats().totalPeers).toBe(members.length);
    expect(await f.swarm.ensurePeer('outside-private-room')).toBe(false);
  } finally { f.swarm.disconnect(); }
});

it('backs off the whole sample on a local credential failure without trying each spare', async () => {
  vi.useFakeTimers();
  const failure = Object.assign(new Error('Credential issuer rate limited'), { retryAfterMs: 5000 });
  const getRtcConfig = vi.fn().mockRejectedValue(failure);
  const f = await fixture(ids(24), limits.publicRoomId, getRtcConfig);
  try {
    expect(f.swarm.getConnectionState()).toBe('retrying');
    expect(getRtcConfig).toHaveBeenCalledTimes(1);
    expect(f.peers).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.sent.filter(message => message.type === 'join')).toHaveLength(1);
    expect(getRtcConfig).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sent.filter(message => message.type === 'join')).toHaveLength(2);
  } finally { f.swarm.disconnect(); }
});

it('limits simultaneous outgoing negotiations when the transport asks for it', async () => {
  const f = await fixture(ids(10), limits.publicRoomId, undefined, { maxConcurrentNegotiations: 3 });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  await vi.waitFor(() => expect(f.offered()).toHaveLength(3));
  await settle();
  expect(f.offered()).toHaveLength(3);
  // A connected, failed or closed connection frees its slot for the next queued neighbour.
  f.peers[0].connectionState = 'connected'; f.peers[0].onconnectionstatechange();
  await vi.waitFor(() => expect(f.offered()).toHaveLength(4));
  f.peers[1].connectionState = 'failed'; f.peers[1].onconnectionstatechange();
  await vi.waitFor(() => expect(f.offered()).toHaveLength(5));
  // Repeated state changes on one connection release its slot only once.
  f.peers[0].onconnectionstatechange();
  await settle();
  expect(f.offered()).toHaveLength(5);
  f.swarm.disconnect?.();
});

it('keeps browsers unlimited when no negotiation limit is given', async () => {
  const f = await fixture(ids(10));
  await vi.waitFor(() => expect(f.offered()).toHaveLength(10));
  f.swarm.disconnect?.();
});

it.each([[false, 1], [true, 0]])('ends a silent, disconnected computer that left, unless a later sample names it (named=%s)', async (named, closed) => {
  vi.useFakeTimers();
  const f = await fixture(ids(2));
  try {
    const [first, second] = ids(2), gone = f.open(first);
    f.open(second);
    await f.receive({ type: 'peer-left', peerId: first });
    // Only some computers hear that one joined, so the sample is the only news that it came back.
    await f.receive({ type: 'neighbor-sample', peers: named ? [first, second] : [second] });
    gone.iceConnectionState = 'disconnected'; gone.oniceconnectionstatechange();
    await vi.advanceTimersByTimeAsync(5000);
    expect(gone.close).toHaveBeenCalledTimes(closed);
  } finally { f.swarm.disconnect(); }
});
