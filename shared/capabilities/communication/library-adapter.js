import { resolveConfig } from '../../../packages/reploid/src/config/index.js';
import profile from '../../config/reploid-library.json' with { type: 'json' };
import { getCurrentReploidStorage } from '../../instance.js';
import policy from '../../config/swarm-bootstrap.json' with { type: 'json' };
import { resolveSwarmJoin, resolveSwarmSignalingUrl } from './swarm-join-policy.js';
import { resolveRtcConfig } from '../../pool/p2p-transport.js';
import { createWebSocketIntroductionRoute } from '../../../packages/reploid/src/transport/index.js';
import { isParticipantId } from '../../../packages/reploid/src/contracts/computer-records.js';
import { getPoolRtcConfig } from '../../pool/rtc-config.js';

let relayUnavailable = null;
/** Why new connections are direct-only right now, or null when relay credentials were issued. */
export const relayUnavailableReason = () => relayUnavailable;
function publishRelayState(reason) {
  if (relayUnavailable === reason) return;
  relayUnavailable = reason;
  globalThis.dispatchEvent?.(new CustomEvent('reploid:relay-state', { detail: { directOnly: reason !== null, reason } }));
}

export function createLegacyNetworkOptions(deps = {}, { enabled } = {}) {
  const win = globalThis.window;
  const storage = getCurrentReploidStorage();
  const params = new URLSearchParams(win?.location?.search || '');
  const randomId = () => globalThis.crypto.randomUUID();
  const location = win?.location || { href: 'http://localhost:8000/' };
  const join = resolveSwarmJoin({ location, storage, policy, randomId });
  const bootstrap = globalThis.REPLOID_SWARM_BOOTSTRAP;
  if (bootstrap && (join.scope !== 'private' || join.roomId !== bootstrap.roomId
    || typeof bootstrap.signalingUrl !== 'string' || new URL(bootstrap.signalingUrl).protocol !== 'wss:'
    || !Array.isArray(bootstrap.participants) || !bootstrap.participants.length || bootstrap.participants.length > 256
    || !bootstrap.participants.every(isParticipantId) || deps.config)) {
    throw new Error('Enrolled bootstrap requires its configured private invitation and WSS rendezvous');
  }
  const signalingUrl = resolveSwarmSignalingUrl({ location, policy, join, privateOverride: bootstrap?.signalingUrl || params.get('signaling') });
  if (bootstrap && typeof bootstrap.relayEndpoint !== 'string') throw new Error('Enrolled bootstrap requires an explicit enrolled HTTPS relay endpoint');
  const relayEndpoint = bootstrap && new URL(bootstrap.relayEndpoint);
  if (relayEndpoint && (relayEndpoint.protocol !== 'https:' || relayEndpoint.pathname !== '/rtc-config/enrolled'
    || relayEndpoint.username || relayEndpoint.password || relayEndpoint.search || relayEndpoint.hash)) {
    throw new Error('Enrolled bootstrap requires an explicit enrolled HTTPS relay endpoint');
  }
  const enrolledRelay = bootstrap ? { endpoint: relayEndpoint.href, forceRelay: bootstrap.forceRelay === true,
    participants: new Set(bootstrap.participants), metadataOrigin: new URL(location.href).origin } : null;
  const config = deps.config || resolveConfig({ profile: profile.profile, overrides: {
    mesh: { enabled: enabled === undefined ? true : enabled, roomId: join.roomId },
    webrtc: { signalingUrl, broadcastRoomId: join.roomId, transportOrder: ['webrtc'] }
  } });
  return {
    ...deps, config, ...(enrolledRelay ? { enrolledRelay } : {}), rtcConfig: deps.rtcConfig || resolveRtcConfig(),
    // Published deployment policy owns the public bootstrap identities. Private rooms use their own invitation.
    ...(join.scope === 'public' && policy.introductionRoutes?.length ? { introductionBootstrap: {
      routes: policy.introductionRoutes.map(route => createWebSocketIntroductionRoute(route))
    } } : {}),
    // Fetch expiring credentials at negotiation, not import or discovery time.
    // Public localhost nodes use the same credential service as hosted nodes.
    // Explicit RTC configuration and private local test networks remain independent.
    getRtcConfig: deps.getRtcConfig || (({ forceRefresh = false } = {}) => {
      if (enrolledRelay) throw new Error('Enrolled relay must be bound to the transport identity');
      if (deps.rtcConfig || globalThis.REPLOID_POOL_RTC_CONFIG
        || join.scope === 'private' && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(signalingUrl).hostname)) {
        return deps.rtcConfig || resolveRtcConfig();
      }
      // The relay-credential service being unreachable must not stop every new connection. Direct connection
      // was already permitted here, so the attempt continues with direct candidates only, and says so: the
      // state is published for the interface, never hidden. A caller that requires relay does not use this path.
      return getPoolRtcConfig({ forceRefresh }).then(config => { publishRelayState(null); return config; }, error => {
        publishRelayState(error?.message || 'Relay credentials are unavailable.');
        return resolveRtcConfig();
      });
    }),
    autoConnect: join.autoConnect && enabled !== false, discoveryScope: join.scope,
    getInviteUrl() {
      const url = new URL(location.href);
      for (const key of ['room', 'swarm', 'swarmToken', 'signaling', 'instance']) url.searchParams.delete(key);
      url.searchParams.set('swarm', join.scope === 'public' ? 'public' : join.roomId);
      if (join.scope === 'private') {
        url.searchParams.set('swarmToken', join.token);
        if (!bootstrap && params.get('signaling')) url.searchParams.set('signaling', params.get('signaling'));
      }
      return url.href;
    },
    getSessionId() {
      const target = win?.localStorage;
      const id = target?.getItem('REPLOID_SESSION_ID') || randomId();
      target?.setItem('REPLOID_SESSION_ID', id);
      return id;
    },
    getRoomCredentials() {
      return { roomId: join.roomId, token: join.token };
    }
  };
}
