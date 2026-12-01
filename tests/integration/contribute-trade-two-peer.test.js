// @vitest-environment node
// Real two-peer Contribute -> Trade integration check:
// Live PublicSwarmServer (HTTP/WebSocket) + two real WebRTCSwarm instances + two real
// PeerGenerationMesh instances + real Ed25519 signed & countersigned receipts, with a paired
// in-memory RTCPeerConnection shim so it runs deterministically in CI without optional wrtc binaries.
import http from 'node:http';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { PublicSwarmServer } from '../../server/public-swarm-server.js';
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { createWebRTCSwarm } from '../../packages/reploid/src/transport/swarm.js';
import { createPeerGenerationMesh } from '../../packages/reploid/src/mesh/peer-generation.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { verifyReceipt } from '../../packages/reploid/src/artifacts/receipt.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';

const quiet = { info() {}, debug() {}, warn() {}, error() {} };
const MODEL = {
  id: 'ci-whole-model',
  identity: 'sha256:' + 'a'.repeat(64)
};

class OriginWebSocket extends WebSocket {
  constructor(url, protocols) {
    super(url, protocols, { headers: { origin: 'http://localhost:8000' } });
  }
}

function createPairedRtcFabric() {
  const byToken = new Map();
  let nextId = 1;

  function makeChannel(label, sendToRemote) {
    const channel = new EventTarget();
    channel.label = label;
    channel.readyState = 'connecting';
    channel.bufferedAmount = 0;
    channel.send = (data) => {
      if (channel.readyState !== 'open') throw new Error('DataChannel not open');
      sendToRemote(data);
    };
    channel.close = () => {
      if (channel.readyState === 'closed') return;
      channel.readyState = 'closed';
      channel.onclose?.();
    };
    return channel;
  }

  return function createRtcClass(peerTag) {
    const fp = Array.from(
      { length: 32 },
      (_, i) => ((peerTag.charCodeAt(i % peerTag.length) + i) & 0xff).toString(16).padStart(2, '0').toUpperCase()
    ).join(':');
    return class PairedRTCPeerConnection extends EventTarget {
      constructor() {
        super();
        this._id = `${peerTag}-${nextId++}`;
        this._channels = new Map();
        this._remoteConn = null;
        this.signalingState = 'stable';
        this.iceConnectionState = 'new';
        this.connectionState = 'new';
        this.localDescription = null;
        this.remoteDescription = null;
        byToken.set(this._id, this);
      }

      createDataChannel(label) {
        const channel = makeChannel(label, (data) => {
          const remoteChannel = this._remoteConn?._channels.get(label);
          if (remoteChannel && remoteChannel.readyState === 'open') {
            queueMicrotask(() => remoteChannel.onmessage?.({ data }));
          }
        });
        this._channels.set(label, channel);
        return channel;
      }

      async createOffer() {
        return {
          type: 'offer',
          sdp: `v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 ${fp}\r\na=x-paired-id:${this._id}\r\n`
        };
      }

      async createAnswer() {
        return {
          type: 'answer',
          sdp: `v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 ${fp}\r\na=x-paired-id:${this._id}\r\n`
        };
      }

      async setLocalDescription(description) {
        this.localDescription = description;
        if (description?.type === 'offer') this.signalingState = 'have-local-offer';
        else if (description?.type === 'answer') this.signalingState = 'stable';
      }

      async setRemoteDescription(description) {
        this.remoteDescription = description;
        if (description?.type === 'offer') this.signalingState = 'have-remote-offer';
        else if (description?.type === 'answer') this.signalingState = 'stable';
        const match = /a=x-paired-id:([^\r\n]+)/.exec(description?.sdp || '');
        if (!match) return;
        const remote = byToken.get(match[1]);
        if (!remote) return;
        this._remoteConn = remote;
        remote._remoteConn = this;

        if (description.type === 'offer') {
          for (const [label] of remote._channels) {
            if (!this._channels.has(label)) {
              const incoming = makeChannel(label, (data) => {
                const peerChan = remote._channels.get(label);
                if (peerChan && peerChan.readyState === 'open') {
                  queueMicrotask(() => peerChan.onmessage?.({ data }));
                }
              });
              this._channels.set(label, incoming);
              queueMicrotask(() => this.ondatachannel?.({ channel: incoming }));
            }
          }
        }

        if (description.type === 'answer') {
          setTimeout(() => {
            for (const conn of [this, remote]) {
              conn.iceConnectionState = 'connected';
              conn.connectionState = 'connected';
              conn.oniceconnectionstatechange?.();
              conn.onconnectionstatechange?.();
              for (const channel of conn._channels.values()) {
                if (channel.readyState !== 'open') {
                  channel.readyState = 'open';
                  channel.onopen?.();
                }
              }
            }
          }, 0);
        }
      }

      async addIceCandidate() {}

      close() {
        this.connectionState = 'closed';
        this.iceConnectionState = 'closed';
        for (const channel of this._channels.values()) channel.close();
      }
    };
  };
}

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function createEvents() {
  const listeners = new Map();
  return {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },
    emit(name, value) {
      for (const fn of listeners.get(name) || []) fn(value);
    }
  };
}

describe('Two-peer Contribute -> Trade over live PublicSwarmServer', () => {
  it('discovers a live contributor, serves a streamed answer, and settles a countersigned receipt', async () => {
    const signaling = new PublicSwarmServer({
      logger: quiet,
      bootstrap: { ...bootstrap, allowLoopbackOrigins: true }
    });
    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, socket, head) => signaling.handleUpgrade(req, socket, head));
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      signaling.close?.();
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    });

    const url = new URL(`ws://127.0.0.1:${httpServer.address().port}${bootstrap.path}`);
    url.searchParams.set('scope', 'public');
    url.searchParams.set('roomId', bootstrap.publicRoomId);
    const signalingUrl = url.href;

    const rtcFabric = createPairedRtcFabric();
    const [contributorIdentity, requesterIdentity] = await Promise.all([
      createSigningIdentity({ algorithm: 'Ed25519' }),
      createSigningIdentity({ algorithm: 'Ed25519' })
    ]);

    const contributorEvents = createEvents();
    const requesterEvents = createEvents();
    const servedPrompts = [];

    const makeTransport = (peerId, events) => () => createWebRTCSwarm({
      config: resolveConfig({
        overrides: {
          mesh: { enabled: true, roomId: bootstrap.publicRoomId },
          webrtc: {
            signalingUrl,
            broadcastRoomId: bootstrap.publicRoomId,
            heartbeatIntervalMs: 60000,
            connectTimeoutMs: 5000,
            rtcConfig: { iceServers: [] }
          }
        }
      }),
      peerId,
      getSessionId: () => peerId,
      getRoomCredentials: () => ({ roomId: bootstrap.publicRoomId, token: bootstrap.publicJoinMarker }),
      WebSocket: OriginWebSocket,
      RTCPeerConnection: rtcFabric(peerId),
      Utils: { generateId: () => `${peerId}-${crypto.randomUUID()}`, logger: quiet },
      EventBus: events
    });

    const contributorMesh = createPeerGenerationMesh({
      config: resolveConfig({
        overrides: {
          mesh: { enabled: true, executeJobs: true, roomId: bootstrap.publicRoomId, generationTimeoutMs: 5000 }
        }
      }),
      ports: {
        admitsBeforeDisclosure: true,
        instanceId: 'peer-contributor',
        modelConfig: { id: MODEL.id },
        getExecutionState: () => ({
          phase: 'ready',
          modelIdentity: MODEL.identity,
          adapterIdentities: [],
          hardware: { vendor: 'CI', description: 'Scripted contributor' }
        }),
        events: contributorEvents,
        eventBus: contributorEvents,
        utils: { generateId: () => crypto.randomUUID() },
        identity: { ensure: async () => contributorIdentity, sync: async () => {}, save: async () => {} },
        authorize: async () => true,
        async generate(messages, update) {
          servedPrompts.push(structuredClone(messages));
          update('Paris');
          return {
            model: MODEL.id,
            provider: 'doppler',
            modelIdentity: MODEL.identity,
            adapterIdentities: [],
            hardware: { vendor: 'CI', description: 'Scripted contributor' },
            content: 'Paris',
            completion: {
              schema: 'doppler.generation-completion/v1',
              promptTokenCount: 5,
              generatedTokenCount: 1,
              stopReason: 'eos-token'
            }
          };
        },
        createTransport: makeTransport('peer-contributor', contributorEvents)
      }
    });
    cleanups.push(() => contributorMesh.close());

    const requesterMesh = createPeerGenerationMesh({
      config: resolveConfig({
        overrides: {
          mesh: { enabled: true, executeJobs: false, roomId: bootstrap.publicRoomId, generationTimeoutMs: 5000 }
        }
      }),
      ports: {
        admitsBeforeDisclosure: true,
        instanceId: 'peer-requester',
        modelConfig: null,
        getExecutionState: () => ({ phase: 'idle', modelIdentity: null, adapterIdentities: [] }),
        events: requesterEvents,
        eventBus: requesterEvents,
        utils: { generateId: () => crypto.randomUUID() },
        identity: { ensure: async () => requesterIdentity, sync: async () => {}, save: async () => {} },
        authorize: async () => true,
        async generate() {
          throw new Error('requester should not run local generation');
        },
        createTransport: makeTransport('peer-requester', requesterEvents)
      }
    });
    cleanups.push(() => requesterMesh.close());

    await contributorMesh.initialize();
    await requesterMesh.initialize();

    await vi.waitFor(() => {
      expect(requesterMesh.hasAvailableProvider(MODEL.id, { modelIdentity: MODEL.identity })).toBe(true);
    }, { timeout: 5000 });

    const deltas = [];
    const result = await requesterMesh.generate(
      [{ role: 'user', content: 'Capital of France?' }],
      (chunk) => deltas.push(chunk),
      {
        modelId: MODEL.id,
        modelIdentity: MODEL.identity,
        adapterIdentities: [],
        privacy: createExecutionPolicy({
          placement: 'network-allowed',
          recipients: { kind: 'open', ids: [] }
        })
      }
    );

    expect(servedPrompts).toEqual([[{ role: 'user', content: 'Capital of France?' }]]);
    expect(deltas).toContain('Paris');
    expect(result.content).toBe('Paris');
    expect(result.executionReceipt).toBeTruthy();

    const verification = await verifyReceipt(result.executionReceipt);
    expect(verification).toEqual({ valid: true, providerValid: true, consumerValid: true });
    expect(result.executionReceipt.provider).toBe(contributorIdentity.peerId);
    expect(result.executionReceipt.consumer).toBe(requesterIdentity.peerId);
  }, 15000);
});
