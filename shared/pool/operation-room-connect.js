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
// How long discovery waits for an answer naming its request before taking the newest advert heard (older providers).
const ECHO_GRACE_MS = 2000;
// How many times one connection may move its ticket to a newer advert while it waits to be accepted.
const MAX_TICKET_REPLACEMENTS = 3;
// How soon a discovery request the relay refused is sent again: a provider serving its own relay may be restarting.
const ASK_RETRY_MS = 500;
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
  let peer, timer, handler, rejectAcknowledgement, closed = false, stopWatching = () => {};
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer); channel.removeEventListener('message', handler); stopWatching(); signal?.removeEventListener('abort', abort);
    peer?.close(); channel.close();
  };
  const abort = () => { rejectAcknowledgement?.(signal.reason); close(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    // One watcher from discovery until acceptance, so no advert the room delivers meanwhile is missed.
    const adverts = currentAdvert ? watchProviderAdverts(channel, roomId, providerId, verifyAdvert) : null;
    stopWatching = () => adverts?.stop();
    const chosen = adverts ? await adverts.discover(policy.connectionMs, signal) : null;
    let ticket = await createTicket({ assignment: { ...assignment, providerAdvertHash: chosen ? chosen.messageHash : assignment.providerAdvertHash } });
    signal?.throwIfAborted();
    let session = assignment.assignmentId, accepted = false;
    const acknowledged = new Promise((resolve, reject) => {
      rejectAcknowledgement = reject;
      timer = setTimeout(() => reject(new Error('Other computer did not connect')), policy.connectionMs);
      handler = event => {
        const message = event.data;
        const body = message?.body;
        if (message?.roomId !== roomId || message.type !== 'peer-run-accepted' || body?.schema !== 'reploid.peer.operation-ready/v1'
          || body.assignmentId !== assignment.assignmentId || body.providerId !== providerId) return;
        // A provider that names the ticket accepted this one: only the ticket last sent counts, since the provider
        // closes an earlier ticket's connection when a newer one arrives.
        if (body.ticketHash !== undefined && body.ticketHash !== ticket.messageHash) return;
        if (body.session === 'ticket' && body.ticketHash === ticket.messageHash) session = ticket.messageHash;
        accepted = true;
        resolve();
      };
      channel.addEventListener('message', handler);
    });
    acknowledged.catch(() => {});
    const request = sent => postRoomMessage(channel, roomId, 'peer-run-request', { schema: 'reploid.peer.operation-connect/v1',
      requesterId: assignment.requesterId, ticket: sent, session: 'ticket' });
    await request(ticket);
    if (adverts) {
      // The advert taken may be one the room replayed from a provider that has since restarted, which refuses its
      // ticket. The newest advert the provider signs before this connection is accepted gets a ticket of its own, a
      // bounded number of times, under the same deadline. A ticket replaces the current one only as it is sent: an
      // acceptance that comes while the next is being signed still counts, and then the next is not sent.
      let ticketed = chosen, replacements = 0, replacing = Promise.resolve();
      const replace = () => {
        replacing = replacing.then(async () => {
          const target = adverts.newest();
          if (closed || accepted || !adverts.ahead(target, ticketed) || replacements >= MAX_TICKET_REPLACEMENTS) return;
          replacements += 1;
          const next = await createTicket({ assignment: { ...assignment, providerAdvertHash: target.messageHash } });
          if (closed || accepted) return;
          ticket = next; ticketed = target;
          await request(next);
        }).catch(error => rejectAcknowledgement?.(error));
      };
      adverts.onNewer(replace);
      replace();
    }
    await acknowledged;
    signal?.throwIfAborted();
    clearTimeout(timer); channel.removeEventListener('message', handler); stopWatching();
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

/**
 * The current advert `providerId` signed, asked for in the room as a connection asks: the answer to this request,
 * or the newest heard after ECHO_GRACE_MS from a provider on an older build. `verifyAdvert` as for a connection.
 * For a caller that knows only who the provider is and where it signals, such as a saved contact.
 */
export async function requestProviderAdvert({ roomId, roomBusFactory, providerId, verifyAdvert, localPeerId, timeoutMs, signal }) {
  assert(typeof roomBusFactory === 'function' && typeof verifyAdvert === 'function' && typeof providerId === 'string', 'room, provider and advert check required');
  // Before the channel exists: opening a relay bus starts its first poll.
  signal?.throwIfAborted();
  const channel = roomBusFactory({ roomId, role: 'requester', localPeerId, since: Date.now() - CLOCK_SKEW_MS });
  const adverts = watchProviderAdverts(channel, roomId, providerId, verifyAdvert);
  try { return await adverts.discover(timeoutMs, signal); } finally { adverts.stop(); channel.close(); }
}

/**
 * Watches the room for adverts `providerId` signed with more than half their lifetime left (an earlier advert the
 * room delivers again may lapse before the provider reads the ticket). `discover` asks the room and resolves with
 * the advert that answers this request by its id, so one replayed from before a provider restart is not taken for
 * it; a provider on an older build names none, so after ECHO_GRACE_MS the newest heard is taken. `newest` is the
 * best heard so far, and `onNewer` is called whenever it changes. Adverts rank by their signed time, except that
 * once the answer is heard nothing that arrived before it counts, whatever its stamp: the answer is newer than what
 * the room replayed before it. Rank goes by arrival, not by when a verification finishes.
 */
function watchProviderAdverts(channel, roomId, providerId, verifyAdvert) {
  const requestId = crypto.randomUUID();
  let stopped = false, newest = null, answer = null, answerAt = -1, arrivals = 0, onNewer = () => {}, onHeard = () => {};
  const arrivedAt = new WeakMap();
  const before = advert => answer !== null && advert !== answer && arrivedAt.get(advert) < answerAt;
  // Whether `a` is to be preferred over `b`.
  const ahead = (a, b) => {
    if (!b) return true;
    if (a === b || before(a)) return false;
    if (before(b)) return true;
    return Date.parse(a.createdAt) > Date.parse(b.createdAt);
  };
  const heard = event => {
    const advert = event.data?.roomId === roomId && event.data.type === 'provider-advert' ? event.data.body?.advert : null;
    const lifetime = Date.parse(advert?.expiresAt) - Date.parse(advert?.createdAt);
    if (advert?.fromPeerId !== providerId || typeof advert.messageHash !== 'string'
      || !(Date.parse(advert.expiresAt) - Date.now() > lifetime / 2)) return;
    const answers = event.data.body?.requestId === requestId, arrival = arrivals++;
    Promise.resolve(verifyAdvert(advert)).then(() => {
      if (stopped) return;
      arrivedAt.set(advert, arrival);
      if (answers && !answer) { answer = advert; answerAt = arrival; }
      const changed = ahead(advert, newest);
      if (changed) newest = advert;
      onHeard();
      if (changed) onNewer();
    }, () => {});
  };
  channel.addEventListener('message', heard);
  return {
    newest: () => newest,
    ahead,
    onNewer(fn) { onNewer = fn; },
    stop() { stopped = true; channel.removeEventListener('message', heard); },
    discover(timeoutMs, signal) {
      return new Promise((resolve, reject) => {
        let settled = false, grace = null, retry = null;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer); clearTimeout(grace); clearTimeout(retry); onHeard = () => {}; signal?.removeEventListener('abort', aborted);
          error ? reject(error) : resolve(value);
        };
        const aborted = () => finish(signal.reason);
        if (signal?.aborted) { reject(signal.reason); return; }
        const timer = setTimeout(() => finish(new Error('Other computer did not answer in the room')), timeoutMs);
        onHeard = () => {
          if (answer) { finish(null, newest); return; }
          grace ??= setTimeout(() => finish(null, newest), ECHO_GRACE_MS);
        };
        signal?.addEventListener('abort', aborted, { once: true });
        // Until the deadline, a request the relay could not take is sent again.
        const ask = () => Promise.resolve(postRoomMessage(channel, roomId, 'provider-advert-request', { schema: 'reploid.peer.operation-discovery/v1', requestId }))
          .catch(() => { if (!settled) retry = setTimeout(ask, ASK_RETRY_MS); });
        ask();
      });
    }
  };
}
