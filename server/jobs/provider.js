/**
 * @fileoverview A Node server as a Pack provider: the providing side of openDurablePackJobs (compose.js). One private
 * directory holds its signing identity and job journal (provider-state.js), so a provider that restarts with the same
 * directory signs as the same peer and answers from the attempts it recorded. The caller runs one at a time on a directory
 * (provider-hold.js): a second would report the first one's running job as stopped. It signals in a peer `room`,
 * { roomId, sdk | roomBusFactory, rtcConfig, RTCPeerConnectionImpl }, the room's own hosted relay (`sdk`) or a room this
 * server serves (server/pool/direct-room.js), and connects to each requester over the native WebRTC module it passes
 * (@roamhq/wrtc's RTCPeerConnection), made standard here as operation-connect.js does for the requester. The entry
 * supplies the models it offers, its `executor`, what it observes of itself and its own admission: calling `start()`
 * is its explicit participation, and discovery alone never executes anything.
 */
import { createPeerRoomBusFactory } from '../../shared/pool/peer-rendezvous.js';
import { createOperationRoomProvider } from '../../shared/pool/operation-room-network.js';
import { createNativeRtcAdapter } from '../native-rtc-adapter.js';
import { openPackProviderState } from './provider-state.js';

export async function openDurablePackProvider({ directory, room, models, executor, observeCapabilities, authorize,
  admitRequester, adapterResolver = null, onError = () => {} }) {
  const { roomId, sdk = null, rtcConfig, RTCPeerConnectionImpl } = room || {};
  let { roomBusFactory = null } = room || {};
  if (typeof roomId !== 'string' || !roomId) throw new TypeError('A provider needs the room it signals in');
  if (!roomBusFactory && sdk) roomBusFactory = createPeerRoomBusFactory({ sdk, relay: 'server' });
  if (!roomBusFactory) throw new TypeError('A provider room needs an sdk or a roomBusFactory');
  if (typeof RTCPeerConnectionImpl !== 'function') throw new TypeError('A Node provider needs native WebRTC (RTCPeerConnectionImpl)');
  if (!rtcConfig || typeof rtcConfig !== 'object') throw new TypeError('A Node provider needs an RTC configuration');
  // Native channels made standard at the host boundary: unset limits, drain events and a close that cannot crash.
  const NativePeerConnection = createNativeRtcAdapter({ RTCPeerConnection: RTCPeerConnectionImpl }, { safeClose: true }).RTCPeerConnection;
  const state = await openPackProviderState({ directory });
  let provider;
  try {
    provider = createOperationRoomProvider({ roomId, roomBusFactory, identity: state.identity, models, journal: state.journal,
      rtcConfig, RTCPeerConnectionImpl: NativePeerConnection, observeCapabilities, authorize, admitRequester, adapterResolver, executor, onError });
  } catch (error) { state.journal.close?.(); throw error; }
  return Object.freeze({
    providerId: state.identity.keyId,
    start: () => provider.start(),
    getState: () => provider.getState(),
    async close() { try { await provider.close(); } finally { state.journal.close?.(); } }
  });
}
