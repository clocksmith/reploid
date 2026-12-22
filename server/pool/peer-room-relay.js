/**
 * @fileoverview A peer room's relay routes with this deployment's limits: what the coordinator (routes.js), the hosted
 * room objects (server/cloudflare/api) and the relay a computer serves itself (direct-room.js) all register.
 */
import { POOL_CONFIG } from './config.js';
import { hashJson } from './hash.js';
import { asyncRoute } from './http-admission.js';
import { registerPeerRoomRoutes, relayPageResponse } from './routes/peer-rooms.js';

const deploymentSignalingConfig = POOL_CONFIG.deployment?.signaling || {};
const MAX_PEER_ROOM_PAYLOAD_BYTES = Number(process.env.POOL_MAX_PEER_ROOM_PAYLOAD_BYTES || deploymentSignalingConfig.maxPeerRoomPayloadBytes || 64 * 1024);
const MAX_PEER_ROOM_MESSAGES_PER_POLL = Number(process.env.POOL_MAX_PEER_ROOM_MESSAGES_PER_POLL || deploymentSignalingConfig.maxPeerRoomMessagesPerPoll || 100);
const MAX_PEER_ROOM_MESSAGE_TTL_MS = Number(process.env.POOL_PEER_ROOM_MESSAGE_TTL_MS || deploymentSignalingConfig.peerRoomMessageTtlMs || 2 * 60 * 1000);
const PEER_ROOM_MESSAGE_TYPES = new Set([
  'provider-advert-request',
  'provider-advert',
  'peer-run-request',
  'peer-run-accepted',
  'webrtc-signal',
  'relay-ack'
]);

const jsonByteLength = (value) => Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');

/** `router` needs only `get(path, handler)` and `post(path, handler)` with Express's request and response. */
export function registerPeerRoomRelay(router, { store }) {
  registerPeerRoomRoutes(router, { store, asyncRoute, peerRoomMessageTypes: PEER_ROOM_MESSAGE_TYPES,
    maxPeerRoomPayloadBytes: MAX_PEER_ROOM_PAYLOAD_BYTES, maxPeerRoomMessagesPerPoll: MAX_PEER_ROOM_MESSAGES_PER_POLL,
    maxPeerRoomMessageTtlMs: MAX_PEER_ROOM_MESSAGE_TTL_MS, jsonByteLength, hashJson, relayPageResponse });
}
