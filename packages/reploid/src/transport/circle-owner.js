// Invite management runs only on the verified WebRTC connection to the paired computer.
import { ownerPairingRequestId, ownerParticipantId } from './owner-pairing.js';
import { circleInviteToken } from './circle-join.js';

export const CIRCLE_OWNER_REQUEST = 'reploid:circle-owner-request';
export const CIRCLE_OWNER_RESULT = 'reploid:circle-owner-result';
const replies = new WeakMap();
// A full invite store can exceed the 64 KiB WebRTC frame limit.
const PAGE_SIZE = 32;
const MAX_INVITES = 256;

function sameConnection(transport, peer, binding) {
  const current = transport.getPeerBinding(peer);
  return !!current?.local && !!current.remote && current.local === binding.local && current.remote === binding.remote;
}

function appendInvitePage(rows, { result, offset, more }) {
  if (!Array.isArray(result) || offset !== rows.length || typeof more !== 'boolean'
    || result.length > PAGE_SIZE || (more && result.length !== PAGE_SIZE)
    || rows.length + result.length > MAX_INVITES) throw Error('Incomplete invite list.');
  rows.push(...result);
  return !more;
}

/** Recheck identity and channel before the synchronous owner operation and again before sending a token. */
export function receiveCircleOwnerCommands({ transport, verifyPeer, currentPeer, isOwner, handle }) {
  const pending = new Set();
  transport.onMessage(CIRCLE_OWNER_REQUEST, (peer, frame) => {
    const requestId = frame?.requestId;
    if (!ownerPairingRequestId(requestId) || pending.size >= 8) return;
    const key = `${peer}:${requestId}`;
    if (pending.has(key)) return;
    const binding = transport.getPeerBinding(peer);
    if (!binding) return;
    pending.add(key);
    void (async () => {
      const participant = await verifyPeer(peer, AbortSignal.timeout(5000));
      const current = () => ownerParticipantId(participant) && currentPeer(peer) === participant
        && sameConnection(transport, peer, binding);
      if (!current()) return;
      let result;
      try {
        if (isOwner(participant)) result = handle(frame.command);
      } catch { /* Store errors and request details stay on the host. */ }
      if (!current()) return;
      if (result === undefined || !isOwner(participant)) {
        transport.sendToPeer(peer, CIRCLE_OWNER_RESULT, { requestId, ok: false });
      } else if (Array.isArray(result)) {
        for (let offset = 0; offset < result.length || offset === 0; offset += PAGE_SIZE) {
          const page = result.slice(offset, offset + PAGE_SIZE);
          if (!current() || !transport.sendToPeer(peer, CIRCLE_OWNER_RESULT, {
            requestId, ok: true, offset, more: offset + page.length < result.length, result: page
          })) return;
        }
      } else transport.sendToPeer(peer, CIRCLE_OWNER_RESULT, { requestId, ok: true, result });
    })().catch(() => { /* Unverified or disconnected peers receive no reply. */ }).finally(() => pending.delete(key));
  });
}

/** Never retry a mutation on another connection. A caller may refresh the list after a lost reply. */
export async function requestCircleOwner({ transport, currentPeer, hostPeer, hostParticipantId, command,
  signal = AbortSignal.timeout(10000) }) {
  const binding = transport.getPeerBinding(hostPeer);
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (!binding || !ownerParticipantId(hostParticipantId) || currentPeer(hostPeer) !== hostParticipantId
      || !sameConnection(transport, hostPeer, binding)) throw Error('The paired computer connection changed.');
  };
  assertCurrent();
  let waiting = replies.get(transport);
  if (!waiting) {
    waiting = new Map();
    replies.set(transport, waiting);
    transport.onMessage(CIRCLE_OWNER_RESULT, (peer, frame) => waiting.get(frame?.requestId)?.(peer, frame));
  }
  const requestId = crypto.randomUUID(), rows = [];
  return new Promise((resolve, reject) => {
    const abort = () => finish(signal.reason);
    const finish = (error, value) => {
      waiting.delete(requestId);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value);
    };
    waiting.set(requestId, (peer, frame) => {
      if (peer !== hostPeer) return;
      try {
        assertCurrent();
        if (frame.ok !== true) throw Error('The paired computer declined the invite request.');
        const value = frame.result;
        if (command.op === 'circle-invites.list') {
          if (appendInvitePage(rows, frame)) finish(null, rows);
          return;
        }
        if (command.op === 'circle-invites.issue' && (!circleInviteToken(value?.token) || value.hostPeerId !== hostParticipantId)) {
          throw Error('The invitation does not match the paired computer.');
        }
        finish(null, value);
      } catch (error) { finish(error); }
    });
    signal.addEventListener('abort', abort, { once: true });
    try {
      assertCurrent();
      if (!transport.sendToPeer(hostPeer, CIRCLE_OWNER_REQUEST, { requestId, command })) throw Error('The paired computer is unavailable.');
    } catch (error) { finish(error); }
  });
}
