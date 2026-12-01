// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

const quiet = { info() {}, debug() {}, warn() {}, error() {} };
const MAX_BYTES = 256;

function createHarness() {
  const sockets = [];
  const connections = [];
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
    signalingState = 'stable';
    iceConnectionState = 'connected';
    connectionState = 'connected';
    constructor() { super(); connections.push(this); }
    close = vi.fn();
    createDataChannel() { return this.channel; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async addIceCandidate() {}
  }
  const config = resolveConfig({
    overrides: {
      mesh: { enabled: true, roomId: 'size-test' },
      webrtc: {
        signalingUrl: 'wss://fixture.invalid',
        heartbeatIntervalMs: 60000,
        connectTimeoutMs: 5000,
        maxMessageBytes: MAX_BYTES
      }
    }
  });
  const swarm = createWebRTCSwarm({
    config,
    peerId: 'local',
    getSessionId: () => 'session',
    getRoomCredentials: () => ({ roomId: 'size-test', token: 'x'.repeat(32) }),
    WebSocket: Socket,
    RTCPeerConnection: Connection,
    Utils: { generateId: () => 'local', logger: quiet },
    EventBus: { emit() {} }
  });
  return {
    swarm,
    async openDirect() {
      const pending = swarm.init();
      sockets[0].onopen();
      await sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'size-test', peers: ['remote'] });
      await sockets[0].receive({ type: 'answer', peerId: 'remote', answer: { type: 'answer', sdp: 'first' } });
      connections[0].channel.onopen();
      expect(await pending).toBe(true);
      return { socket: sockets[0], channel: connections[0].channel };
    },
    async openRelay() {
      const pending = swarm.init();
      sockets[0].onopen();
      await sockets[0].receive({ type: 'joined', peerId: 'local', roomId: 'size-test', peers: [] });
      expect(await pending).toBe(true);
      return { socket: sockets[0] };
    }
  };
}

describe('WebRTCSwarm payload size enforcement', () => {
  it('enforces actual received payload bytes on direct channel even when payloadSize is missing or spoofed', async () => {
    const { swarm, openDirect } = createHarness();
    try {
      const { channel } = await openDirect();
      const received = [];
      swarm.onMessage('ping', (peerId, payload) => received.push([peerId, payload]));

      // Missing payloadSize with oversized payload must be rejected.
      channel.onmessage({
        data: JSON.stringify({
          protocolVersion: 1,
          type: 'ping',
          peerId: 'remote',
          timestamp: 1,
          payload: { text: 'a'.repeat(MAX_BYTES + 16) }
        })
      });

      // Spoofed tiny payloadSize with oversized payload must be rejected.
      channel.onmessage({
        data: JSON.stringify({
          protocolVersion: 1,
          type: 'ping',
          peerId: 'remote',
          timestamp: 2,
          payload: { text: 'b'.repeat(MAX_BYTES + 16) },
          payloadSize: 1
        })
      });

      // The limit counts JSON text in UTF-16 units, as every sender does: 160 two-byte characters are within it.
      channel.onmessage({
        data: JSON.stringify({
          protocolVersion: 1,
          type: 'ping',
          peerId: 'remote',
          timestamp: 3,
          payload: { text: 'é'.repeat(160) },
          payloadSize: 160
        })
      });

      // Valid payload within byte budget is delivered even if payloadSize is omitted.
      channel.onmessage({
        data: JSON.stringify({
          protocolVersion: 1,
          type: 'ping',
          peerId: 'remote',
          timestamp: 4,
          payload: { text: 'ok' }
        })
      });

      expect(received).toEqual([['remote', { text: 'é'.repeat(160) }], ['remote', { text: 'ok' }]]);
      expect(swarm.getStats().rejected).toBe(2);
    } finally {
      swarm.disconnect();
    }
  });

  it('enforces actual received payload and envelope byte limits on the signaling relay path', async () => {
    const { swarm, openRelay } = createHarness();
    try {
      const { socket } = await openRelay();
      const received = [];
      swarm.onMessage('ping', (peerId, payload) => received.push([peerId, payload]));

      // Oversized payload with missing payloadSize over relay must be rejected.
      await socket.receive({
        type: 'relay-message',
        peerId: 'relay-peer',
        envelope: {
          protocolVersion: 1,
          type: 'ping',
          peerId: 'relay-peer',
          timestamp: 1,
          payload: { text: 'x'.repeat(MAX_BYTES + 16) }
        }
      });

      // Oversized payload with spoofed payloadSize over relay must be rejected.
      await socket.receive({
        type: 'relay-message',
        peerId: 'relay-peer',
        envelope: {
          protocolVersion: 1,
          type: 'ping',
          peerId: 'relay-peer',
          timestamp: 2,
          payload: { text: 'y'.repeat(MAX_BYTES + 16) },
          payloadSize: 4
        }
      });

      // Envelope exceeding 2x MAX_BYTES over relay must be rejected before routing.
      await socket.receive({
        type: 'relay-message',
        peerId: 'relay-peer',
        envelope: {
          protocolVersion: 1,
          type: 'ping',
          peerId: 'relay-peer',
          timestamp: 3,
          payload: { text: 'z'.repeat(MAX_BYTES * 3) },
          payloadSize: 1
        }
      });

      // Valid relay payload within limit is delivered.
      await socket.receive({
        type: 'relay-message',
        peerId: 'relay-peer',
        envelope: {
          protocolVersion: 1,
          type: 'ping',
          peerId: 'relay-peer',
          timestamp: 4,
          payload: { text: 'relay-ok' }
        }
      });

      expect(received).toEqual([['relay-peer', { text: 'relay-ok' }]]);
      expect(swarm.getStats().rejected).toBe(3);
    } finally {
      swarm.disconnect();
    }
  });
});
