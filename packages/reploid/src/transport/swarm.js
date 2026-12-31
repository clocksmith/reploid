import { fingerprint } from './sdp-fingerprint.js';
/**
 * @fileoverview WebRTC Swarm Transport
 * Peer-to-peer coordination via WebRTC with secure message validation,
 * session-scoped rooms, and exponential backoff reconnection.
 */

import { requireResolvedConfig } from '../config/index.js';
import { bootstrapIntroductions } from './introduction-bootstrap.js';
import { createPeerIntroductions } from './introductions.js';
import meshLimits from './public-mesh-policy.json' with { type: 'json' };
import { publicNeighborSample } from './public-neighbors.js';
import { createPublicPeerDials } from './public-peer-dials.js';
import { observeConnectionPath } from './connection-path.js';

const AUXILIARY_CHANNELS = Object.freeze(['reploid-custody', 'reploid-partitions',
  'reploid-partitions-input', 'reploid-partitions-control', 'reploid-jobs', 'reploid-partitions-ordered', 'reploid-training']);
/** Labels this transport admits; consumers that open auxiliary channels must use one of these. */
export const SWARM_AUXILIARY_CHANNELS = AUXILIARY_CHANNELS;
// Fresh paths: extra application channels on the same connection, each its own SCTP stream, so a frame
// sent on one is not held behind data queued on another. Numbered per connection and bounded.
const PATH_LABEL = /^reploid-path-([1-8])$/, MAX_PATHS = 8;
const pathLabel = path => `reploid-path-${path}`;
// Tiny messages after a send (send-follow-ups.js). A fixed stream number means nothing announces this channel: a peer
// that does not open it too still acknowledges its packets and drops the content.
const FOLLOW_UP_LABEL = 'reploid-follow-ups', FOLLOW_UP_STREAM = 1000;
// Marks an offer that renegotiates an open connection (an ICE restart). Discovery forwards the offer
// object unchanged; an older peer ignores any offer for a connection whose channel is open.
const RENEGOTIATION_MARKER = 'reploidRenegotiation';

import { PROTOCOL_VERSION, RTC_MESSAGE_TYPES } from './message-types.js';

// Valid message types
const MESSAGE_TYPES = new Set(RTC_MESSAGE_TYPES);
const TEXT_ENCODER = new TextEncoder();

function validateJoinedMessage(message, peerId, roomId, settled) {
  if (message.type === 'error') throw new Error(message.error || 'Signaling rejected the request');
  if (message.type === 'unavailable') throw new Error(message.reason);
  if (message.type === 'joined') {
    if (message.peerId !== peerId || message.roomId !== roomId || !Array.isArray(message.peers)
      || message.peers.some(id => typeof id !== 'string')) throw new Error('Invalid join acknowledgement');
    return true;
  }
  if (!settled && message.type !== 'welcome') throw new Error('Signaling before join acknowledgement');
  return false;
}

async function dispatchSignalingEnvelope(readMessage, { peerId, roomId, isSettled, onJoined, onMessage, onFatal, onNonFatal }) {
  let message;
  try {
    message = readMessage();
    if (validateJoinedMessage(message, peerId, roomId, isSettled())) {
      if (isSettled() || onJoined() === false) return;
    }
  } catch (error) {
    onFatal(error);
    return;
  }
  try {
    await onMessage(message);
  } catch (error) {
    if (!isSettled() || message?.type === 'joined' || message?.type === 'neighbor-sample') onFatal(error);
    else onNonFatal(message, error);
  }
}

function sendPreparedRelayFrame(remotePeerId, frame, context) {
  const startedAt = globalThis.performance?.now?.() ?? Date.now();
  const sent = context.sendSignaling({
    type: 'relay-message',
    peerId: context.peerId,
    roomId: context.roomId,
    targetPeer: remotePeerId,
    envelope: frame.envelope
  });
  if (!sent) return false;
  context.stats.messagesSent++;
  context.stats.bytesSent += frame.data.length;
  context.stats.relayMessagesSent++;
  context.stats.relayBytesSent += frame.data.length;
  context.stats.relayLastSendAt = Date.now();
  context.stats.relayLastEnqueueMs = (globalThis.performance?.now?.() ?? Date.now()) - startedAt;
  return true;
}

function sendPreparedDataFrame(remotePeerId, peer, type, payload, frame, options, context) {
  if (peer.transport === 'signaling-relay') return sendPreparedRelayFrame(remotePeerId, frame, context);
  if (peer.dataChannel?.readyState !== 'open') {
    context.logger.warn(`[WebRTCSwarm] Cannot send to ${remotePeerId}: not connected`);
    return false;
  }
  const fresh = Number.isSafeInteger(options?.path) && options.path > 0 ? peer.paths?.get(options.path) : null;
  const channel = fresh?.readyState === 'open' ? fresh : peer.dataChannel;
  if ((channel.bufferedAmount || 0) + frame.byteLength > context.maxBufferedBytes) return false;
  channel.send(frame.data);
  context.recordTraffic(peer, type, payload);
  context.stats.messagesSent++;
  context.stats.bytesSent += frame.data.length;
  return true;
}
// These ordinary discovery exchanges finish without establishing application work on the link.
// Pings remembered per connection, and how far one new measurement moves its delay (one busy moment should not decide).
const MAX_PENDING_PINGS = 4;
const LATENCY_SMOOTHING = 0.25;
const NEIGHBOR_CONTROL = new Set(['sync-request', 'sync-response', 'ping', 'pong', 'reploid:identity-challenge',
  'reploid:identity-proof', 'reploid:peer-advertisement', 'reploid:introduction-contact',
  'reploid:web-offer', 'reploid:custody-demand', 'reploid:tool-offer', 'reploid:tool-offer-ack', 'reploid:custody-offer', 'artifact-announce']);

const WebRTCSwarm = {
  metadata: {
    id: 'WebRTCSwarm',
    version: '1.0.0',
    genesis: { introduced: 'full' },
    dependencies: ['Utils', 'EventBus'],
    async: true,
    type: 'capability'
  },

  factory: (deps) => {
    const { Utils, EventBus } = deps;
    const { logger, generateId } = Utils;
    const policy = requireResolvedConfig(deps.config);
    const WebSocket = deps.WebSocket || globalThis.WebSocket;
    const RTCPeerConnection = deps.RTCPeerConnection || globalThis.RTCPeerConnection;
    const publicMesh = policy.mesh.roomId === meshLimits.publicRoomId;
    const MAX_PAYLOAD_SIZE = policy.webrtc.maxMessageBytes;
    const MAX_BACKOFF_MS = policy.webrtc.maxBackoffMs;
    const HEARTBEAT_INTERVAL = policy.webrtc.heartbeatIntervalMs;
    const PEER_TIMEOUT = policy.webrtc.peerTimeoutMs;
    const UNANSWERED_PROBE_MS = 1500;
    const MAX_PENDING_ICE_PER_PEER = policy.webrtc.maxPendingRemoteIceCandidates;
    const PENDING_ICE_TTL_MS = policy.webrtc.pendingRemoteIceTtlMs;

    // Configuration
    const CONFIG = {
      signalingServer: policy.webrtc.signalingUrl,
      reconnectBaseMs: policy.webrtc.reconnectBaseMs,
      iceServers: policy.webrtc.rtcConfig.iceServers,
      channelOptions: Object.fromEntries(Object.entries(policy.webrtc.dataChannelOptions).filter(([, value]) => value !== null))
    };

    // State
    let _peerId = null;
    let _sessionId = null;
    let _roomId = null;
    let _roomToken = null;
    let _signalingWs = null;
    let _connectionState = 'stopped'; // connecting | connected | stopping | stopped | retrying
    let _reconnectAttempt = 0;
    let _reconnectTimer = null;
    let _heartbeatTimer = null;
    let _refreshingRtc = false;
    let _manualStop = false;
    let _generation = 0;
    let introductions = null, bootstrapLifetime = null;
    let adapter = null, unsubscribeAdapter = null, adapterEpoch = 0;
    const negotiationTimers = new Map(), retiredPeerStates = new Map();
    let attemptSequence = 0;
    let _cancelConnect = null;
    let _peers = new Map(); // peerId -> { connection, dataChannel, metadata, status, lastSeen }
    // Who the directory last said is in the room, and the bounded direct reconnections to them.
    const _roomPeers = new Set(), _directRetries = new Map();
    const MAX_DIRECT_RETRIES = 5;
    // Peers whose channel opened while direct negotiations were still opening, waiting for this page's contact.
    const _unannounced = new Set();
    let _joiningRoom = false;
    const auxiliaryHandlers = new Map(), auxiliaryChannels = new WeakMap(), followUpChannels = new WeakMap();
    const retainAuxiliary = (peer, channel) => {
      let channels = auxiliaryChannels.get(peer);
      if (!channels) { channels = new Set(); auxiliaryChannels.set(peer, channels); }
      if (!AUXILIARY_CHANNELS.includes(channel.label)
        || [...channels].some(existing => existing.label === channel.label && !['closing', 'closed'].includes(existing.readyState))) {
        channel.close(); throw new Error('Unsupported or duplicate auxiliary channel');
      }
      channels.add(channel);
      channel.addEventListener('close', () => channels.delete(channel), { once: true });
      return channel;
    };
    const incomingChannel = (remotePeerId, peer, channel) => {
      if (_manualStop || _peers.get(remotePeerId) !== peer) { channel.close(); return; }
      if (channel.label === 'reploid' && !peer.dataChannel) {
        peer.dataChannel = channel; setupDataChannel(channel, remotePeerId, peer); return;
      }
      const fresh = PATH_LABEL.exec(channel.label);
      if (fresh) {
        const path = Number(fresh[1]);
        // A fresh path belongs to a connection whose own channel is already open, and is never reused.
        if (peer.dataChannel?.readyState !== 'open' || peer.paths.has(path) || peer.pathsSeen.has(path)) { channel.close(); return; }
        setupPathChannel(channel, remotePeerId, peer, path);
        return;
      }
      const handler = auxiliaryHandlers.get(channel.label);
      if (!handler) { channel.close(); return; }
      try { handler(remotePeerId, retainAuxiliary(peer, channel)); }
      catch (error) { channel.close(); logger.warn('[WebRTCSwarm] Auxiliary channel rejected:', error); }
    };
    let _messageHandlers = new Map(); // type -> handler function
    let _logicalClock = 0;
    const _pendingIceCandidates = new Map();
    let nextSampleAt = 0, spareNeighbors = [];
    const slots = () => new Set([..._peers.keys(), ..._pendingIceCandidates.keys(), ...requestedDials.keys()]);
    const canConnectPeer = (remote, neighbor = false) => {
      if (!publicMesh) return true;
      const used = slots();
      return used.has(remote) || used.size < meshLimits.maxConnections - (neighbor ? meshLimits.onDemandReserve : 0);
    };
    const requestedDials = createPublicPeerDials({
      timeoutMs: policy.webrtc.connectTimeoutMs,
      async start(remote, signal) {
        if (signal.aborted || _manualStop) return false;
        if (_peers.has(remote)) return isDirectPeer(_peers.get(remote));
        if (await introductions?.connectKnownPeer?.(remote, signal)) return true;
        if (signal.aborted || !signalingHealthy()) return false;
        await connectToPeer(remote);
        return _peers.has(remote);
      },
      cancel(remote) {
        const peer = _peers.get(remote);
        if (peer?.demandOnly && peer.status === 'connecting') removePeer(remote);
      }
    });
    const ensurePeer = (remote, options = {}) => {
      if (!publicMesh || !_peerId || _manualStop || typeof remote !== 'string' || !/^[a-z0-9][a-z0-9_-]{2,127}$/i.test(remote)
        || remote === _peerId || options.signal?.aborted) return Promise.resolve(false);
      const peer = _peers.get(remote);
      if (peer?.dataChannel?.readyState === 'open') {
        peer.keepUntil = Date.now() + meshLimits.rotationMs;
        return Promise.resolve(true);
      }
      if (!canConnectPeer(remote)) return Promise.resolve(false);
      return requestedDials.open(remote, options);
    };
    const recordTraffic = (peer, type, payload) => {
      if (!publicMesh || !peer || NEIGHBOR_CONTROL.has(type)) return;
      // Keep the route while a one-hop negotiation or directory query can still return.
      if (type === 'reploid:introduction-signal' || type === 'reploid:capability-directory') {
        const deadline = payload?.body?.deadline || Date.now() + policy.webrtc.connectTimeoutMs;
        peer.keepUntil = Math.max(peer.keepUntil, Math.min(deadline, Date.now() + policy.webrtc.connectTimeoutMs));
        return;
      }
      // Work on the main channel can be silent for an arbitrary period (for example, model load).
      // Only discovery-only links are eligible for rotation; applications own their work lifetime.
      peer.usedForWork = true;
    };

    // Bandwidth tracking
    const _stats = {
      messagesSent: 0,
      messagesReceived: 0,
      bytesSent: 0,
      bytesReceived: 0,
      startTime: Date.now(),
      rejected: 0,
      relayMessagesSent: 0,
      relayBytesSent: 0,
      relayLastSendAt: null,
      relayLastEnqueueMs: null
    };

    const setConnectionState = (state, detail = {}) => {
      _connectionState = state;
      EventBus.emit('swarm:state-change', { state: !_manualStop && [..._peers.values()].some(peer => peer.dataChannel?.readyState === 'open') ? 'connected' : state, introductionState: state, ...detail });
    };

    const reportPeerProgress = (peer, phase) => {
      if (_manualStop || _peers.get(peer.id) !== peer) return;
      peer.phase = phase; peer.updatedAt = Date.now();
      EventBus.emit('swarm:peer-progress', { peerId: peer.id, attemptId: peer.attemptId, phase });
    };
    const peerState = peer => ({
      id: peer.id, attemptId: peer.attemptId, phase: peer.phase || peer.status,
      transport: peer.transport || 'webrtc', updatedAt: peer.updatedAt || peer.lastSeen,
      authenticated: peer.authenticated === true, failure: peer.failure || null,
      iceState: peer.connection?.iceConnectionState || null,
      channelState: peer.dataChannel?.readyState || null,
      // Observed from this browser's own statistics; null until they name the path in use.
      path: peer.path || null,
      // Timed here from pings only this computer could have sent; null until one is answered.
      roundTripMs: peer.latency?.roundTripMs ?? null
    });
    const monotonicNow = () => globalThis.performance?.now?.() ?? Date.now();
    // Every version echoes the integer `ts` unread, so it carries a one-use random value: a computer cannot answer a ping
    // before receiving it, and so cannot appear closer than it is.
    const pingPeer = peer => {
      const [high, low] = globalThis.crypto.getRandomValues(new Uint32Array(2)), token = (high >>> 11) * 2 ** 32 + low || 1;
      peer.pings ||= new Map();
      peer.pings.set(token, monotonicNow());
      while (peer.pings.size > MAX_PENDING_PINGS) peer.pings.delete(peer.pings.keys().next().value);
      if (!sendToPeer(peer.id, 'ping', { ts: token })) peer.pings.delete(token);
    };
    // Re-read on every ICE change: a restart can move a connection onto or off a relay.
    const refreshPeerPath = peer => {
      const connection = peer.connection, check = peer.pathCheck = (peer.pathCheck || 0) + 1;
      void observeConnectionPath(connection).then(path => {
        if (_manualStop || _peers.get(peer.id) !== peer || peer.connection !== connection || peer.pathCheck !== check) return;
        if (!['connected', 'completed'].includes(connection.iceConnectionState) && peer.dataChannel?.readyState !== 'open') path = null;
        if ((peer.path || null) === path) return;
        peer.path = path; reportPeerProgress(peer, peer.phase);
      });
    };
    // Retain bounded diagnostics only; these records never count as live peers.
    const getPeerStates = () => [...retiredPeerStates.values(), ...[..._peers.values()].map(peerState)];
    // ICE reporting trouble is a question, so ask the computer directly. Anything it sends is an answer, however long
    // its next token takes. Silence ends the requests waiting on it; the connection stays, since ICE may still recover.
    const settlePeerProbe = peer => {
      clearTimeout(peer.probeTimer); peer.probeTimer = null;
      if (!peer.unresponsive) return;
      peer.unresponsive = false;
      EventBus.emit('swarm:peer-responsive', { peerId: peer.id, attemptId: peer.attemptId });
    };
    const askPeer = (peer, onSilence) => {
      peer.probeTimer = setTimeout(() => {
        peer.probeTimer = null;
        if (_peers.get(peer.id) === peer) onSilence();
      }, UNANSWERED_PROBE_MS);
      pingPeer(peer);
    };
    // Leaving the directory never ends a direct connection by itself, and neither does ICE trouble or silence. When all
    // three hold, a second unanswered question ends it, instead of waiting until ICE gives up. An introduced peer needs no
    // directory, a directory this page cannot reach is stale, and a connection kept for path recovery keeps its restart.
    const hasDeparted = peer => _peers.get(peer.id) === peer && peer.leftRoom === true && signalingHealthy() && !peer.exchange
      && !peer.pathRecovery && !peer.restart && peer.connection?.iceConnectionState === 'disconnected';
    const retireDeparted = peer => {
      if (peer.probeTimer || !hasDeparted(peer)) return;
      askPeer(peer, () => {
        if (!hasDeparted(peer)) return;
        logger.info(`[WebRTCSwarm] Peer ${peer.id} left the room and does not answer, removing`);
        recoverPeer(peer.id, peer);
      });
    };
    const forgetDeparture = peer => {
      if (!peer?.leftRoom) return;
      peer.leftRoom = false;
      // Only the second question depends on the departure; the first still decides whether the peer answers.
      if (peer.unresponsive) { clearTimeout(peer.probeTimer); peer.probeTimer = null; }
    };
    const probePeer = peer => {
      if (peer.unresponsive) return retireDeparted(peer);
      if (peer.probeTimer || peer.dataChannel?.readyState !== 'open' || _peers.get(peer.id) !== peer) return;
      askPeer(peer, () => {
        peer.unresponsive = true;
        EventBus.emit('swarm:peer-unresponsive', { peerId: peer.id, attemptId: peer.attemptId });
        retireDeparted(peer);
      });
    };
    const preparePeer = async (remote, exchange, neighbor = false, initiator = false) => {
      if (!canConnectPeer(remote, neighbor)) return null;
      const peer = { id: remote, attemptId: `${_peerId}:${_generation}:${++attemptSequence}`,
        authenticated: false, exchange, initiator, keepUntil: Date.now() + meshLimits.rotationMs,
        demandOnly: requestedDials.has(remote) && !neighbor, connection: null, dataChannel: null, paths: new Map(), pathsSeen: new Set(),
        pathSequence: 0, restart: null, pathRecovery: false, metadata: {}, status: 'connecting', lastSeen: Date.now() };
      retiredPeerStates.delete(remote);
      _peers.set(remote, peer);
      reportPeerProgress(peer, 'preparing');
      boundNegotiation(remote, peer);
      try {
        const rtcConfig = deps.getRtcConfig ? await deps.getRtcConfig() : deps.rtcConfig || policy.webrtc.rtcConfig;
        if (_manualStop || _peers.get(remote) !== peer || exchange && !exchange.isActive()) {
          if (_peers.get(remote) === peer) removePeer(remote);
          return null;
        }
        peer.connection = new RTCPeerConnection(rtcConfig);
        peer.rtcConfigKey = JSON.stringify(rtcConfig);
        reportPeerProgress(peer, 'negotiating');
        peer.connection.oniceconnectionstatechange = () => {
          const ice = peer.connection.iceConnectionState;
          reportPeerProgress(peer, ice === 'disconnected' ? 'interrupted'
            : peer.status === 'connected' ? 'connected' : 'negotiating');
          refreshPeerPath(peer);
          if (ice === 'disconnected') probePeer(peer);
          else if (ice === 'connected' || ice === 'completed') settlePeerProbe(peer);
        };
        return peer;
      } catch (error) {
        if (_peers.get(remote) === peer) {
          recoverPeer(remote, peer, 'failed', 'Could not prepare the peer connection.', error?.retryAfterMs);
          EventBus.emit('swarm:connection-failed', { peerId: remote, attemptId: peer.attemptId, message: peer.failure });
        }
        throw error;
      }
    };

    /**
     * Increment logical clock (Lamport timestamp)
     */
    const tick = () => ++_logicalClock;

    /**
     * Update logical clock on receive
     */
    const updateClock = (remoteClock) => {
      _logicalClock = Math.max(_logicalClock, remoteClock) + 1;
    };

    // Deeply nested input can exceed the serializer's stack; it is then over any limit.
    const textLength = value => { try { return JSON.stringify(value ?? {}).length; } catch { return Infinity; } };

    /**
     * Validate message envelope
     */
    const validateEnvelope = (envelope, frameLength) => {
      if (!envelope || typeof envelope !== 'object') {
        return { valid: false, reason: 'Invalid envelope format' };
      }
      if (envelope.protocolVersion !== PROTOCOL_VERSION) {
        return { valid: false, reason: `Protocol version mismatch: ${envelope.protocolVersion}` };
      }
      if (!MESSAGE_TYPES.has(envelope.type)) {
        return { valid: false, reason: `Unknown message type: ${envelope.type}` };
      }
      if (!envelope.peerId || typeof envelope.peerId !== 'string') {
        return { valid: false, reason: 'Missing or invalid peerId' };
      }
      if (typeof envelope.timestamp !== 'number') {
        return { valid: false, reason: 'Missing or invalid timestamp' };
      }
      if (envelope.payloadSize > MAX_PAYLOAD_SIZE) {
        return { valid: false, reason: `Payload too large: ${envelope.payloadSize}` };
      }
      // payloadSize is the sender's claim. The limit applies to the payload received, in the unit every sender
      // checks before sending (JSON text length in UTF-16 units; at most three UTF-8 bytes each), so no honest
      // frame is refused. A frame within the limit carries a payload within it.
      if (frameLength > MAX_PAYLOAD_SIZE) {
        const length = textLength(envelope.payload);
        if (length > MAX_PAYLOAD_SIZE) return { valid: false, reason: `Payload too large: ${length}` };
      }
      return { valid: true };
    };

    /**
     * Wrap message in protocol envelope
     */
    const wrapMessage = (type, payload) => {
      const payloadStr = JSON.stringify(payload || {});
      if (payloadStr.length > MAX_PAYLOAD_SIZE) {
        throw new Error(`Payload exceeds max size: ${payloadStr.length} > ${MAX_PAYLOAD_SIZE}`);
      }
      return {
        protocolVersion: PROTOCOL_VERSION,
        type,
        peerId: _peerId,
        timestamp: tick(),
        payload: payload || {},
        payloadSize: payloadStr.length
      };
    };

    /**
     * Check if swarm is enabled via URL param or localStorage
     */
    const isEnabled = () => policy.mesh.enabled;
    const getRoomCredentials = () => {
      if (typeof deps.getRoomCredentials !== 'function') throw new Error('Room credentials port is required');
      const credentials = deps.getRoomCredentials();
      if (credentials?.roomId !== policy.mesh.roomId || typeof credentials?.token !== 'string' || credentials.token.length < 32) {
        throw new Error('Room credentials do not match configured room');
      }
      return credentials;
    };

    /**
     * Initialize the swarm transport
     */
    const init = async () => {
      // Check if enabled via URL param or feature flag
      if (!isEnabled()) {
        logger.info('[WebRTCSwarm] Disabled by resolved configuration');
        return false;
      }

      _manualStop = false;
      const generation = ++_generation;

      // Generate or restore IDs
      _peerId = deps.peerId || generateId('peer');
      _sessionId = deps.getSessionId ? deps.getSessionId() : policy.webrtc.sessionId;
      if (!_sessionId) throw new Error('Explicit swarm session identity is required');

      _roomId = policy.mesh.roomId;
      if (deps.introductions) {
        const created = await createPeerIntroductions({ ...deps.introductions, transport: introductionTransport,
          identity: await deps.introductions.getIdentity(), roomId: _roomId,
          onError: error => EventBus.emit('swarm:introduction-error', { message: error.message }) });
        if (_manualStop || generation !== _generation) { created.close(); return false; }
        introductions = created;
        startHeartbeat();
        if (deps.introductionBootstrap && !deps.introductionBootstrap.standby) {
          bootstrapLifetime = new AbortController();
          try {
            await bootstrapIntroductions({ ...deps.introductionBootstrap, introductions, signal: bootstrapLifetime.signal,
              policy: deps.introductions.policy,
              isConnected: id => _peers.get(id)?.dataChannel?.readyState === 'open',
              onState: state => EventBus.emit('swarm:bootstrap-state', state) });
            if (_manualStop || generation !== _generation) return false;
            setConnectionState('connected'); return true;
          } catch (error) {
            if (_manualStop || generation !== _generation) return false;
            EventBus.emit('swarm:bootstrap-error', { message: error.message, failures: error.failures || [] });
            if (!CONFIG.signalingServer && !deps.signalingAdapter) { setConnectionState('awaiting-introduction'); return true; }
          }
        }
      }
      if (deps.signalingAdapter) return connectAdapter();
      if (!CONFIG.signalingServer && introductions) {
        setConnectionState('awaiting-introduction');
        return true;
      }
      // Legacy WebSocket admission retains its own room capability.
      const roomCredentials = getRoomCredentials();
      _roomToken = roomCredentials.token;
      logger.info(`[WebRTCSwarm] Initializing - peerId: ${_peerId}, room: ${_roomId}`);
      return connectToSignaling();
    };

    const connectAdapter = () => new Promise((resolve) => {
      if (_manualStop) return resolve(false);
      _cancelConnect?.(); unsubscribeAdapter?.();
      const generation = _generation, epoch = ++adapterEpoch;
      const current = deps.signalingAdapter;
      adapter = current;
      let settled = false, timer;
      const settle = value => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (_cancelConnect === cancel) _cancelConnect = null;
        resolve(value);
      };
      const cancel = () => settle(false);
      _cancelConnect = cancel;
      const failed = error => {
        if (_manualStop || generation !== _generation || epoch !== adapterEpoch || adapter !== current) return;
        unsubscribeAdapter?.(); unsubscribeAdapter = null; adapter = null;
        discardSignalingRoutes(); settle(false);
        EventBus.emit('swarm:signaling-unavailable', { message: error?.message || 'Introduction route unavailable' });
        scheduleReconnect(error?.retryAfterMs);
      };
      setConnectionState('connecting');
      timer = setTimeout(() => failed(new Error('Introduction adapter acknowledgement timed out')), policy.webrtc.connectTimeoutMs);
      try {
        unsubscribeAdapter = current.subscribe(message => {
          if (_manualStop || generation !== _generation || epoch !== adapterEpoch || adapter !== current) return;
          return dispatchSignalingEnvelope(() => message, {
            peerId: _peerId, roomId: _roomId, isSettled: () => settled,
            onJoined: () => { setConnectionState('connected'); _reconnectAttempt = 0; startHeartbeat(); settle(true); },
            onMessage: handleSignalingMessage, onFatal: failed,
            onNonFatal: (msg, error) => logger.warn(`[WebRTCSwarm] Ignoring adapter message error (${msg?.type || 'unknown'}):`, error)
          });
        });
        Promise.resolve(current.publish({ type: 'join', peerId: _peerId, roomId: _roomId })).catch(failed);
      } catch (error) { failed(error); }
    });

    /**
     * Connect to signaling server with retry
     */
    const connectToSignaling = () => {
      return new Promise((resolve, reject) => {
        if (!CONFIG.signalingServer) {
          reject(new Error('No signaling server configured'));
          return;
        }

        if (_manualStop) return resolve(false);
        _cancelConnect?.();
        if (_signalingWs) { const old = _signalingWs; _signalingWs = null; old.close(); }

        setConnectionState('connecting');
        if (_manualStop) return resolve(false);
        logger.info(`[WebRTCSwarm] Connecting to ${CONFIG.signalingServer}`);

        try {
          const signalingWs = new WebSocket(CONFIG.signalingServer);
          _signalingWs = signalingWs;

          let settled = false;
          let joinTimer;
          const settle = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(joinTimer);
            if (_cancelConnect === cancel) _cancelConnect = null;
            resolve(value);
          };
          const cancel = () => settle(false);
          _cancelConnect = cancel;
          const fail = (error) => {
            if (_signalingWs !== signalingWs) return settle(false);
            logger.warn('[WebRTCSwarm] Signaling failed:', error);
            _signalingWs = null;
            settle(false);
            discardSignalingRoutes();
            signalingWs.close();
            if (!_manualStop) scheduleReconnect(error?.retryAfterMs);
          };
          joinTimer = setTimeout(() => fail(new Error('Signaling join acknowledgement timed out')), policy.webrtc.connectTimeoutMs);

          signalingWs.onopen = () => {
            if (_signalingWs !== signalingWs) {
              signalingWs.close();
              settle(false);
              return;
            }
            if (_manualStop) { signalingWs.close(); settle(false); return; }
            // An open socket is not proof of namespace admission.
            sendSignaling({ type: 'join', peerId: _peerId, roomId: _roomId, token: _roomToken, metadata: { capabilities: [] } });
          };

          signalingWs.onmessage = (event) => {
            if (_signalingWs !== signalingWs || _manualStop) return;
            return dispatchSignalingEnvelope(() => JSON.parse(event.data), {
              peerId: _peerId, roomId: _roomId, isSettled: () => settled,
              onJoined: () => {
                setConnectionState('connected');
                if (_manualStop || _signalingWs !== signalingWs) { settle(false); return false; }
                _reconnectAttempt = 0; clearTimeout(_reconnectTimer); _reconnectTimer = null; startHeartbeat(); settle(true);
              },
              onMessage: handleSignalingMessage, onFatal: fail,
              onNonFatal: (msg, e) => logger.warn(`[WebRTCSwarm] Ignoring signaling error (${msg?.type || 'unknown'}):`, e)
            });
          };

          signalingWs.onerror = (error) => {
            if (_signalingWs !== signalingWs) {
              settle(false);
              return;
            }
            fail(error);
          };

          signalingWs.onclose = () => {
            if (_signalingWs !== signalingWs) {
              settle(false);
              return;
            }
            logger.warn('[WebRTCSwarm] Disconnected from signaling server');
            _signalingWs = null;
            discardSignalingRoutes();

            if (_manualStop) {
              setConnectionState('stopped');
              settle(false);
              return;
            }

            settle(false);
            scheduleReconnect();
          };
        } catch (e) {
          logger.error('[WebRTCSwarm] Failed to create WebSocket:', e);
          setConnectionState('stopped');
          if (!_manualStop) scheduleReconnect();
          reject(e);
        }
      });
    };

    // Known computers a host keeps for when the signaling server cannot be reached. One round at a time, beside the retries.
    let reopening = null;
    const reopenKnownRoutes = () => {
      if (!deps.introductionBootstrap?.standby || !introductions || reopening) return;
      const { signal } = bootstrapLifetime ??= new AbortController();
      reopening = bootstrapIntroductions({ ...deps.introductionBootstrap, every: true, introductions, signal,
        policy: deps.introductions.policy, isConnected: id => _peers.get(id)?.dataChannel?.readyState === 'open',
        onState: state => EventBus.emit('swarm:bootstrap-state', state) })
        .catch(error => { if (!signal.aborted) EventBus.emit('swarm:bootstrap-error', { message: error.message, failures: error.failures || [] }); })
        .finally(() => { reopening = null; });
    };

    /**
     * Schedule reconnection with exponential backoff
     */
    const scheduleReconnect = (retryAfterMs = 0) => {
      if (_manualStop || _reconnectTimer) return;
      reopenKnownRoutes();

      _reconnectAttempt++;
      const exponentialBackoff = Math.min(
        CONFIG.reconnectBaseMs * Math.pow(2, _reconnectAttempt - 1),
        MAX_BACKOFF_MS
      );
      // Trusted host failures can carry an issuer's retry deadline. A successful
      // discovery join must not turn a rate-limited credential port into a loop.
      const backoff = Math.max(exponentialBackoff, Number.isFinite(retryAfterMs)
        ? Math.min(Math.max(retryAfterMs, 0), 2147483647) : 0);

      logger.info(`[WebRTCSwarm] Reconnecting in ${backoff}ms (attempt ${_reconnectAttempt})`);
      setConnectionState('retrying', { attempt: _reconnectAttempt });

      _reconnectTimer = setTimeout(() => {
        _reconnectTimer = null;
        if (_manualStop) return;
        (deps.signalingAdapter ? connectAdapter() : connectToSignaling()).catch(e => {
          logger.error('[WebRTCSwarm] Reconnect failed:', e);
        });
      }, backoff);
    };

    /**
     * Send message to signaling server
     */
    const sendSignaling = (message) => {
      if (adapter) {
        try {
          const result = adapter.publish(structuredClone(message));
          Promise.resolve(result).catch(error => EventBus.emit('swarm:signaling-error', { message: error.message }));
          return result !== false;
        } catch { return false; }
      }
      if (!_signalingWs || _signalingWs.readyState !== WebSocket.OPEN) {
        logger.warn('[WebRTCSwarm] Cannot send signaling: not connected');
        return false;
      }
      try {
        _signalingWs.send(JSON.stringify(message));
        return true;
      } catch (e) {
        logger.error('[WebRTCSwarm] Failed to send signaling:', e);
        return false;
      }
    };

    /**
     * Handle incoming signaling messages
     */
    const applyPublicSample = async members => {
      // Only some computers hear that one joined, so a sample can be the first news that it is back.
      for (const id of members) forgetDeparture(_peers.get(id));
      const peers = members.length > meshLimits.sampleLimit ? publicNeighborSample(_peerId, members) : members;
      const preferred = peers.slice(0, meshLimits.neighborTarget);
      spareNeighbors = peers.slice(meshLimits.neighborTarget, meshLimits.sampleLimit);
      _roomPeers.clear();
      for (const id of preferred) if (id !== _peerId) _roomPeers.add(id);
      for (const id of _directRetries.keys()) if (!_roomPeers.has(id)) cancelDirectRetries(id);
      // Steady peers replace idle obsolete links after their dwell time. Never rotate an auxiliary channel,
      // an active negotiation, or a link handed to application work, even when this prevents a new dial.
      const now = Date.now();
      const idle = [..._peers].filter(([id, peer]) => !_roomPeers.has(id) && !requestedDials.has(id)
        && isDirectPeer(peer) && peer.status === 'connected' && !peer.usedForWork && peer.keepUntil <= now
        && !auxiliaryChannels.get(peer)?.size && !peer.paths.size && !peer.restart && !peer.dataChannel.bufferedAmount);
      // The nearest direct ones stay while neighbor slots are left over once every sampled computer has one. They never
      // displace a sampled computer, so being near cannot let anyone crowd out the links the directory chose.
      const spoken = new Set([...slots(), ..._roomPeers]).size - idle.length;
      const near = idle.filter(([, peer]) => peer.path === 'direct' && peer.latency)
        .sort(([, left], [, right]) => left.latency.roundTripMs - right.latency.roundTripMs)
        .slice(0, Math.max(0, meshLimits.maxConnections - meshLimits.onDemandReserve - spoken));
      const kept = new Set(near.map(([id]) => id));
      // Dials still opening hold a slot too, so they count; otherwise a sampled computer could wait behind an idle link.
      const crowded = () => new Set([...slots(), ..._roomPeers]).size > meshLimits.neighborTarget;
      for (const [id] of idle) if (!kept.has(id) && crowded()) removePeer(id);
      for (const id of _roomPeers) {
        if (_manualStop || _directRetries.get(id)?.timer) continue;
        // A local RTC preparation error belongs to the signaling retry lifecycle (including the issuer's deadline).
        await connectToPeer(id, null, true);
      }
    };

    const replaceNeighbor = id => {
      if (!publicMesh || !_roomPeers.has(id) || !spareNeighbors.length || !signalingHealthy()) return false;
      _roomPeers.delete(id); cancelDirectRetries(id);
      const replacement = spareNeighbors.shift();
      _roomPeers.add(replacement);
      void connectToPeer(replacement, null, true).catch(error => logger.warn('[WebRTCSwarm] Replacement offer failed:', error));
      return true;
    };

    const handleSignalingMessage = async (message) => {
      const { type } = message;
      if (['offer', 'answer', 'ice-candidate'].includes(type) && _peers.get(message.peerId)?.exchange) return;

      switch (type) {
        case 'welcome':
          logger.debug('[WebRTCSwarm] Received welcome from signaling server');
          break;

        case 'joined':
          logger.info(`[WebRTCSwarm] Joined room ${message.roomId}, existing peers: ${message.peers?.length || 0}`);
          _roomPeers.clear(); cancelDirectRetries();
          if (publicMesh) {
            nextSampleAt = Date.now() + meshLimits.refreshMs;
            await applyPublicSample(message.peers);
            break;
          }
          for (const remotePeerId of (message.peers || [])) _roomPeers.add(remotePeerId);
          // Connect to existing peers. Their negotiations count as opening until each has started.
          _joiningRoom = true;
          try {
            for (const remotePeerId of (message.peers || [])) {
              if (_manualStop) return;
              await connectToPeer(remotePeerId);
            }
          } finally { _joiningRoom = false; }
          announceContact();
          break;

        case 'neighbor-sample':
          if (publicMesh && Array.isArray(message.peers) && message.peers.length <= meshLimits.sampleLimit
            && message.peers.every(id => typeof id === 'string')) await applyPublicSample(message.peers);
          break;

        case 'peer-unavailable':
          if (publicMesh) {
            const id = message.targetPeer, peer = _peers.get(id);
            if (peer?.status === 'connecting' && !peer.exchange) {
              removePeer(id);
              requestedDials.settle(id, false); replaceNeighbor(id);
            }
          }
          break;

        case 'peer-joined':
          logger.info(`[WebRTCSwarm] Peer joined: ${message.peerId}`);
          // A peer that joins offers to the room itself, so any pending reconnection to it gives way.
          if (!publicMesh || _roomPeers.size < meshLimits.neighborTarget) _roomPeers.add(message.peerId);
          cancelDirectRetries(message.peerId);
          forgetDeparture(_peers.get(message.peerId));
          if (message.metadata?.transport === 'signaling-relay') {
            registerRelayPeer(message.peerId, message.metadata);
          }
          EventBus.emit('swarm:peer-joined', { peerId: message.peerId });
          break;

        case 'peer-left':
          logger.info(`[WebRTCSwarm] Peer left: ${message.peerId}`);
          spareNeighbors = spareNeighbors.filter(id => id !== message.peerId);
          replaceNeighbor(message.peerId);
          _roomPeers.delete(message.peerId); cancelDirectRetries(message.peerId);
          // Directory presence does not determine direct channel liveness.
          if (_peers.get(message.peerId)?.transport === 'signaling-relay') {
            removePeer(message.peerId);
            EventBus.emit('swarm:peer-left', { peerId: message.peerId });
          } else {
            // A negotiation that never opened cannot finish once its peer has left the directory. End it now,
            // with no recovery: nothing failed here, and waiting for ICE to give up would only end in a rejoin.
            const pending = _peers.get(message.peerId);
            if (pending && !pending.exchange && pending.dataChannel?.readyState !== 'open') removePeer(message.peerId);
            else if (pending) {
              pending.leftRoom = true;
              if (pending.connection?.iceConnectionState === 'disconnected') probePeer(pending);
            }
          }
          break;

        case 'offer':
          await handleOffer(message.peerId, message.offer);
          break;

        case 'answer':
          await handleAnswer(message.peerId, message.answer);
          break;

        case 'ice-candidate':
          await handleIceCandidate(message.peerId, message.candidate);
          break;

        case 'relay-message':
          // A direct peer speaks only on its own authenticated channel, including while that channel is closing.
          if (isDirectPeer(_peers.get(message.peerId))) return;
          if (!_peers.has(message.peerId)) {
            if (!registerRelayPeer(message.peerId, { transport: 'signaling-relay' })) return;
          }
          handlePeerEnvelope(message.peerId, message.envelope);
          break;

        case 'error':
          logger.error('[WebRTCSwarm] Signaling error:', message.error);
          break;

        default:
          logger.debug(`[WebRTCSwarm] Unknown signaling message: ${type}`);
      }
    };

    const boundNegotiation = (remote, peer) => {
      clearTimeout(negotiationTimers.get(remote));
      negotiationTimers.set(remote, setTimeout(() => {
        negotiationTimers.delete(remote);
        if (_peers.get(remote) === peer && peer.dataChannel?.readyState !== 'open') {
          recoverPeer(remote, peer, 'failed', 'Peer connection timed out; check the invitation and network.');
          EventBus.emit('swarm:connection-failed', { peerId: remote, attemptId: peer.attemptId, message: peer.failure });
        }
      }, policy.webrtc.connectTimeoutMs));
    };
    const sendPeerSignal = (peer, message) => {
      if (peer.exchange) return peer.exchange.publish(message);
      return sendSignaling(message);
    };

    /**
     * Connect to a remote peer
     */
    // Outgoing negotiations at once. Native @roamhq/wrtc on macOS deadlocked its process with about eight
    // simultaneous negotiations (2026-12-03); browsers keep no limit. A slot frees when the connection
    // connects, fails or closes, or after NEGOTIATION_SLOT_MS.
    const negotiationLimit = Number.isSafeInteger(deps.maxConcurrentNegotiations) && deps.maxConcurrentNegotiations > 0
      ? deps.maxConcurrentNegotiations : Infinity;
    const NEGOTIATION_SLOT_MS = 15000;
    let negotiationsOpen = 0;
    const negotiationWaiters = [];
    const acquireNegotiation = async () => {
      if (negotiationsOpen < negotiationLimit) negotiationsOpen += 1;
      else await new Promise(resolve => negotiationWaiters.push(resolve));
      let released = false;
      const timer = setTimeout(() => release(), NEGOTIATION_SLOT_MS);
      const release = () => {
        if (released) return;
        released = true; clearTimeout(timer);
        const next = negotiationWaiters.shift();
        if (next) next(); else negotiationsOpen -= 1;
      };
      return release;
    };

    const connectToPeer = async (remotePeerId, exchange = null, neighbor = false) => {
      if (_manualStop) return;
      if (negotiationLimit !== Infinity && !_peers.has(remotePeerId)) {
        const release = await acquireNegotiation();
        try { return await connectToPeerNow(remotePeerId, exchange, neighbor, release); }
        catch (error) { release(); throw error; }
      }
      return connectToPeerNow(remotePeerId, exchange, neighbor, () => {});
    };

    const connectToPeerNow = async (remotePeerId, exchange, neighbor, releaseNegotiation) => {
      if (_manualStop) return releaseNegotiation();
      // Skip if already connected or connecting
      const existingPeer = _peers.get(remotePeerId);
      if (existingPeer) {
        if (existingPeer.exchange && !exchange) return;
        if (existingPeer.status === 'connected' || existingPeer.status === 'connecting'
          && existingPeer.exchange?.attemptId === exchange?.attemptId) {
          logger.debug(`[WebRTCSwarm] Already connected to ${remotePeerId}, skipping`);
          return releaseNegotiation();
        }
        // Close stale connection before reconnecting
        logger.info(`[WebRTCSwarm] Closing stale connection to ${remotePeerId}`);
        removePeer(remotePeerId, Boolean(exchange));
      }

      logger.info(`[WebRTCSwarm] Connecting to peer: ${remotePeerId}`);

      const peer = await preparePeer(remotePeerId, exchange, neighbor, true);
      if (!peer) return releaseNegotiation();
      const connection = peer.connection;
      let dataChannel;
      try { dataChannel = connection.createDataChannel('reploid', CONFIG.channelOptions); }
      catch (error) { removePeer(remotePeerId); throw error; }
      peer.dataChannel = dataChannel;

      connection.ondatachannel = event => incomingChannel(remotePeerId, peer, event.channel);

      // ICE candidate handler
      connection.onicecandidate = (event) => {
        if (event.candidate && !_manualStop && _peers.get(remotePeerId) === peer) {
          Promise.resolve(sendPeerSignal(peer, {
            type: 'ice-candidate',
            peerId: _peerId,
            targetPeer: remotePeerId,
            candidate: event.candidate.toJSON?.() || event.candidate
          })).catch(error => logger.warn('[WebRTCSwarm] Candidate publication failed:', error));
        }
      };

      // Connection state monitoring
      connection.onconnectionstatechange = () => {
        if (['connected', 'failed', 'closed'].includes(connection.connectionState)) releaseNegotiation();
        if (_peers.get(remotePeerId) !== peer) return;
        reportPeerProgress(peer, connection.connectionState === 'disconnected' ? 'interrupted' : peer.status);
        logger.debug(`[WebRTCSwarm] Connection state with ${remotePeerId}: ${connection.connectionState}`);
        // ICE disconnected can recover. The existing heartbeat deadline bounds
        // liveness; do not destroy open custody/partition channels prematurely.
        if (connection.connectionState === 'failed' && holdForRestart(remotePeerId, peer)) return;
        if (connection.connectionState === 'failed' || connection.connectionState === 'closed') {
          recoverPeer(remotePeerId, peer, connection.connectionState === 'failed' ? 'failed' : 'disconnected');
        }
      };

      // Data channel handlers
      setupDataChannel(dataChannel, remotePeerId, peer);

      // Create and send offer
      const offer = await connection.createOffer();
      if (_manualStop || _peers.get(remotePeerId) !== peer) return;
      await connection.setLocalDescription(offer);
      if (_manualStop || _peers.get(remotePeerId) !== peer) return;

      reportPeerProgress(peer, 'awaiting-answer');
      await sendPeerSignal(peer, {
        type: 'offer',
        peerId: _peerId,
        targetPeer: remotePeerId,
        offer: publicMesh && neighbor ? { type: offer.type, sdp: offer.sdp, reploidPublicNeighbor: 1 } : offer
      });
    };

    /**
     * Handle incoming WebRTC offer
     */
    const handleOffer = async (remotePeerId, offer, exchange = null) => {
      if (_manualStop) return;
      // A renegotiation of an open connection never replaces it; it is answered on that connection or ignored.
      if (offer?.[RENEGOTIATION_MARKER] === 1) { if (!exchange) await handleRenegotiation(remotePeerId, offer); return; }
      if (_peers.get(remotePeerId)?.dataChannel?.readyState === 'open') return;
      // Crossing offers on a reconnection: the lower peer ID keeps its own and the other side accepts it.
      const pendingOffer = _peers.get(remotePeerId);
      if (!exchange && !pendingOffer?.exchange && _peerId < remotePeerId
        && (pendingOffer?.connection?.signalingState === 'have-local-offer' || publicMesh && pendingOffer?.initiator)) return;
      if (_peers.has(remotePeerId)) removePeer(remotePeerId, Boolean(exchange));
      logger.info(`[WebRTCSwarm] Received offer from: ${remotePeerId}`);

      const peer = await preparePeer(remotePeerId, exchange, publicMesh && offer?.reploidPublicNeighbor === 1);
      if (!peer) return;
      const connection = peer.connection;

      // ICE candidate handler
      connection.onicecandidate = (event) => {
        if (event.candidate && !_manualStop && _peers.get(remotePeerId) === peer) {
          Promise.resolve(sendPeerSignal(peer, {
            type: 'ice-candidate',
            peerId: _peerId,
            targetPeer: remotePeerId,
            candidate: event.candidate.toJSON?.() || event.candidate
          })).catch(error => logger.warn('[WebRTCSwarm] Candidate publication failed:', error));
        }
      };

      // Wait for incoming data channel
      connection.ondatachannel = (event) => {
        incomingChannel(remotePeerId, peer, event.channel);
      };
      connection.onconnectionstatechange = () => {
        if (_peers.get(remotePeerId) !== peer) return;
        reportPeerProgress(peer, connection.connectionState === 'disconnected' ? 'interrupted' : peer.status);
        // Preserve transient ICE recovery under the same heartbeat deadline as
        // outgoing connections. Terminal states still retire the peer now.
        if (connection.connectionState === 'failed' && holdForRestart(remotePeerId, peer)) return;
        if (connection.connectionState === 'failed' || connection.connectionState === 'closed') {
          recoverPeer(remotePeerId, peer, connection.connectionState === 'failed' ? 'failed' : 'disconnected');
        }
      };

      // Set remote description and create answer
      await connection.setRemoteDescription(offer);
      if (_manualStop || _peers.get(remotePeerId) !== peer) return;
      await flushPendingIceCandidates(remotePeerId, connection);
      const answer = await connection.createAnswer();
      if (_manualStop || _peers.get(remotePeerId) !== peer) return;
      await connection.setLocalDescription(answer);
      if (_manualStop || _peers.get(remotePeerId) !== peer) return;

      await sendPeerSignal(peer, {
        type: 'answer',
        peerId: _peerId,
        targetPeer: remotePeerId,
        answer
      });
    };

    // A peer's identity is bound to its certificate, which a restart of an open connection never changes. A description
    // that names another one, or none that can be read, is not from that peer, and applying it would make this side
    // report the wrong certificate.
    const keepsCertificate = (peer, description) => {
      const named = fingerprint(description);
      return named !== null && named === fingerprint(peer.connection.remoteDescription);
    };

    /**
     * Handle incoming WebRTC answer
     */
    const handleAnswer = async (remotePeerId, answer) => {
      const peer = _peers.get(remotePeerId);
      // An answer to an offer this side already withdrew is stale, not a signaling failure.
      if (peer?.connection?.signalingState && peer.connection.signalingState !== 'have-local-offer') return;
      if (peer?.dataChannel?.readyState === 'open' && !keepsCertificate(peer, answer)) return;
      if (peer?.connection) {
        await peer.connection.setRemoteDescription(answer);
        await flushPendingIceCandidates(remotePeerId, peer.connection);
        reportPeerProgress(peer, peer.status === 'connected' ? 'connected' : 'opening-channel');
        if (peer.restart && _peers.get(remotePeerId) === peer) { peer.restart.answered = true; peer.restart.check(); }
      }
    };

    // ICE restart of an open connection, through an offer/answer exchange over discovery. The connection,
    // its certificates, its channels and their SCTP association are kept; only the network path is found
    // again. Bounded by `timeoutMs`; resolves true once the new answer is applied and ICE is connected.
    const beginRestart = (remotePeerId, peer, timeoutMs) => {
      if (peer.restart) return peer.restart;
      const connection = peer.connection;
      let finish;
      const state = { answered: false, promise: new Promise(resolve => { finish = resolve; }), timer: null, check: () => {} };
      const settle = ok => {
        if (state.done) return;
        state.done = true; clearTimeout(state.timer);
        connection.removeEventListener?.('iceconnectionstatechange', state.check);
        if (peer.restart === state) peer.restart = null;
        if (_peers.get(remotePeerId) === peer) {
          EventBus.emit('swarm:peer-path', { peerId: remotePeerId, attemptId: peer.attemptId, kind: 'ice-restart', ok });
          // A connection that failed was kept only for this restart.
          if (!ok && connection.connectionState === 'failed') recoverPeer(remotePeerId, peer, 'failed');
        }
        finish(ok);
      };
      state.check = () => {
        if (_manualStop || _peers.get(remotePeerId) !== peer || ['closed'].includes(connection.signalingState)) return settle(false);
        if (state.answered && ['connected', 'completed'].includes(connection.iceConnectionState)) settle(true);
      };
      state.settle = settle;
      state.timer = setTimeout(() => settle(false), Math.min(Math.max(timeoutMs, 1), policy.webrtc.connectTimeoutMs));
      connection.addEventListener?.('iceconnectionstatechange', state.check);
      peer.restart = state;
      return state;
    };
    const restartPeerIce = async (remotePeerId, timeoutMs = policy.webrtc.connectTimeoutMs) => {
      const peer = _peers.get(remotePeerId);
      // Introduced connections negotiate over their own exchange, which has ended once they open.
      if (_manualStop || !isDirectPeer(peer) || peer.exchange || !peer.connection || peer.connection.signalingState === 'closed') return false;
      if (peer.restart) return peer.restart.promise;
      if (peer.connection.signalingState !== 'stable') return false;
      const connection = peer.connection, state = beginRestart(remotePeerId, peer, timeoutMs);
      try {
        try { connection.restartIce?.(); } catch { /* createOffer below still asks for new ICE credentials. */ }
        const offer = await connection.createOffer({ iceRestart: true });
        if (state.done || _peers.get(remotePeerId) !== peer) return state.promise;
        await connection.setLocalDescription(offer);
        if (state.done || _peers.get(remotePeerId) !== peer) return state.promise;
        const sent = await sendPeerSignal(peer, { type: 'offer', peerId: _peerId, targetPeer: remotePeerId,
          offer: { type: offer.type, sdp: offer.sdp, [RENEGOTIATION_MARKER]: 1 } });
        if (sent === false) state.settle(false);
      } catch (error) {
        logger.warn('[WebRTCSwarm] ICE restart failed:', error);
        state.settle(false);
      }
      return state.promise;
    };
    // A connection that a peer asked to keep for path recovery tries one ICE restart before it is retired.
    const holdForRestart = (remotePeerId, peer) => {
      if (!peer.pathRecovery || _peers.get(remotePeerId) !== peer) return false;
      if (!peer.restart) void restartPeerIce(remotePeerId);
      return !!peer.restart;
    };
    const handleRenegotiation = async (remotePeerId, offer) => {
      const peer = _peers.get(remotePeerId);
      if (!isDirectPeer(peer) || peer.exchange || !peer.connection || peer.dataChannel?.readyState !== 'open'
        || typeof offer.sdp !== 'string' || offer.type !== 'offer') return;
      const connection = peer.connection;
      if (!keepsCertificate(peer, offer)) return;
      try {
        if (connection.signalingState === 'have-local-offer') {
          // Both sides restarted at once: the lower peer ID keeps its own offer and the other accepts it.
          if (_peerId < remotePeerId) return;
          await connection.setLocalDescription({ type: 'rollback' });
        }
        if (connection.signalingState !== 'stable' || _peers.get(remotePeerId) !== peer) return;
        const state = beginRestart(remotePeerId, peer, policy.webrtc.connectTimeoutMs);
        await connection.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        await flushPendingIceCandidates(remotePeerId, connection);
        const answer = await connection.createAnswer();
        if (_peers.get(remotePeerId) !== peer) return;
        await connection.setLocalDescription(answer);
        if (_peers.get(remotePeerId) !== peer) return;
        state.answered = true;
        await sendPeerSignal(peer, { type: 'answer', peerId: _peerId, targetPeer: remotePeerId, answer });
        state.check();
      } catch (error) {
        logger.warn('[WebRTCSwarm] Renegotiation offer rejected:', error);
        peer.restart?.settle(false);
      }
    };

    const queuePendingIceCandidate = (remotePeerId, candidate) => {
      if (!canConnectPeer(remotePeerId)) return;
      const now = Date.now();
      const pending = (_pendingIceCandidates.get(remotePeerId) || [])
        .filter((entry) => now - entry.receivedAt <= PENDING_ICE_TTL_MS);
      pending.push({ candidate, receivedAt: now });
      _pendingIceCandidates.set(remotePeerId, pending.slice(-MAX_PENDING_ICE_PER_PEER));
    };

    const flushPendingIceCandidates = async (remotePeerId, connection) => {
      const pending = _pendingIceCandidates.get(remotePeerId) || [];
      _pendingIceCandidates.delete(remotePeerId);
      for (const entry of pending) {
        if (Date.now() - entry.receivedAt > PENDING_ICE_TTL_MS) continue;
        await connection.addIceCandidate(entry.candidate);
      }
    };

    /**
     * Handle incoming ICE candidate
     */
    const handleIceCandidate = async (remotePeerId, candidate) => {
      const peer = _peers.get(remotePeerId);
      if (!candidate) return;
      if (!peer?.connection || !peer.connection.remoteDescription) {
        queuePendingIceCandidate(remotePeerId, candidate);
        return;
      }
      try {
        await peer.connection.addIceCandidate(candidate);
      } catch (e) {
        logger.error(`[WebRTCSwarm] Failed to add ICE candidate for ${remotePeerId}:`, e);
      }
    };

    /**
     * Setup data channel handlers
     */
    const setupDataChannel = (dataChannel, remotePeerId, peer) => {
      dataChannel.onopen = () => {
        if (_manualStop || _peers.get(remotePeerId) !== peer) { dataChannel.close(); return; }
        logger.info(`[WebRTCSwarm] Data channel opened with ${remotePeerId}`);
        peer.status = 'connected';
        peer.connectedAt = Date.now();
        requestedDials.settle(remotePeerId, true);
        reportPeerProgress(peer, 'connected');
        refreshPeerPath(peer);
        clearTimeout(negotiationTimers.get(remotePeerId)); negotiationTimers.delete(remotePeerId);
        cancelDirectRetries(remotePeerId);
        introductions?.settled(remotePeerId);
        startHeartbeat();
        if (!_signalingWs && !adapter) setConnectionState('connected');
        announceContact(remotePeerId);
        EventBus.emit('swarm:peer-connected', { peerId: remotePeerId });

        // Request initial sync
        sendToPeer(remotePeerId, 'sync-request', {});
        // Measured now, so the first request can already prefer a close computer.
        pingPeer(peer);
      };

      dataChannel.onmessage = (event) => {
        if (_manualStop || _peers.get(remotePeerId) !== peer) return;
        handlePeerMessage(remotePeerId, event.data);
      };

      dataChannel.onerror = (error) => {
        logger.error(`[WebRTCSwarm] Data channel error with ${remotePeerId}:`, error);
      };

      dataChannel.onclose = () => {
        if (_peers.get(remotePeerId) !== peer) return;
        logger.info(`[WebRTCSwarm] Data channel closed with ${remotePeerId}`);
        recoverPeer(remotePeerId, peer);
      };
    };

    // A fresh path carries the same envelopes as the connection's own channel and is read the same way;
    // closing it ends only that path, never the connection.
    const setupPathChannel = (channel, remotePeerId, peer, path) => {
      peer.paths.set(path, channel); peer.pathsSeen.add(path);
      channel.onmessage = event => {
        if (_manualStop || _peers.get(remotePeerId) !== peer || peer.paths.get(path) !== channel) return;
        handlePeerMessage(remotePeerId, event.data, path);
      };
      channel.onerror = () => {};
      channel.onclose = () => { if (peer.paths.get(path) === channel) peer.paths.delete(path); };
    };
    // Opens the next fresh path to a connected peer; resolves with its number once open, or null.
    const openFreshPath = (remotePeerId, { timeoutMs = policy.webrtc.connectTimeoutMs } = {}) => {
      const peer = _peers.get(remotePeerId);
      if (_manualStop || !isDirectPeer(peer) || !peer.connection || peer.dataChannel?.readyState !== 'open'
        || peer.pathSequence >= MAX_PATHS) return Promise.resolve(null);
      const path = ++peer.pathSequence;
      let channel;
      try { channel = peer.connection.createDataChannel(pathLabel(path), CONFIG.channelOptions); }
      catch { return Promise.resolve(null); }
      setupPathChannel(channel, remotePeerId, peer, path);
      return new Promise(resolve => {
        let timer = null;
        let done = false;
        const finish = value => {
          if (done) return;
          done = true; clearTimeout(timer);
          channel.onopen = null;
          channel.onclose = () => { if (peer.paths.get(path) === channel) peer.paths.delete(path); };
          if (value === null) { if (peer.paths.get(path) === channel) peer.paths.delete(path); try { channel.close(); } catch { /* already closed */ } }
          else EventBus.emit('swarm:peer-path', { peerId: remotePeerId, attemptId: peer.attemptId, kind: 'fresh-channel', path, ok: true });
          resolve(value);
        };
        channel.onopen = () => finish(_peers.get(remotePeerId) === peer ? path : null);
        channel.onclose = () => finish(null);
        // Some stacks (wrtc) open a channel on an established association at once and fire no open event.
        if (channel.readyState === 'open') queueMicrotask(() => finish(_peers.get(remotePeerId) === peer ? path : null));
        timer = setTimeout(() => finish(channel.readyState === 'open' && _peers.get(remotePeerId) === peer ? path : null),
          Math.min(Math.max(timeoutMs, 1), policy.webrtc.connectTimeoutMs));
      });
    };

    const isDirectPeer = peer => !!peer && peer.transport !== 'signaling-relay';

    /**
     * Register a relay-backed peer that communicates through the signaling socket.
     */
    const registerRelayPeer = (remotePeerId, metadata = {}) => {
      const existingPeer = _peers.get(remotePeerId);
      // Signaling cannot turn a direct peer into a relay route; a failed direct peer is retired first.
      if (isDirectPeer(existingPeer)) return existingPeer;
      if (existingPeer && existingPeer.transport === 'signaling-relay') {
        existingPeer.metadata = { ...existingPeer.metadata, ...metadata };
        existingPeer.lastSeen = Date.now();
        existingPeer.status = 'connected';
        return existingPeer;
      }

      if (!canConnectPeer(remotePeerId)) return null;
      const peer = {
        id: remotePeerId, attemptId: `${_peerId}:${_generation}:${++attemptSequence}`,
        connection: null,
        dataChannel: null,
        metadata: { ...metadata },
        status: 'connected',
        lastSeen: Date.now(),
        transport: 'signaling-relay'
      };

      retiredPeerStates.delete(remotePeerId);
      _peers.set(remotePeerId, peer);
      return peer;
    };

    /**
     * Remove peer and cleanup
     */
    const removePeer = (remotePeerId, preserveIntroduction = false) => {
      clearTimeout(negotiationTimers.get(remotePeerId)); negotiationTimers.delete(remotePeerId);
      _unannounced.delete(remotePeerId);
      const peer = _peers.get(remotePeerId);
      if (peer) {
        clearTimeout(peer.probeTimer); peer.probeTimer = null;
        _peers.delete(remotePeerId);
        retiredPeerStates.delete(remotePeerId);
        retiredPeerStates.set(remotePeerId, { ...peerState(peer), phase: peer.phase === 'failed' ? 'failed' : 'disconnected',
          channelState: 'closed', path: null, roundTripMs: null, updatedAt: Date.now() });
        while (retiredPeerStates.size > 64) retiredPeerStates.delete(retiredPeerStates.keys().next().value);
        if (!preserveIntroduction) introductions?.retirePeer(remotePeerId, peer.exchange?.attemptId);
        peer.restart?.settle(false);
        // Close each resource on its own: one channel that throws must not leave the RTCPeerConnection open.
        const closeQuietly = resource => { try { resource?.close(); } catch { /* already closed or failed */ } };
        for (const channel of peer.paths?.values() || []) closeQuietly(channel);
        peer.paths?.clear();
        for (const channel of [...(auxiliaryChannels.get(peer) || [])]) closeQuietly(channel);
        closeQuietly(peer.dataChannel);
        closeQuietly(peer.connection);
        EventBus.emit('swarm:peer-disconnected', { peerId: remotePeerId, attemptId: peer.attemptId });
      }
      _pendingIceCandidates.delete(remotePeerId);
      // An ended negotiation may have been the last one holding this page's contact back.
      if (!_manualStop && _unannounced.size) announceContact();
    };

    // A direct negotiation through discovery that has not opened its channel yet.
    const directOpening = peer => isDirectPeer(peer) && !peer.exchange && peer.status === 'connecting';
    // This page's contact lets an introducer forward it, and a peer that receives it forwarded while its own
    // direct negotiation with this page is still opening replaces that negotiation with an introduction through
    // the introducer. On a fresh page every directory peer is still opening when the first channel opens, so the
    // contact is announced only once no direct negotiation is opening; the heartbeat refreshes it after.
    const announceContact = (remotePeerId = null) => {
      if (!introductions || _manualStop) return;
      if (remotePeerId) _unannounced.add(remotePeerId);
      if (_joiningRoom || [..._peers.values()].some(directOpening)) return;
      for (const remote of [..._unannounced]) {
        _unannounced.delete(remote);
        if (_peers.get(remote)?.status !== 'connected') continue;
        introductions.announce(remote).catch(error => logger.warn('[WebRTCSwarm] Contact announcement failed:', error));
      }
    };

    // Discovery is joined and its socket (or adapter) is up, so it can still carry a new offer.
    const signalingHealthy = () => !_manualStop && !_reconnectTimer && _connectionState === 'connected'
      && (!!adapter || !!_signalingWs && _signalingWs.readyState === WebSocket?.OPEN);
    const cancelDirectRetries = (remotePeerId = null) => {
      for (const [id, entry] of _directRetries) {
        if (remotePeerId !== null && id !== remotePeerId) continue;
        clearTimeout(entry.timer); _directRetries.delete(id);
      }
    };
    // One peer reconnects to one peer through the discovery connection it already has, with its own bounded
    // backoff. Only the lower peer ID offers, so the two sides never cross offers; the other waits for it.
    // After a failed introduction either side offers: the other side may not fall back at all, and crossing
    // offers resolve in handleOffer (the lower peer ID keeps its own).
    const scheduleDirectRetry = (remotePeerId, retryAfterMs = 0, { eitherSide = false } = {}) => {
      if (!_roomPeers.has(remotePeerId) || !eitherSide && !(_peerId < remotePeerId)) return;
      const entry = _directRetries.get(remotePeerId) || { attempt: 0, timer: null };
      if (entry.timer || entry.attempt >= MAX_DIRECT_RETRIES) return;
      entry.attempt++;
      const delay = Math.max(Math.min(CONFIG.reconnectBaseMs * 2 ** (entry.attempt - 1), MAX_BACKOFF_MS),
        Number.isFinite(retryAfterMs) ? Math.min(Math.max(retryAfterMs, 0), 2147483647) : 0);
      entry.timer = setTimeout(() => {
        entry.timer = null;
        if (_manualStop || !_roomPeers.has(remotePeerId) || _peers.has(remotePeerId) || !signalingHealthy()) return;
        connectToPeer(remotePeerId, null, publicMesh).catch(error => logger.warn('[WebRTCSwarm] Direct reconnection failed:', error));
      }, delay);
      _directRetries.set(remotePeerId, entry);
    };

    // Recovering one failed or closed connection does not need a new discovery session while discovery
    // itself is healthy: a peer that left the directory needs nothing, and one still in it is offered again
    // directly. Only a discovery connection that is down rejoins, through its bounded backoff, to obtain a
    // fresh admitted peer list; connectToPeer preserves still-open channels.
    // This restores transport only. Retired requests are never replayed here.
    const recoverPeer = (remotePeerId, peer, phase = 'disconnected', failure = null, retryAfterMs = 0) => {
      if (_peers.get(remotePeerId) !== peer) return;
      peer.phase = phase; peer.failure = failure;
      removePeer(remotePeerId);
      if (requestedDials.has(remotePeerId)) {
        if (peer.connection && peer.exchange && signalingHealthy()) {
          void connectToPeer(remotePeerId).catch(() => requestedDials.settle(remotePeerId, false));
        } else requestedDials.settle(remotePeerId, false);
        return;
      }
      // A spare helps when a remote fails. Every spare needs the same local RTC configuration.
      if (peer.transport === 'signaling-relay' || peer.connection && replaceNeighbor(remotePeerId)) return;
      // An introduced connection to a peer that is still in the directory falls back to a direct offer; without
      // it, a fresh page that lost the introduction (an introducer's rate limit, a peer that ignored it) never
      // reaches that peer while both stay up.
      if (peer.exchange) {
        if (signalingHealthy()) scheduleDirectRetry(remotePeerId, retryAfterMs, { eitherSide: true });
        return;
      }
      // A credential issuer's retry deadline still bounds either path.
      if (signalingHealthy()) scheduleDirectRetry(remotePeerId, retryAfterMs);
      else scheduleReconnect(retryAfterMs);
    };

    /**
     * Remove all peers
     */
    const discardSignalingRoutes = () => {
      for (const [peerId, peer] of _peers) {
        if (peer.transport === 'signaling-relay' || !peer.exchange && peer.dataChannel?.readyState !== 'open') removePeer(peerId);
        else forgetDeparture(peer);
      }
      _pendingIceCandidates.clear();
    };

    const isFrameTooLarge = (remotePeerId, length) => {
      if (length <= MAX_PAYLOAD_SIZE * 2) return false;
      logger.warn(`[WebRTCSwarm] Message too large from ${remotePeerId}: ${length}`);
      _stats.rejected++;
      return true;
    };

    /**
     * Handle incoming peer message
     */
    const handlePeerMessage = (remotePeerId, data, path = 0) => {
      let envelope;
      try {
        // Size check before parse
        if (isFrameTooLarge(remotePeerId, data.length)) return;

        envelope = JSON.parse(data);
      } catch (e) {
        logger.warn(`[WebRTCSwarm] Failed to parse message from ${remotePeerId}`);
        _stats.rejected++;
        return;
      }

      handlePeerEnvelope(remotePeerId, envelope, data.length, path);
    };

    /**
     * Handle a parsed envelope from either WebRTC or signaling relay transport.
     */
    const handlePeerEnvelope = (remotePeerId, envelope, sizeHint = null, path = 0) => {
      const serializedLength = Number.isFinite(sizeHint) ? sizeHint : textLength(envelope);
      if (isFrameTooLarge(remotePeerId, serializedLength)) return;

      // Validate envelope
      const validation = validateEnvelope(envelope, serializedLength);
      if (!validation.valid || envelope.peerId !== remotePeerId) {
        logger.warn(`[WebRTCSwarm] Invalid message from ${remotePeerId}: ${validation.reason}`);
        _stats.rejected++;
        return;
      }

      // Update logical clock
      updateClock(envelope.timestamp);

      // Update peer last seen
      const peer = _peers.get(remotePeerId);
      if (peer) {
        peer.lastSeen = Date.now();
        recordTraffic(peer, envelope.type, envelope.payload);
        settlePeerProbe(peer);
      }

      // Track stats
      _stats.messagesReceived++;
      _stats.bytesReceived += serializedLength;

      // Route to handler
      const handler = _messageHandlers.get(envelope.type);
      if (handler) {
        try {
          // The fourth argument names the path the frame arrived on: 0 is the connection's own channel.
          handler(remotePeerId, envelope.payload, envelope, { path });
        } catch (e) {
          logger.error(`[WebRTCSwarm] Handler error for ${envelope.type}:`, e);
        }
      }

      // Emit event for external listeners
      EventBus.emit(`swarm:message:${envelope.type}`, {
        peerId: remotePeerId,
        payload: envelope.payload,
        timestamp: envelope.timestamp
      });
    };

    /**
     * Send message to specific peer
     */
    // `options.path` sends on that fresh path while it is open, and otherwise on the connection's own channel.
    const prepareOutgoingFrame = (type, payload) => {
      const envelope = wrapMessage(type, payload);
      const data = JSON.stringify(envelope);
      return { envelope, data, byteLength: TEXT_ENCODER.encode(data).length };
    };

    const sendContext = () => ({ peerId: _peerId, roomId: _roomId, sendSignaling, stats: _stats, logger,
      maxBufferedBytes: policy.webrtc.maxBufferedBytes, recordTraffic });

    const sendToPeer = (remotePeerId, type, payload, options = {}) => {
      const peer = _peers.get(remotePeerId);
      if (!peer) { logger.warn(`[WebRTCSwarm] Cannot send to ${remotePeerId}: not connected`); return false; }
      try {
        return sendPreparedDataFrame(remotePeerId, peer, type, payload, prepareOutgoingFrame(type, payload), options, sendContext());
      } catch (e) { logger.error(`[WebRTCSwarm] Failed to send to ${remotePeerId}:`, e); return false; }
    };

    /**
     * Broadcast message to all connected peers
     */
    // Peers still opening are skipped: each one hears what it needs once its own channel opens.
    const broadcast = (type, payload) => {
      let sent = 0, frame = null;
      const context = sendContext();
      for (const [peerId, peer] of _peers) {
        if (peer.transport !== 'signaling-relay' && peer.dataChannel?.readyState !== 'open') continue;
        try {
          frame ||= prepareOutgoingFrame(type, payload);
          if (sendPreparedDataFrame(peerId, peer, type, payload, frame, undefined, context)) sent++;
        } catch (e) { logger.error(`[WebRTCSwarm] Failed to send to ${peerId}:`, e); }
      }
      return sent;
    };

    /**
     * Register message handler
     */
    const onMessage = (type, handler) => {
      if (!MESSAGE_TYPES.has(type)) {
        logger.warn(`[WebRTCSwarm] Registering handler for unknown type: ${type}`);
      }
      _messageHandlers.set(type, handler);
    };

    /**
     * Start heartbeat timer
     */
    const refreshRtcConfiguration = async () => {
      if (_refreshingRtc || !deps.getRtcConfig || !_peers.size || _manualStop) return;
      _refreshingRtc = true;
      const generation = _generation;
      try {
        const rtcConfig = await deps.getRtcConfig();
        if (_manualStop || _generation !== generation) return;
        const key = JSON.stringify(rtcConfig);
        for (const peer of _peers.values()) {
          if (!peer.connection || peer.rtcConfigKey === key) continue;
          try {
            peer.connection.setConfiguration(rtcConfig);
            peer.rtcConfigKey = key;
          } catch (error) {
            logger.warn(`[WebRTCSwarm] Skipping RTC credential refresh for ${peer.id || 'peer'}:`, error);
          }
        }
      } catch {
        // Retry on the next bounded heartbeat. Keep healthy channels and attempts.
        logger.warn('[WebRTCSwarm] RTC credential refresh failed; retrying on next heartbeat');
      } finally { _refreshingRtc = false; }
    };

    const startHeartbeat = () => {
      if (publicMesh && _heartbeatTimer) return;
      stopHeartbeat();
      _heartbeatTimer = setInterval(() => {
        // Send heartbeat to signaling
        if (adapter || _signalingWs?.readyState === WebSocket.OPEN) {
          const sampleNeighbors = publicMesh && Date.now() >= nextSampleAt;
          sendSignaling({ type: 'heartbeat', peerId: _peerId, roomId: _roomId, ...(sampleNeighbors ? { sampleNeighbors: true } : {}) });
          if (sampleNeighbors) nextSampleAt = Date.now() + meshLimits.refreshMs;
        }

        void refreshRtcConfiguration();

        // Ping all peers
        for (const peer of _peers.values()) if (peer.transport === 'signaling-relay' || peer.dataChannel?.readyState === 'open') pingPeer(peer);
        if (introductions) for (const remote of getConnectedPeers()) {
          introductions.announce(remote.id).catch(error => logger.warn('[WebRTCSwarm] Contact refresh failed:', error));
        }

        // Check for stale peers
        const now = Date.now();
        for (const [peerId, peer] of _peers) {
          if (now - peer.lastSeen > PEER_TIMEOUT) {
            logger.warn(`[WebRTCSwarm] Peer ${peerId} is stale, removing`);
            recoverPeer(peerId, peer);
            EventBus.emit('swarm:peer-timeout', { peerId });
          }
        }
        for (const [peerId, candidates] of _pendingIceCandidates) {
          const liveCandidates = candidates.filter((entry) => now - entry.receivedAt <= PENDING_ICE_TTL_MS);
          if (liveCandidates.length > 0) _pendingIceCandidates.set(peerId, liveCandidates);
          else _pendingIceCandidates.delete(peerId);
        }
      }, HEARTBEAT_INTERVAL);
    };

    /**
     * Stop heartbeat timer
     */
    const stopHeartbeat = () => {
      if (_heartbeatTimer) {
        clearInterval(_heartbeatTimer);
        _heartbeatTimer = null;
      }
    };

    /**
     * Disconnect from swarm
     */
    const disconnect = () => {
      _manualStop = true;
      _generation++;
      bootstrapLifetime?.abort(); bootstrapLifetime = null;
      requestedDials.close();
      introductions?.close(); introductions = null;
      unsubscribeAdapter?.(); unsubscribeAdapter = null; adapter = null;
      _cancelConnect?.();
      if (_reconnectTimer) {
        clearTimeout(_reconnectTimer);
        _reconnectTimer = null;
      }
      cancelDirectRetries(); _roomPeers.clear(); _unannounced.clear(); spareNeighbors = [];
      setConnectionState('stopping');
      stopHeartbeat();

      // Close all peer connections
      for (const [peerId] of _peers) {
        removePeer(peerId);
      }

      // Close signaling
      if (_signalingWs) {
        sendSignaling({ type: 'leave', peerId: _peerId, roomId: _roomId });
        _signalingWs.close();
        _signalingWs = null;
      }
      setConnectionState('stopped');
    };

    /**
     * Get current connection state
     */
    const getConnectionState = () => !_manualStop && [..._peers.values()].some(peer => peer.dataChannel?.readyState === 'open')
      ? 'connected' : _connectionState;

    /**
     * Get connected peers
     */
    const getConnectedPeers = () => {
      return Array.from(_peers.entries())
        .filter(([_, peer]) => peer.status === 'connected')
        .map(([id, peer]) => ({
          id,
          metadata: peer.metadata,
          lastSeen: peer.lastSeen,
          connectedAt: peer.connectedAt
        }));
    };

    /**
     * Get stats
     */
    const getStats = () => ({
      peerId: _peerId,
      sessionId: _sessionId,
      roomId: _roomId,
      connectionState: getConnectionState(),
      introductionState: _connectionState,
      connectedPeers: getConnectedPeers().length,
      totalPeers: _peers.size,
      ...(publicMesh ? { connectionSlots: slots().size, neighborCandidates: _roomPeers.size } : {}),
      ..._stats,
      latencyByPeer: Object.fromEntries([..._peers].filter(([, peer]) => peer.latency).map(([id, peer]) => [id, { ...peer.latency }])),
      pendingIceCandidateCount: Array.from(_pendingIceCandidates.values())
        .reduce((total, candidates) => total + candidates.length, 0),
      uptime: Date.now() - _stats.startTime
    });

    /**
     * Get logical clock value
     */
    const getClock = () => _logicalClock;

    // Register default handlers
    onMessage('ping', (peerId, payload) => {
      sendToPeer(peerId, 'pong', { ts: payload.ts, received: Date.now() });
    });

    onMessage('pong', (peerId, payload) => {
      const peer = _peers.get(peerId), sentAt = peer?.pings?.get(payload?.ts);
      if (sentAt === undefined) return; // Unasked for, repeated, or older than the pings still remembered.
      peer.pings.delete(payload.ts);
      const sample = Math.max(0, monotonicNow() - sentAt), previous = peer.latency?.roundTripMs;
      const roundTripMs = previous === undefined ? sample : previous + (sample - previous) * LATENCY_SMOOTHING;
      peer.latency = { roundTripMs, measuredAt: Date.now() };
      EventBus.emit('swarm:latency', { peerId, roundTripMs });
      logger.debug(`[WebRTCSwarm] Latency to ${peerId}: ${Math.round(roundTripMs)}ms`);
    });

    const getPeerBinding = (remotePeerId) => {
      const peer = _peers.get(remotePeerId);
      if (peer?.dataChannel?.readyState !== 'open') return null;

      const local = fingerprint(peer.connection?.localDescription), remote = fingerprint(peer.connection?.remoteDescription);
      return local && remote ? { local, remote } : null;
    };

    const introductionTransport = {
      getPeerBinding,
      getPeerAttempt: id => _peers.get(id)?.attemptId || null,
      getPeerId: () => _peerId,
      _getPeerId: () => _peerId, getConnectedPeers, getPeerStates, onMessage, sendToPeer,
      async connectIntroducedPeer(remote, exchange) {
        if (!canConnectPeer(remote)) throw new Error('Public connection limit reached');
        await connectToPeer(remote, exchange);
      },
      ...(publicMesh ? { canConnectPeer } : {}), isPublicMesh: () => publicMesh, isDirectPeer: id => _peers.get(id)?.dataChannel?.readyState === 'open',
      // A direct negotiation through healthy discovery is still opening: an introduction would only replace it.
      isOpeningDirectly: remote => directOpening(_peers.get(remote)) && signalingHealthy(),
      cancelIntroduction(remote, attemptId) {
        if (!_peers.has(remote)) _pendingIceCandidates.delete(remote);
        if (_peers.get(remote)?.exchange?.attemptId === attemptId) removePeer(remote);
      },
      async acceptIntroductionSignal(remote, message, exchange) {
        if (!canConnectPeer(remote)) throw new Error('Public connection limit reached');
        if (message.type === 'offer') return handleOffer(remote, message.offer, exchange);
        const peer = _peers.get(remote);
        if (peer && peer.exchange?.attemptId !== exchange.attemptId) throw new Error('Stale introduction attempt');
        if (message.type === 'answer') return handleAnswer(remote, message.answer);
        if (message.type === 'ice-candidate') return handleIceCandidate(remote, message.candidate);
      }
    };
    return {
      getIntroductions: () => introductions,
      ensurePeer,
      init,
      disconnect,
      sendToPeer,
      broadcast,
      onMessage,
      getConnectionState,
      getConnectedPeers,
      getPeerStates,
      async observePeerPath(remotePeerId) {
        const peer = _peers.get(remotePeerId);
        if (!peer?.connection || peer.dataChannel?.readyState !== 'open') return null;
        const path = await observeConnectionPath(peer.connection);
        return _peers.get(remotePeerId) === peer && peer.dataChannel?.readyState === 'open' ? path : null;
      },
      observePeerAuthentication(remote, attemptId) {
        const peer = _peers.get(remote);
        if (!peer || peer.attemptId !== attemptId || peer.status !== 'connected') return;
        peer.authenticated = true; reportPeerProgress(peer, peer.phase);
      },
      onDataChannel(label, handler) {
        if (!AUXILIARY_CHANNELS.includes(label) || typeof handler !== 'function') throw new Error('Explicit auxiliary channel handler required');
        auxiliaryHandlers.set(label, handler);
        return () => { if (auxiliaryHandlers.get(label) === handler) auxiliaryHandlers.delete(label); };
      },
      openDataChannel(remotePeerId, label) {
        const peer = _peers.get(remotePeerId);
        if (_manualStop || !AUXILIARY_CHANNELS.includes(label) || peer?.dataChannel?.readyState !== 'open' || !peer.connection) {
          throw new Error('Connected WebRTC peer required for auxiliary transfer');
        }
        return retainAuxiliary(peer, peer.connection.createDataChannel(label, { ordered: true }));
      },
      /** One unreliable, unannounced channel per connection, which ends with it. */
      openFollowUpChannel(remotePeerId) {
        const peer = _peers.get(remotePeerId);
        if (_manualStop || peer?.dataChannel?.readyState !== 'open' || !peer.connection) throw new Error('Connected WebRTC peer required for follow-ups');
        let channel = followUpChannels.get(peer.connection);
        if (!channel) {
          channel = peer.connection.createDataChannel(FOLLOW_UP_LABEL, { negotiated: true, id: FOLLOW_UP_STREAM, ordered: false, maxRetransmits: 0 });
          followUpChannels.set(peer.connection, channel);
        }
        return channel;
      },
      /** True: this transport opens and accepts fresh paths and renegotiates an open connection. */
      supportsFreshPaths: () => true,
      openFreshPath,
      /** ICE restart of the open connection to this peer; resolves true once ICE is connected on it again. */
      restartPath: (remotePeerId, options = {}) => restartPeerIce(remotePeerId, options.timeoutMs),
      /** Keep this peer's connection through one ICE restart if ICE fails, instead of retiring it at once. */
      allowPathRecovery(remotePeerId) {
        const peer = _peers.get(remotePeerId);
        if (isDirectPeer(peer)) peer.pathRecovery = true;
      },
      getPeerBinding,
      getStats,
      getClock,
      tick, // Expose for SwarmSync to increment clock on local writes
      // Expose for SwarmSync
      getPeerId: () => _peerId,
      _getPeerId: () => _peerId,
      _getSessionId: () => _sessionId
    };
  }
};

export default WebRTCSwarm;

export function createWebRTCSwarm(options) { return WebRTCSwarm.factory(options); }
