import { createEnrolledRelayProof } from '../../../shared/pool/enrolled-relay-proof.js';
import { normalizeRtcConfig } from '../../../shared/pool/p2p-transport.js';

/** Each configured transport retains only its own short-lived relay credentials. */
export function createEnrolledRtcConfigProvider({ endpoint, getIdentity, forceRelay = false,
  fetcher = globalThis.fetch, now = Date.now }) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || url.pathname !== '/rtc-config/enrolled') throw new Error('Explicit HTTPS enrolled relay endpoint required');
  let current, pending;
  return async () => {
    if (current && current.expiresAt - now() > 60000) return current.rtcConfig;
    pending ||= (async () => {
      const proof = await createEnrolledRelayProof(await getIdentity(), url.origin, now());
      const response = await fetcher(url.href, { headers: { Authorization: `Reploid ${proof}` },
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`Enrolled relay credentials unavailable (HTTP ${response.status})`);
      const payload = await response.json();
      const expiresAt = Date.parse(payload?.expiresAt);
      if (payload?.schema !== 'reploid.pool.turn_credentials/v1' || !Number.isFinite(expiresAt) || expiresAt <= now()
        || !payload.rtcConfig?.iceServers?.some(s => [s.urls].flat().some(value => /^turns?:/i.test(value)))) {
        throw new Error('Invalid enrolled relay configuration');
      }
      const rtcConfig = normalizeRtcConfig({ ...payload.rtcConfig, iceTransportPolicy: forceRelay ? 'relay' : 'all' });
      current = { rtcConfig, expiresAt };
      return rtcConfig;
    })().finally(() => { pending = null; });
    return pending;
  };
}
