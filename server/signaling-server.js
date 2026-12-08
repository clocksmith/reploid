#!/usr/bin/env node
import { publicNeighborSample } from '../shared/vendor/reploid/transport/public-neighbors.js';
import meshPolicy from '../shared/vendor/reploid/transport/public-mesh-policy.json' with { type: 'json' };
import { tokensEqual } from './token-auth.js';

/**
 * @fileoverview Strict Reploid signaling server for WebRTC peer coordination.
 */

import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import { sha256Hex } from './hashing.js';
import {
  PEER_ID_PATTERN, boundIdentityError, forwardedNegotiation, frameError, joinIdentityError,
  negotiationError, parseFrame, peerUnavailable
} from './swarm-protocol.js';

export const SIGNALING_MESSAGE_TYPES = new Set([
  'join',
  'leave',
  'offer',
  'answer',
  'ice-candidate',
  'heartbeat',
  'relay-message'
]);

const RELAY_PROTOCOL_VERSION = 1;
const RELAY_MESSAGE_TYPES = new Set([
  'reploid:peer-advertisement',
  'reploid:generation-request',
  'reploid:generation-update',
  'reploid:generation-result',
  'reploid:generation-error',
  'reploid:receipt',
  'ping',
  'pong'
]);

const DEFAULT_PATH = '/signaling';
const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_MAX_PEERS_PER_ROOM = 256;
const DEFAULT_MAX_PEERS_TOTAL = 8192;
const DEFAULT_MAX_ROOMS = 4096;
const DEFAULT_MAX_MESSAGES_PER_WINDOW = 512;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 1000;

const ensurePositiveInteger = (value, fallback) => {
  const next = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(next) && next > 0 ? next : fallback;
};

const toErrorLine = (message) => String(message || 'Protocol error').trim() || 'Protocol error';

const normalizeMetadataValue = (value) => {
  if (value == null) return null;
  if (Array.isArray(value)) {
    return value.slice(0, 16).map((entry) => String(entry ?? '').trim()).filter(Boolean);
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return String(value);
};

const sanitizeMetadata = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 16)
      .map(([key, entry]) => [String(key || '').trim().slice(0, 64), normalizeMetadataValue(entry)])
      .filter(([key]) => key.length > 0)
  );
};

export function isLoopbackAddress(value = '') {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '[::1]'
    || normalized === '::ffff:127.0.0.1';
}

const isLoopbackOrigin = (origin) => {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const host = String(url.hostname || '').trim().toLowerCase();
    return host === 'localhost' || isLoopbackAddress(host);
  } catch {
    return false;
  }
};



const accessTokenFromRequest = (req) => {
  try {
    return new URL(req.url, 'ws://reploid.local').searchParams.get('access_token');
  } catch {
    return null;
  }
};

const roomCapabilityHash = (token) => sha256Hex(token);

class SignalingServer extends EventEmitter {
  constructor(options = {}) {
    super();

    this.options = {
      path: options.path || DEFAULT_PATH,
      heartbeatInterval: ensurePositiveInteger(options.heartbeatInterval, 30000),
      peerTimeout: ensurePositiveInteger(options.peerTimeout, 60000),
      maxMessageBytes: ensurePositiveInteger(options.maxMessageBytes, DEFAULT_MAX_MESSAGE_BYTES),
      maxPeersPerRoom: ensurePositiveInteger(options.maxPeersPerRoom, DEFAULT_MAX_PEERS_PER_ROOM),
      maxPeersTotal: ensurePositiveInteger(options.maxPeersTotal, DEFAULT_MAX_PEERS_TOTAL),
      maxRooms: ensurePositiveInteger(options.maxRooms, DEFAULT_MAX_ROOMS),
      maxMessagesPerWindow: ensurePositiveInteger(options.maxMessagesPerWindow, DEFAULT_MAX_MESSAGES_PER_WINDOW),
      rateLimitWindowMs: ensurePositiveInteger(options.rateLimitWindowMs, DEFAULT_RATE_LIMIT_WINDOW_MS),
      localOnly: options.localOnly !== false,
      allowedOrigins: Array.isArray(options.allowedOrigins) ? [...options.allowedOrigins] : [],
      accessToken: typeof options.accessToken === 'string' && options.accessToken ? options.accessToken : null,
      // An emptied room keeps its token hash this long, so nobody else can claim its name in the meantime.
      roomCapabilityRetentionMs: ensurePositiveInteger(options.roomCapabilityRetentionMs, 24 * 60 * 60 * 1000),
      logger: options.logger || console
    };

    this.virtualPeers = Array.isArray(options.virtualPeers)
      ? options.virtualPeers.filter((peer) => peer && typeof peer.peerId === 'string')
      : [];

    this.wss = new WebSocketServer({
      noServer: true,
      path: this.options.path,
      maxPayload: this.options.maxMessageBytes,
      perMessageDeflate: false
    });

    this.rooms = new Map();
    this.roomCapabilities = new Map();
    // roomId -> when its last member left; the capability is forgotten only after the retention period.
    this.vacatedRooms = new Map();
    this.peers = new Map();
    this.connectionMeta = new WeakMap();
    this.heartbeatMonitor = null;
    this.metrics = {
      messagesReceived: 0,
      messagesSent: 0,
      messagesForwarded: 0,
      rejectedMessages: 0,
      rejectedConnections: 0,
      totalConnections: 0,
      startedAt: Date.now()
    };

    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));
    this.startHeartbeatMonitor();
  }

  shouldHandle(req) {
    return this.wss.shouldHandle(req);
  }

  log(level, message, details) {
    const method = this.options.logger?.[level] || this.options.logger?.log || console.log;
    if (details !== undefined) {
      method.call(this.options.logger, `[SignalingServer] ${message}`, details);
      return;
    }
    method.call(this.options.logger, `[SignalingServer] ${message}`);
  }

  rejectUpgrade(socket, statusCode, message) {
    const body = toErrorLine(message);
    const response = [
      `HTTP/1.1 ${statusCode} ${statusCode === 403 ? 'Forbidden' : 'Bad Request'}`,
      'Connection: close',
      'Content-Type: text/plain; charset=utf-8',
      `Content-Length: ${Buffer.byteLength(body)}`,
      '',
      body
    ].join('\r\n');

    try {
      socket.write(response);
    } catch {
      // Ignore socket write failures during rejection.
    }
    socket.destroy();
  }

  isOriginAllowed(origin) {
    if (this.options.localOnly) return !origin || isLoopbackOrigin(origin);
    if (!origin || !this.options.allowedOrigins.length) return false;

    return this.options.allowedOrigins.some((candidate) => {
      if (candidate instanceof RegExp) {
        return candidate.test(origin);
      }
      return String(candidate) === origin;
    });
  }

  handleUpgrade(req, socket, head) {
    if (!this.shouldHandle(req)) {
      this.rejectUpgrade(socket, 404, 'Not found');
      return;
    }

    if (this.options.localOnly && !isLoopbackAddress(req.socket?.remoteAddress)) {
      this.metrics.rejectedConnections += 1;
      this.rejectUpgrade(socket, 403, 'Loopback connections only');
      return;
    }

    if (!this.isOriginAllowed(req.headers.origin)) {
      this.metrics.rejectedConnections += 1;
      this.rejectUpgrade(socket, 403, 'Origin not allowed');
      return;
    }

    if (!this.options.localOnly) {
      if (!this.options.accessToken) {
        this.metrics.rejectedConnections += 1;
        this.rejectUpgrade(socket, 503, 'Remote signaling requires an access token');
        return;
      }
      if (!tokensEqual(accessTokenFromRequest(req), this.options.accessToken)) {
        this.metrics.rejectedConnections += 1;
        this.rejectUpgrade(socket, 403, 'Signaling access denied');
        return;
      }
    }

    socket.setNoDelay?.(true);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  handleConnection(ws, req) {
    this.metrics.totalConnections += 1;
    this.connectionMeta.set(ws, {
      ws,
      connectedAt: Date.now(),
      lastSeen: Date.now(),
      resetAt: Date.now() + this.options.rateLimitWindowMs,
      messageCount: 0,
      peerId: null,
      roomId: null,
      remoteAddress: req.socket?.remoteAddress || null,
      origin: req.headers.origin || null
    });

    ws.on('message', (data, isBinary) => {
      this.handleRawMessage(ws, data, isBinary);
    });

    ws.on('close', () => {
      const meta = this.connectionMeta.get(ws);
      if (meta?.peerId) {
        this.removePeer(meta.peerId, meta.roomId, {
          closeSocket: false,
          reason: 'disconnect'
        });
      }
    });

    ws.on('error', (error) => {
      const meta = this.connectionMeta.get(ws);
      this.log('error', `WebSocket error for peer ${meta?.peerId || 'pending'}`, error);
    });

    this.sendMessage(ws, {
      type: 'welcome',
      timestamp: Date.now(),
      path: this.options.path,
      localOnly: this.options.localOnly
    });
  }

  handleRawMessage(ws, data, isBinary) {
    const meta = this.connectionMeta.get(ws);
    if (!meta) return;

    const raw = isBinary ? null : (typeof data === 'string' ? data : data.toString());
    const bounded = frameError(raw, isBinary, this.options.maxMessageBytes);
    if (bounded) {
      this.metrics.rejectedMessages += 1;
      this.closeWithError(ws, bounded.code, bounded.error);
      return;
    }

    const now = Date.now();
    if (now >= meta.resetAt) {
      meta.resetAt = now + this.options.rateLimitWindowMs;
      meta.messageCount = 0;
    }
    meta.messageCount += 1;
    if (meta.messageCount > this.options.maxMessagesPerWindow) {
      this.metrics.rejectedMessages += 1;
      this.closeWithError(ws, 1008, 'Rate limit exceeded');
      return;
    }

    const parsed = parseFrame(raw);
    if (parsed.error) {
      this.metrics.rejectedMessages += 1;
      // Malformed JSON closes the connection; a well-formed non-object is a protocol error.
      if (parsed.code === 1003) this.closeWithError(ws, parsed.code, parsed.error);
      else this.sendError(ws, parsed.error);
      return;
    }
    const { message } = parsed;

    const validation = this.validateMessage(message, meta);
    if (!validation.valid) {
      this.metrics.rejectedMessages += 1;
      this.sendError(ws, validation.error);
      return;
    }

    meta.lastSeen = Date.now();
    this.metrics.messagesReceived += 1;

    switch (message.type) {
      case 'join':
        this.handleJoin(ws, message, meta);
        break;
      case 'leave':
        this.removePeer(meta.peerId, meta.roomId, {
          closeSocket: false,
          reason: 'leave'
        });
        break;
      case 'heartbeat':
        this.handleHeartbeat(meta, message);
        break;
      case 'offer':
      case 'answer':
      case 'ice-candidate':
        this.handleSignaling(message, meta);
        break;
      case 'relay-message':
        this.handleRelayMessage(message, meta);
        break;
      default:
        this.metrics.rejectedMessages += 1;
        this.sendError(ws, `Unsupported message type: ${message.type}`);
    }
  }

  validateMessage(message, meta) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return { valid: false, error: 'Message must be a JSON object' };
    }

    const type = String(message.type || '').trim();
    if (!SIGNALING_MESSAGE_TYPES.has(type)) {
      return { valid: false, error: `Unsupported message type: ${type || 'unknown'}` };
    }

    if (type === 'join') {
      return this.validateJoin(message, meta);
    }

    const identityError = boundIdentityError(message, meta);
    if (identityError) return { valid: false, error: identityError };

    if (type === 'leave' || type === 'heartbeat') {
      return { valid: true };
    }

    if (type === 'relay-message') {
      if (!PEER_ID_PATTERN.test(String(message.targetPeer || ''))) {
        return { valid: false, error: 'targetPeer is required' };
      }
      if (!message.envelope || typeof message.envelope !== 'object' || Array.isArray(message.envelope)) {
        return { valid: false, error: 'envelope payload is required' };
      }
      if (!this.validateRelayEnvelope(message.envelope)) {
        return { valid: false, error: 'relay envelope is invalid' };
      }
      return { valid: true };
    }

    const error = negotiationError(message);
    return error ? { valid: false, error } : { valid: true };
  }

  validateJoin(message, meta) {
    const { peerId, roomId, token, metadata } = message;

    const identityError = joinIdentityError(message);
    if (identityError) return { valid: false, error: identityError };

    const existingRoom = this.rooms.get(roomId);
    const expectedCapability = this.roomCapabilities.get(roomId);
    if (expectedCapability && !tokensEqual(roomCapabilityHash(token), expectedCapability)) {
      return { valid: false, error: 'Unauthorized room access' };
    }
    const existingPeer = this.peers.get(peerId);
    if (!existingRoom && this.rooms.size >= this.options.maxRooms) {
      return { valid: false, error: 'Room limit reached' };
    }

    if (!existingPeer && this.peers.size >= this.options.maxPeersTotal) {
      return { valid: false, error: 'Peer limit reached' };
    }

    if (
      existingRoom
      && existingRoom.size >= this.options.maxPeersPerRoom
      && (!existingPeer || existingPeer.roomId !== roomId)
    ) {
      return { valid: false, error: 'Room capacity reached' };
    }

    if (meta.peerId && meta.peerId !== peerId) {
      return { valid: false, error: 'Connection is already bound to a different peerId' };
    }

    if (existingPeer && existingPeer.ws !== meta.ws) {
      return { valid: false, error: 'peerId is already connected' };
    }

    if (metadata !== undefined && (typeof metadata !== 'object' || Array.isArray(metadata))) {
      return { valid: false, error: 'metadata must be an object' };
    }

    return { valid: true };
  }

  vacateRoom(roomId) {
    this.rooms.delete(roomId);
    this.vacatedRooms.delete(roomId); // keep insertion order equal to vacate order
    this.vacatedRooms.set(roomId, Date.now());
    this.pruneRoomCapabilities();
  }

  // Forget the token of a room that has stayed empty past retention. Over the bound, the longest-empty go first;
  // a room with members is never forgotten.
  pruneRoomCapabilities(now = Date.now()) {
    const limit = this.options.maxRooms * 4;
    for (const [roomId, vacatedAt] of this.vacatedRooms) {
      const expired = now - vacatedAt >= this.options.roomCapabilityRetentionMs;
      if (!expired && this.vacatedRooms.size <= limit) break;
      this.vacatedRooms.delete(roomId);
      if (!this.rooms.has(roomId)) this.roomCapabilities.delete(roomId);
    }
  }

  isPublicRoom(roomId) { return roomId === (this.bootstrap?.publicRoomId || meshPolicy.publicRoomId); }

  handleJoin(ws, message, meta) {
    const { peerId, roomId, token, metadata } = message;

    const oldPeer = this.peers.get(peerId);
    if (oldPeer && oldPeer.ws !== ws) {
      this.sendError(ws, 'peerId is already connected');
      return;
    }

    if (meta.roomId && meta.roomId !== roomId && meta.peerId === peerId) {
      const priorRoom = this.rooms.get(meta.roomId);
      if (priorRoom) {
        priorRoom.delete(peerId);
        if (priorRoom.size === 0) this.vacateRoom(meta.roomId);
      }
    }

    const room = this.rooms.get(roomId) || new Set();
    if (!this.roomCapabilities.has(roomId)) {
      this.roomCapabilities.set(roomId, roomCapabilityHash(token));
    }
    this.vacatedRooms.delete(roomId);
    const peers = this.isPublicRoom(roomId) ? publicNeighborSample(peerId, room) : Array.from(room).filter(id => id !== peerId);
    room.add(peerId);
    this.rooms.set(roomId, room);

    const sanitizedMetadata = sanitizeMetadata(metadata);
    this.peers.set(peerId, {
      ws,
      roomId,
      lastSeen: Date.now(),
      metadata: sanitizedMetadata
    });

    meta.peerId = peerId;
    meta.roomId = roomId;
    meta.lastSeen = Date.now();

    this.sendMessage(ws, {
      type: 'joined',
      peerId,
      roomId,
      peers,
      timestamp: Date.now()
    });

    this.broadcastToRoom(roomId, {
      type: 'peer-joined',
      peerId,
      metadata: sanitizedMetadata,
      timestamp: Date.now()
    }, peerId, this.isPublicRoom(roomId) ? peers : null);

    this.emit('peer-joined', { peerId, roomId, metadata: sanitizedMetadata });
    this.syncVirtualPeers(ws, roomId, peerId);
  }

  handleHeartbeat(meta, message) {
    const peer = this.peers.get(meta.peerId);
    if (peer) {
      peer.lastSeen = Date.now();
      if (message.sampleNeighbors === true && this.isPublicRoom(meta.roomId) && !(meta.nextSampleAt > peer.lastSeen)) {
        meta.nextSampleAt = peer.lastSeen + meshPolicy.refreshMs;
        const peers = publicNeighborSample(meta.peerId, this.rooms.get(meta.roomId));
        this.sendMessage(peer.ws, { type: 'neighbor-sample', peers });
      }
    }
  }

  /** The message's target when it shares the sender's room; otherwise the sender is told it is unavailable. */
  targetInRoom(sourcePeer, message, meta) {
    const targetPeer = this.peers.get(message.targetPeer);
    if (targetPeer?.roomId === meta.roomId && sourcePeer.roomId === meta.roomId) return targetPeer;
    this.sendMessage(sourcePeer.ws, peerUnavailable(message.targetPeer));
    return null;
  }

  handleSignaling(message, meta) {
    const sourcePeer = this.peers.get(meta.peerId);
    if (!sourcePeer) {
      return;
    }

    const targetPeer = this.targetInRoom(sourcePeer, message, meta);
    if (!targetPeer) return;

    const forwarded = { ...forwardedNegotiation(message, meta.peerId), timestamp: Date.now() };

    sourcePeer.lastSeen = Date.now();
    targetPeer.lastSeen = Date.now();
    this.metrics.messagesForwarded += 1;
    this.sendMessage(targetPeer.ws, forwarded);
  }

  validateRelayEnvelope(envelope) {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      return false;
    }

    if (Number(envelope.protocolVersion) !== RELAY_PROTOCOL_VERSION) {
      return false;
    }

    const type = String(envelope.type || '').trim();
    if (!RELAY_MESSAGE_TYPES.has(type)) {
      return false;
    }

    if (!PEER_ID_PATTERN.test(String(envelope.peerId || ''))) {
      return false;
    }

    if (typeof envelope.timestamp !== 'number') {
      return false;
    }

    if (envelope.payload !== undefined && (typeof envelope.payload !== 'object' || envelope.payload === null || Array.isArray(envelope.payload))) {
      return false;
    }

    return Buffer.byteLength(JSON.stringify(envelope)) <= this.options.maxMessageBytes;
  }

  getVirtualPeersForRoom(roomId) {
    return this.virtualPeers.filter((peer) => {
      if (!peer) return false;
      if (peer.available === false) return false;
      if (typeof peer.matchesRoom === 'function') {
        try {
          return !!peer.matchesRoom(roomId);
        } catch (error) {
          this.log('error', `Virtual peer matcher failed for ${peer.peerId}`, error);
          return false;
        }
      }
      return true;
    });
  }

  getVirtualPeer(roomId, peerId) {
    return this.getVirtualPeersForRoom(roomId).find((peer) => peer.peerId === peerId) || null;
  }

  syncVirtualPeers(ws, roomId, targetPeerId) {
    const available = this.getVirtualPeersForRoom(roomId);
    const virtualPeers = this.isPublicRoom(roomId) ? available.slice(0, meshPolicy.onDemandReserve) : available;
    virtualPeers.forEach((peer) => {
      const metadata = sanitizeMetadata(
        typeof peer.getMetadata === 'function' ? peer.getMetadata(roomId) : peer.metadata
      );

      this.sendMessage(ws, {
        type: 'peer-joined',
        peerId: peer.peerId,
        metadata,
        timestamp: Date.now()
      });

      if (typeof peer.onPeerJoined === 'function') {
        Promise.resolve(peer.onPeerJoined({
          roomId,
          targetPeerId,
          metadata,
          sendEnvelope: (remotePeerId, envelope) => this.sendRelayedEnvelope(remotePeerId, roomId, peer.peerId, envelope)
        })).catch((error) => {
          this.log('error', `Virtual peer join hook failed for ${peer.peerId}`, error);
        });
      }
    });
  }

  handleRelayMessage(message, meta) {
    const sourcePeer = this.peers.get(meta.peerId);
    if (!sourcePeer) return;

    const virtualPeer = this.getVirtualPeer(meta.roomId, message.targetPeer);
    if (virtualPeer) {
      sourcePeer.lastSeen = Date.now();
      this.metrics.messagesForwarded += 1;

      if (typeof virtualPeer.onMessage === 'function') {
        Promise.resolve(virtualPeer.onMessage({
          roomId: meta.roomId,
          sourcePeerId: meta.peerId,
          envelope: message.envelope,
          sendEnvelope: (remotePeerId, envelope) => this.sendRelayedEnvelope(remotePeerId, meta.roomId, virtualPeer.peerId, envelope)
        })).catch((error) => {
          this.log('error', `Virtual peer message hook failed for ${virtualPeer.peerId}`, error);
          this.sendRelayedEnvelope(meta.peerId, meta.roomId, virtualPeer.peerId, {
            protocolVersion: RELAY_PROTOCOL_VERSION,
            type: 'reploid:generation-error',
            peerId: virtualPeer.peerId,
            timestamp: Date.now(),
            payload: {
              requestId: String(message.envelope?.payload?.requestId || ''),
              error: error?.message || 'Virtual peer execution failed'
            },
            payloadSize: 0
          });
        });
      }
      return;
    }

    const targetPeer = this.targetInRoom(sourcePeer, message, meta);
    if (!targetPeer) return;

    sourcePeer.lastSeen = Date.now();
    targetPeer.lastSeen = Date.now();
    this.metrics.messagesForwarded += 1;
    this.sendMessage(targetPeer.ws, {
      type: 'relay-message',
      peerId: meta.peerId,
      targetPeer: message.targetPeer,
      envelope: message.envelope,
      timestamp: Date.now()
    });
  }

  sendRelayedEnvelope(targetPeerId, roomId, sourcePeerId, envelope) {
    const targetPeer = this.peers.get(targetPeerId);
    if (!targetPeer || targetPeer.roomId !== roomId) {
      return false;
    }

    this.metrics.messagesForwarded += 1;
    this.sendMessage(targetPeer.ws, {
      type: 'relay-message',
      peerId: sourcePeerId,
      targetPeer: targetPeerId,
      envelope,
      timestamp: Date.now()
    });
    return true;
  }

  closeWithError(ws, code, message) {
    this.sendError(ws, message);
    try {
      ws.close(code, toErrorLine(message).slice(0, 120));
    } catch {
      // Ignore close failures.
    }
  }

  removePeer(peerId, roomId, options = {}) {
    const peer = this.peers.get(peerId);
    if (!peer) return;

    this.peers.delete(peerId);

    const targetRoomId = roomId || peer.roomId;
    const room = this.rooms.get(targetRoomId);
    if (room) {
      room.delete(peerId);
      if (room.size === 0) {
        this.vacateRoom(targetRoomId);
      } else {
        this.broadcastToRoom(targetRoomId, {
          type: 'peer-left',
          peerId,
          timestamp: Date.now()
        }, null, this.isPublicRoom(targetRoomId) ? publicNeighborSample(peerId, room) : null);
      }
    }

    const meta = this.connectionMeta.get(peer.ws);
    if (meta?.peerId === peerId) {
      meta.peerId = null;
      meta.roomId = null;
    }

    if (options.closeSocket && peer.ws.readyState === WebSocket.OPEN) {
      try {
        peer.ws.close(options.closeCode || 1000, options.closeReason || 'Closing peer');
      } catch {
        // Ignore close failures.
      }
    }

    this.emit('peer-left', { peerId, roomId: targetRoomId, reason: options.reason || null });
  }

  broadcastToRoom(roomId, message, excludePeerId = null, recipients = null) {
    const room = recipients || this.rooms.get(roomId);
    if (!room) return 0;

    let payload;
    try {
      payload = JSON.stringify(message);
    } catch (error) {
      this.log('error', 'Failed to serialize broadcast message', error);
      return 0;
    }

    let sent = 0;
    room.forEach((peerId) => {
      if (peerId === excludePeerId) return;
      const peer = this.peers.get(peerId);
      if (peer && peer.ws.readyState === WebSocket.OPEN) {
        try {
          peer.ws.send(payload);
          this.metrics.messagesSent += 1;
          sent += 1;
        } catch (error) {
          this.log('error', 'Failed to send message', error);
        }
      }
    });

    return sent;
  }

  sendMessage(ws, message) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    try {
      const payload = JSON.stringify(message);
      ws.send(payload);
      this.metrics.messagesSent += 1;
    } catch (error) {
      this.log('error', 'Failed to send message', error);
    }
  }

  sendError(ws, errorMessage) {
    this.sendMessage(ws, {
      type: 'error',
      error: toErrorLine(errorMessage),
      timestamp: Date.now()
    });
  }

  startHeartbeatMonitor() {
    this.stopHeartbeatMonitor();
    this.heartbeatMonitor = setInterval(() => {
      const now = Date.now();
      this.pruneRoomCapabilities(now);
      const staleThreshold = now - this.options.peerTimeout;

      const stalePeers = [];
      this.peers.forEach((peer, peerId) => {
        if (peer.lastSeen < staleThreshold) {
          stalePeers.push({ peerId, roomId: peer.roomId });
        }
      });

      stalePeers.forEach(({ peerId, roomId }) => {
        this.removePeer(peerId, roomId, {
          closeSocket: true,
          closeCode: 4001,
          closeReason: 'Peer timeout',
          reason: 'timeout'
        });
      });
    }, this.options.heartbeatInterval);
  }

  stopHeartbeatMonitor() {
    if (!this.heartbeatMonitor) return;
    clearInterval(this.heartbeatMonitor);
    this.heartbeatMonitor = null;
  }

  getStats() {
    return {
      path: this.options.path,
      localOnly: this.options.localOnly,
      totalRooms: this.rooms.size,
      totalPeers: this.peers.size,
      maxPeersPerRoom: this.options.maxPeersPerRoom,
      maxPeersTotal: this.options.maxPeersTotal,
      maxRooms: this.options.maxRooms,
      messagesReceived: this.metrics.messagesReceived,
      messagesSent: this.metrics.messagesSent,
      messagesForwarded: this.metrics.messagesForwarded,
      rejectedMessages: this.metrics.rejectedMessages,
      rejectedConnections: this.metrics.rejectedConnections,
      uptime: Date.now() - this.metrics.startedAt,
      rooms: Array.from(this.rooms.entries()).map(([roomId, peers]) => ({
        roomId,
        peerCount: peers.size,
        peers: Array.from(peers),
        virtualPeers: this.getVirtualPeersForRoom(roomId).map((peer) => peer.peerId)
      })),
      virtualPeers: this.virtualPeers.map((peer) => ({
        peerId: peer.peerId,
        metadata: sanitizeMetadata(
          typeof peer.getMetadata === 'function' ? peer.getMetadata() : peer.metadata
        )
      }))
    };
  }

  close() {
    this.stopHeartbeatMonitor();
    const openPeers = Array.from(this.peers.values());
    this.rooms.clear();
    this.peers.clear();

    for (const peer of openPeers) {
      this.sendMessage(peer.ws, { type: 'server-shutdown', timestamp: Date.now() });
      try {
        peer.ws.close();
      } catch {
        // Ignore close failures.
      }
    }

    this.wss.close();
  }
}

export default SignalingServer;
