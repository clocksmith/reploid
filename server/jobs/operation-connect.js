/**
 * How this Node server reaches a Pack job's provider: through a peer room, with a connection ticket it signs with its
 * own requester key, over native WebRTC. The durable executor opens one connection per attempt (pack-executor.js).
 */
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { connectOperationProvider, requestProviderAdvert } from '../../shared/pool/operation-room-connect.js';
import { createPackPeerConnection, verifyPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { createPeerRoomBusFactory } from '../../shared/pool/peer-rendezvous.js';
import { createPoolSdk } from '../../shared/pool/sdk.js';
import { createNativeRtcAdapter, NATIVE_CLOSE_DELAY_MS } from '../native-rtc-adapter.js';

/**
 * Room messages travel on `roomBusFactory`, or on the hosted relay `sdk` (shared/pool/sdk.js) reaches, as a page's do.
 * `RTCPeerConnectionImpl` is native WebRTC, such as @roamhq/wrtc's. `rtcConfig` is an RTC configuration, or a function
 * that resolves one for each attempt, such as server/native-rtc-auto.js's renewing relay credentials. `contacts`
 * (server/jobs/contacts.js) gives, for a provider this server was paired with, the relay and room where it signals,
 * such as its own (server/pool/direct-room.js): a provider with a contact is reached there, any other in `roomId`.
 * With contacts, the room is optional.
 */
export function createProviderConnector({ identity, roomId = null, roomBusFactory = null, sdk = null, contacts = null, rtcConfig,
  RTCPeerConnectionImpl, policy = config.operationNetwork, jobPolicy = config.peerJobs }) {
  if (!roomBusFactory && sdk) roomBusFactory = createPeerRoomBusFactory({ sdk, relay: 'server' });
  // Where `providerId` signals: its saved contact's relay and room, or the default room; and how to leave it.
  const reach = (providerId, contact = contacts?.get(providerId)) => {
    if (!contact) {
      if (!roomBusFactory) throw new Error('No contact or room reaches this provider');
      return { room: { roomId, roomBusFactory }, leave() {} };
    }
    // Made for each attempt: a room bus factory holds no connection, and a contact's address may change. Leaving ends the
    // requests an address that took them never answered, which would keep this process from exiting.
    const requests = new AbortController();
    const sdk = createPoolSdk({ baseUrl: contact.relayBaseUrl, authTokenProvider: async () => null, signal: requests.signal });
    return { room: { roomId: contact.roomId, roomBusFactory: createPeerRoomBusFactory({ sdk, relay: 'server' }) }, leave: () => requests.abort() };
  };
  // Native WebRTC's channels are made standard here, at the host boundary: unset limits and drain events.
  const NativePeerConnection = typeof RTCPeerConnectionImpl === 'function'
    ? createNativeRtcAdapter({ RTCPeerConnection: RTCPeerConnectionImpl }, { safeClose: true }).RTCPeerConnection : RTCPeerConnectionImpl;
  const room = typeof roomBusFactory === 'function' && typeof roomId === 'string' && roomId.length > 0;
  if (typeof identity?.keyId !== 'string' || typeof RTCPeerConnectionImpl !== 'function' || !(room || typeof contacts?.get === 'function')
    || (roomBusFactory && !room)) throw new TypeError('identity, a room or contacts, and native WebRTC are required');
  if (!rtcConfig) throw new TypeError('an RTC configuration is required');
  const open = async (room, { providerId, assignment, signal }) => connectOperationProvider({ ...room, policy,
    // A cancelled attempt asks for no relay credentials.
    rtcConfig: typeof rtcConfig === 'function' ? (signal?.throwIfAborted(), await rtcConfig()) : rtcConfig,
    // A durable attempt reconnects long after its advert, perhaps to a provider that restarted: ask for the current one.
    providerId, assignment, signal, RTCPeerConnectionImpl: NativePeerConnection, currentAdvert: true,
    verifyAdvert: verifyAdvert(providerId),
    createTicket: ({ assignment: value }) => createPackPeerConnection({ assignment: value, policy: jobPolicy, identity }) });
  const verifyAdvert = providerId => advert => verifyPackPeerMessage(advert, { type: PEER_MESSAGE_TYPES.PROVIDER_ADVERT, sender: providerId, policy: jobPolicy });
  // wrtc 0.10 ends the process (exit 139) when a connection is torn down in the turn its channel opened, as when a job is
  // cancelled at once: once connected, the whole close waits one short macrotask. Nothing is sent meanwhile; the
  // requester has already stopped.
  const connector = async options => {
    const { room, leave } = reach(options.providerId);
    let connection, closing = null;
    try { connection = await open(room, options); } catch (error) { leave(); throw error; }
    return { bus: connection.bus,
      close: () => closing ??= new Promise(resolve => setTimeout(() => { connection.close(); leave(); resolve(); }, NATIVE_CLOSE_DELAY_MS)) };
  };
  /**
   * The provider's current signed advert, from where it signals: what a job names when it is submitted. `contact` asks
   * at that relay and room instead, to check a contact before it is saved.
   */
  connector.currentAdvert = async ({ providerId, contact, signal } = {}) => {
    const { room, leave } = reach(providerId, contact);
    try {
      return await requestProviderAdvert({ ...room, providerId, verifyAdvert: verifyAdvert(providerId), localPeerId: identity.keyId,
        timeoutMs: policy.connectionMs, signal });
    } finally { leave(); }
  };
  return connector;
}
