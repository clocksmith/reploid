/**
 * A dedicated, reliable WebRTC channel between a requester and one provider for one signed Pack job, opened through a
 * peer room: the requester asks with a signed connection ticket, the provider answers ready, and the two exchange
 * offer, answer and candidates in the room. A browser tab and a Node server both open it; each supplies the room bus,
 * its RTCPeerConnection and the ticket signer.
 */
import { createRoomSignaling, postRoomMessage } from './room-signaling.js';
import { createP2PTransport } from './p2p-transport.js';
import { createPackJobDataChannel } from './peer-pack-job-channel.js';

const CLOCK_SKEW_MS = 30000;
const assert = (ok, message) => { if (!ok) throw new Error(`Operation room: ${message}`); };

/**
 * One side of an assignment's channel. `install(bus)` runs once the channel opens. `sessionId` keys its signaling: the
 * connection ticket's hash, new for each connection, so a reconnect for the same assignment never takes the earlier
 * connection's signals, which the room relay may deliver again. Without one it is the assignment (older pages).
 */
export function openOperationConnection({ channel, roomId, assignmentId, sessionId = assignmentId, localPeerId, remotePeerId, initiator,
  rtcConfig, policy, install, RTCPeerConnectionImpl }) {
  const signaling = createRoomSignaling({ roomId, sessionId, localPeerId, remotePeerId, sharedChannel: channel });
  let bus;
  const transport = createP2PTransport({ signaling, initiator, rtcConfig, dataChannelLabel: policy.dataChannelLabel,
    dataChannelOptions: { ordered: true }, maxPendingRemoteIceCandidates: policy.maxPendingIce, pendingRemoteIceTtlMs: policy.pendingIceMs,
    ...(RTCPeerConnectionImpl ? { RTCPeerConnectionImpl } : {}),
    onDataChannel(dataChannel) {
      const opened = () => { bus = createPackJobDataChannel({ channel: dataChannel, maxTransferBytes: policy.maxChannelBytes,
        timeoutMs: policy.channelTimeoutMs }); install?.(bus); };
      if (dataChannel.readyState === 'open') opened(); else dataChannel.addEventListener('open', opened, { once: true });
    } });
  return { transport, get bus() { return bus; }, close() { bus?.close(); transport.close(); signaling.close(); } };
}

/**
 * The requester's side: asks `providerId` in the room with the ticket `createTicket({ assignment })` signs, waits for
 * its ready answer, then connects. Returns `{ bus, close }`; everything it opened closes on failure or abort.
 *
 * With `currentAdvert`, the ticket names the provider's advert as the room shows it now, not the one the job was
 * signed against: a provider admits a connection only for an advert it issued and that has not expired, and a job
 * outlives both its advert and a provider restart. Only the ticket changes; the signed job is sent as it was.
 * `verifyAdvert(advert)` must resolve only for an advert `providerId` signed: anyone in the room can post one.
 */
export async function connectOperationProvider({ roomId, roomBusFactory, rtcConfig, policy, createTicket, providerId, assignment,
  signal, RTCPeerConnectionImpl, currentAdvert = false, verifyAdvert = null }) {
  assert(typeof roomBusFactory === 'function' && typeof createTicket === 'function' && rtcConfig, 'room, ticket signer and RTC configuration required');
  assert(!currentAdvert || typeof verifyAdvert === 'function', 'a current advert needs its signature checked');
  // This connection's handshake is all it reads: a relay bus skips the room's earlier messages (allowing for clock skew).
  const channel = roomBusFactory({ roomId, role: 'requester', localPeerId: assignment.requesterId, since: Date.now() - CLOCK_SKEW_MS });
  let peer, timer, handler, rejectAcknowledgement, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer); channel.removeEventListener('message', handler); signal?.removeEventListener('abort', abort);
    peer?.close(); channel.close();
  };
  const abort = () => { rejectAcknowledgement?.(signal.reason); close(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const advertHash = currentAdvert ? await latestAdvert(channel, roomId, providerId, policy.connectionMs, signal, verifyAdvert) : assignment.providerAdvertHash;
    const ticket = await createTicket({ assignment: { ...assignment, providerAdvertHash: advertHash } });
    signal?.throwIfAborted();
    let session = assignment.assignmentId;
    const acknowledged = new Promise((resolve, reject) => {
      rejectAcknowledgement = reject;
      timer = setTimeout(() => reject(new Error('Other computer did not connect')), policy.connectionMs);
      handler = event => {
        const message = event.data;
        const body = message?.body;
        if (message?.roomId !== roomId || message.type !== 'peer-run-accepted' || body?.schema !== 'reploid.peer.operation-ready/v1'
          || body.assignmentId !== assignment.assignmentId || body.providerId !== providerId) return;
        // A provider that names the ticket accepted this one; an acceptance of an earlier ticket is not this one's.
        if (body.ticketHash !== undefined && body.ticketHash !== ticket.messageHash) return;
        if (body.session === 'ticket' && body.ticketHash === ticket.messageHash) session = ticket.messageHash;
        resolve();
      };
      channel.addEventListener('message', handler);
    });
    acknowledged.catch(() => {});
    await postRoomMessage(channel, roomId, 'peer-run-request', { schema: 'reploid.peer.operation-connect/v1', requesterId: assignment.requesterId,
      ticket, session: 'ticket' });
    await acknowledged;
    signal?.throwIfAborted();
    clearTimeout(timer); channel.removeEventListener('message', handler);
    peer = openOperationConnection({ channel, roomId, assignmentId: assignment.assignmentId, sessionId: session, localPeerId: assignment.requesterId,
      remotePeerId: providerId, initiator: true, rtcConfig, policy, RTCPeerConnectionImpl });
    await peer.transport.connect();
    signal?.throwIfAborted();
    assert(peer.bus, 'operation channel did not open');
    // Connected: from here only the caller's close ends it.
    signal?.removeEventListener('abort', abort);
    return { bus: peer.bus, close };
  } catch (error) { close(); throw error; }
}

/** The hash of the advert `providerId` signed and answers with when asked in the room now; others are ignored. */
function latestAdvert(channel, roomId, providerId, timeoutMs, signal, verifyAdvert) {
  return new Promise((resolve, reject) => {
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); channel.removeEventListener('message', heard); signal?.removeEventListener('abort', aborted);
      error ? reject(error) : resolve(value);
    };
    const heard = event => {
      const advert = event.data?.roomId === roomId && event.data.type === 'provider-advert' ? event.data.body?.advert : null;
      // More than half its lifetime left, as the provider's answer to this request has: an earlier advert the room
      // delivers again may lapse before the provider reads the ticket.
      const lifetime = Date.parse(advert?.expiresAt) - Date.parse(advert?.createdAt);
      if (advert?.fromPeerId !== providerId || typeof advert.messageHash !== 'string'
        || !(Date.parse(advert.expiresAt) - Date.now() > lifetime / 2)) return;
      Promise.resolve(verifyAdvert(advert)).then(() => finish(null, advert.messageHash), () => {});
    };
    const aborted = () => finish(signal.reason);
    if (signal?.aborted) { reject(signal.reason); return; }
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Other computer did not answer in the room')), timeoutMs);
    channel.addEventListener('message', heard);
    signal?.addEventListener('abort', aborted, { once: true });
    Promise.resolve(postRoomMessage(channel, roomId, 'provider-advert-request', { schema: 'reploid.peer.operation-discovery/v1' }))
      .catch(error => finish(error));
  });
}
