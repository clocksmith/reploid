/**
 * @fileoverview How this server reaches a computer it is paired with: it asks the address its saved contact names
 * (contacts.js), one signed question at a time (direct-messages.js), and opens one WebRTC channel for the attempt. No
 * room, relay, STUN or TURN server takes part, so both computers must be on one LAN or owned overlay network.
 */
import { setTimeout as delay } from 'node:timers/promises';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { createP2PTransport } from '../../shared/pool/p2p-transport.js';
import { verifyPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { createPackJobDataChannel } from '../../shared/pool/peer-pack-job-channel.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { createNativeRtcAdapter, NATIVE_CLOSE_DELAY_MS } from '../native-rtc-adapter.js';
import { hostOnly, readAnswer, signAdvertRequest, signConnectRequest } from './direct-messages.js';
import { ask } from './signed-http.js';

const { operationNetwork: network, peerJobs: policy } = config;
// How soon a computer that did not answer is asked again: it may be restarting.
const RETRY_MS = 500;
// With no servers to ask, a computer lists its own addresses in a fraction of a second.
const GATHER_MS = 5000;

/** The connection's description once it lists every address. */
const gathered = connection => new Promise((resolve, reject) => {
  const finish = error => {
    clearTimeout(timer);
    connection.removeEventListener('icegatheringstatechange', check);
    if (error) reject(error); else resolve(connection.localDescription.sdp);
  };
  const check = () => { if (connection.iceGatheringState === 'complete') finish(); };
  const timer = setTimeout(() => finish(new Error('Listing this computer\'s addresses took too long')), GATHER_MS);
  timer.unref();
  connection.addEventListener('icegatheringstatechange', check);
  check();
});

/**
 * One channel for signed job messages, made from one whole offer and one whole answer. The asking side passes no `offer`:
 * `exchange(offer)` sends its own and resolves with the answer. The answering side passes the `offer` it took, and
 * `exchange(answer)` takes its answer. `install(bus)` runs once the channel opens.
 */
export function openDirectChannel({ offer = null, exchange, install = () => {}, RTCPeerConnectionImpl }) {
  let bus = null, take = () => {};
  const whole = async () => hostOnly(await gathered(transport.getPeerConnection()));
  const describe = (kind, sdp) => take({ type: kind, payload: { type: kind, sdp } });
  const signaling = {
    subscribe(listener) {
      take = listener;
      if (offer) queueMicrotask(() => describe('offer', offer));
      return () => { take = () => {}; };
    },
    sendOffer: async () => describe('answer', await exchange(await whole())),
    sendAnswer: async () => exchange(await whole()),
    // Every address is in the description itself.
    sendIceCandidate: async () => {}
  };
  const transport = createP2PTransport({ signaling, initiator: !offer, rtcConfig: { iceServers: [] }, RTCPeerConnectionImpl,
    dataChannelLabel: network.dataChannelLabel, dataChannelOptions: { ordered: true },
    onDataChannel(channel) {
      const opened = () => { bus = createPackJobDataChannel({ channel, maxTransferBytes: network.maxChannelBytes, timeoutMs: network.channelTimeoutMs }); install(bus); };
      if (channel.readyState === 'open') opened(); else channel.addEventListener('open', opened, { once: true });
    } });
  return { open: () => transport.connect(), get bus() { return bus; }, close() { bus?.close(); transport.close(); } };
}

/** `RTCPeerConnectionImpl` with standard channels and a close that cannot crash. */
export const directPeerConnection = RTCPeerConnectionImpl => {
  if (typeof RTCPeerConnectionImpl !== 'function') throw new TypeError('A direct connection needs native WebRTC (RTCPeerConnectionImpl)');
  return createNativeRtcAdapter({ RTCPeerConnection: RTCPeerConnectionImpl }, { safeClose: true }).RTCPeerConnection;
};

/** An answer that does not check out is not asked for again. */
const verified = async checking => { try { return await checking; } catch (error) { throw Object.assign(new Error(error.message, { cause: error }), { refused: true }); } };
// 409: the provider restarted since its advert, or is still connected for another job.
const isFinal = ({ refused, status }) => refused === true || (status < 500 && status !== 409);

/** Repeats `turn(signal)` while the other computer may be restarting, for one connection time at most. */
async function persist(turn, signal) {
  const limit = AbortSignal.timeout(network.connectionMs), either = signal ? AbortSignal.any([signal, limit]) : limit;
  for (let last = null; ;) {
    try { return await turn(either); }
    catch (error) {
      signal?.throwIfAborted();
      if (isFinal(error)) throw error;
      const cause = last ?? error;
      if (limit.aborted) throw new Error(`Other computer ${cause.status ? 'refused' : 'did not answer'}: ${cause.cause?.code ?? cause.message}`, { cause });
      last = error;
    }
    await delay(RETRY_MS, undefined, { signal: either }).catch(() => { /* stopped or out of time: the next turn says so */ });
  }
}

/**
 * The durable executor's connector (pack-executor.js) for the providers in `contacts`, signing as `identity`.
 * `currentAdvert({ providerId, contact })` asks for the provider's signed advert, which a job names when it is
 * submitted; `contact` asks at an address that is not saved yet.
 */
export function createPairedConnector({ identity, contacts, RTCPeerConnectionImpl }) {
  const NativePeerConnection = directPeerConnection(RTCPeerConnectionImpl);
  const contactOf = providerId => contacts.get(providerId) ?? (() => { throw new Error('No saved contact reaches this provider'); })();
  const readAdvert = async ({ address, providerId }, signal) => verified(verifyPackPeerMessage(
    await ask(address, await signAdvertRequest(identity, providerId), { signal }), { type: PEER_MESSAGE_TYPES.PROVIDER_ADVERT, sender: providerId, policy }));
  const connector = async ({ providerId, assignment, signal }) => {
    const contact = contactOf(providerId);
    signal?.throwIfAborted();
    const channel = openDirectChannel({ RTCPeerConnectionImpl: NativePeerConnection, exchange: offer => persist(async asking => {
      // Each request names an advert the provider gave just now, so one that restarted can tell it from an older one.
      const { messageHash } = await readAdvert(contact, asking);
      const request = await signConnectRequest(identity, providerId, { assignmentId: assignment.assignmentId, advertHash: messageHash, offer });
      return verified(readAnswer(await ask(contact.address, request, { signal: asking }), { identity, request }));
    }, signal) });
    const abort = () => channel.close();
    signal?.addEventListener('abort', abort, { once: true });
    try { await channel.open(); } catch (error) { channel.close(); signal?.throwIfAborted(); throw error; }
    finally { signal?.removeEventListener('abort', abort); }
    // wrtc 0.10 ends the process when a connection is torn down in the turn its channel opened: the close waits a moment.
    let closing = null;
    return { bus: channel.bus, close: () => closing ??= delay(NATIVE_CLOSE_DELAY_MS).then(() => channel.close()) };
  };
  connector.currentAdvert = async ({ providerId, contact = contactOf(providerId), signal } = {}) => persist(asking => readAdvert(contact, asking), signal);
  return connector;
}
