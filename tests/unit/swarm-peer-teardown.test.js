import { expect, it, vi } from 'vitest';
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

it('closes the peer connection even when closing one of its channels throws', async () => {
  let socket, connection;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { socket = this; }
    send() {}
    close() { this.readyState = 3; }
  }
  class Connection {
    constructor() { connection = this; }
    setConfiguration = vi.fn();
    close = vi.fn();
    createDataChannel() { return { readyState: 'open', send() {}, close() { throw new Error('channel already failed'); } }; }
    async createOffer() { return { type: 'offer', sdp: '' }; }
    async setLocalDescription() {}
  }
  const config = resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'test' },
    webrtc: { signalingUrl: 'wss://fixture.invalid', heartbeatIntervalMs: 100000, peerTimeoutMs: 100000 } } });
  const swarm = createWebRTCSwarm({ config, peerId: 'local', getSessionId: () => 'session',
    getRoomCredentials: () => ({ roomId: 'test', token: 'x'.repeat(32) }), getRtcConfig: async () => ({ iceServers: [] }),
    WebSocket: Socket, RTCPeerConnection: Connection,
    Utils: { generateId: () => 'local', logger: { info() {}, debug() {}, warn() {}, error() {} } },
    EventBus: { emit() {} } });
  const opening = swarm.init(); socket.onopen();
  await socket.onmessage({ data: JSON.stringify({ type: 'joined', peerId: 'local', roomId: 'test', peers: ['remote'] }) });
  expect(await opening).toBe(true);
  await vi.waitFor(() => expect(connection).toBeDefined());
  swarm.disconnect();
  expect(connection.close).toHaveBeenCalledOnce();
});
