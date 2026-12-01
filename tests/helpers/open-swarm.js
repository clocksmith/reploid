// A real WebRTC swarm transport joined to one room with one connected peer, 'remote', over a fake socket and
// peer connection. `open` runs the real join, offer and answer and returns the connection's own channel.
import { expect, vi } from 'vitest';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

const quiet = { info() {}, debug() {}, warn() {}, error() {} };

export function openSwarm() {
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
    webrtc: { signalingUrl: 'wss://fixture.invalid', heartbeatIntervalMs: 60000, connectTimeoutMs: 5000 } } });
  const swarm = createWebRTCSwarm({ config, peerId: 'local', getSessionId: () => 'session',
    getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }), WebSocket: Socket, RTCPeerConnection: Connection,
    Utils: { generateId: () => 'local', logger: quiet }, EventBus: { emit() {} } });
  return { swarm, async open() {
    const pending = swarm.init(); sockets[0].onopen();
    await sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['remote'] });
    await sockets[0].receive({ type: 'answer', peerId: 'remote', answer: { type: 'answer', sdp: 'first' } });
    connections[0].channel.onopen();
    expect(await pending).toBe(true);
    return connections[0].channel;
  } };
}
