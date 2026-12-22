/**
 * @fileoverview The signed messages with which two paired computers connect directly, with no room (direct-connect.js
 * asks, direct-provider.js answers). They are the Pack job messages of any peer (shared/pool/peer-pack-job.js), so each
 * names its sender, its recipient, a nonce and a short life under the sender's signature, and nothing is trusted because
 * of where it arrived.
 *
 * The asker first asks for the provider's signed advert, then signs its whole WebRTC offer together with that advert's
 * hash. The provider signs its whole answer together with the hash of that request, which covers the offer. Both
 * descriptions carry the fingerprint of the certificate their computer must show when the channel opens, so nobody
 * between the two can take a side's place, move a request to another computer or reuse an answer.
 */
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { signPackPeerMessage, verifyPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { refusal } from './signed-http.js';

const { operationNetwork: network, peerJobs: policy } = config;
const ADVERT = 'reploid.peer.direct-advert/v1', CONNECT = 'reploid.peer.direct-connect/v1', ANSWER = 'reploid.peer.direct-answer/v1';
const FIELDS = { [ADVERT]: ['schema'], [CONNECT]: ['schema', 'assignmentId', 'advertHash', 'offer'], [ANSWER]: ['schema', 'requestHash', 'answer'] };
// A message answers for one connection attempt, not for the job it serves.
const LIFE_MS = network.connectionMs + policy.limits.maxClockSkewMs;
const type = PEER_MESSAGE_TYPES.HEARTBEAT;

const say = (identity, recipient, body) => signPackPeerMessage({ identity, type, recipient, body, policy, expiresAt: Date.now() + LIFE_MS });
export const signAdvertRequest = (identity, providerId) => say(identity, providerId, { schema: ADVERT });
export const signConnectRequest = (identity, providerId, { assignmentId, advertHash, offer }) =>
  say(identity, providerId, { schema: CONNECT, assignmentId, advertHash, offer });
export const signAnswer = (identity, request, answer) => say(identity, request.fromPeerId, { schema: ANSWER, requestHash: request.messageHash, answer });

/** `sdp`, once it is whole and names only its computer's own addresses: no candidate from a STUN or TURN server. */
export function hostOnly(sdp) {
  const candidates = typeof sdp === 'string' ? sdp.split(/\r?\n/).filter(line => line.startsWith('a=candidate:')) : [];
  if (!candidates.length || candidates.length > network.maxPendingIce || !candidates.every(line => /^a=candidate:(\S+ ){6}typ host( |$)/.test(line))) {
    throw refusal(400, 'a connection names 1 to 64 addresses of its own computer and no other');
  }
  return sdp;
}

/** `message` once `sender`, or whoever it names, signed it for this computer as one of `schemas`, whole and still valid. */
async function checked(message, { identity, sender = null, schemas }) {
  const signed = await verifyPackPeerMessage(message, { type, recipient: identity.keyId, sender, policy });
  const { body } = signed, fields = schemas.includes(body.schema) ? FIELDS[body.schema] : null;
  if (!fields || Object.keys(body).length !== fields.length || !fields.every(field => typeof body[field] === 'string')) throw new Error('unknown message');
  if (Date.parse(signed.expiresAt) - Date.parse(signed.createdAt) > LIFE_MS) throw new Error('the message lasts too long');
  return signed;
}

/** What a paired computer asks of this one: `{ request, connects }`. Anyone `admits` does not name is refused unread. */
export async function readRequest(message, { identity, admits }) {
  if (admits(message?.fromPeerId) !== true) throw refusal(403, 'this computer does not answer that one');
  let request;
  try { request = await checked(message, { identity, schemas: [ADVERT, CONNECT] }); } catch (error) { throw refusal(400, error.message); }
  const { body } = request, connects = body.schema === CONNECT;
  if (connects) {
    if (!body.assignmentId || body.assignmentId.length > policy.limits.maxIdentityCharacters) throw refusal(400, 'a connection names its assignment');
    hostOnly(body.offer);
  }
  return { request, connects };
}

/** The provider's WebRTC answer to `request`, once it signed that answer to that very request. */
export async function readAnswer(message, { identity, request }) {
  const { body } = await checked(message, { identity, sender: request.toPeerId, schemas: [ANSWER] });
  if (body.requestHash !== request.messageHash) throw new Error('the answer is to another request');
  return hostOnly(body.answer);
}
