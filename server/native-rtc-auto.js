/** Opt-in ICE (--relay) for native participants without --rtc-config-file: the same short-lived
 * Cloudflare TURN credentials replo.id issues to browsers, obtained by a dedicated anonymous identity
 * kept beside the participant identity. Without credentials (issuer unreachable, Windows, permissions)
 * the participant keeps the built-in STUN configuration and warns once; it never reuses an expired relay.
 * Not the default: on macOS, @roamhq/wrtc with TURN servers and about 8 simultaneous negotiations left
 * every connection in "new" and the process unresponsive to SIGINT (2026-12-03), while the same
 * credentials with 6 neighbours and the 24-neighbour mesh without TURN both completed. */
import { createNativeRtcRenewal } from './native-rtc-renewal.js';
import path from 'node:path';
import { createNativeRtcConfigReader } from './native-rtc-config.js';
import library from '../shared/config/reploid-library.json' with { type: 'json' };

export const DIRECT_RTC_CONFIG = Object.freeze(structuredClone(library.profile.config.webrtc.rtcConfig));
const RENEW_BEFORE_MS = 120000, RETRY_AFTER_FAILURE_MS = 60000;

export function createAutomaticRtcConfig(directory, { renew = createNativeRtcRenewal(directory),
  readerFor = createNativeRtcConfigReader, now = Date.now, warn = message => console.warn(message) } = {}) {
  let current = null, expiresAt = 0, retryAt = 0, pending = null, warned = false;
  const refresh = async () => {
    try {
      const result = await renew();
      const config = await readerFor(result.rtcFile)();
      current = config; expiresAt = Date.parse(result.expiresAt); warned = false;
    } catch (error) {
      current = null; expiresAt = 0; retryAt = now() + RETRY_AFTER_FAILURE_MS;
      if (!warned) { warned = true; warn(`Relay credentials unavailable (${error.message}); peers behind strict NATs may be unreachable.`); }
    }
  };
  return async () => {
    const time = now();
    if ((!current || expiresAt - time < RENEW_BEFORE_MS) && time >= retryAt) {
      pending ??= refresh().finally(() => { pending = null; });
      await pending;
    }
    return current && expiresAt > now() ? current : structuredClone(DIRECT_RTC_CONFIG);
  };
}

/** The participant's ICE source: an operator credential file, automatic relay credentials beside the
 * identity file with --relay, or by default none (the transport's built-in STUN). */
export function resolveNativeRtcConfig(values) {
  if (values.relay && values['rtc-config-file'] !== undefined) throw new Error('Choose --rtc-config-file or --relay.');
  if (values['rtc-config-file'] !== undefined) return createNativeRtcConfigReader(values['rtc-config-file']);
  if (!values.relay || !values['identity-file']) return null;
  return createAutomaticRtcConfig(path.join(path.dirname(path.resolve(values['identity-file'])), 'rtc-relay'));
}
