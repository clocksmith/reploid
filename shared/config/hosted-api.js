/** The production page and native SDK use the configured API. A local or self-hosted page
 * keeps its own coordinator. Signaling and TURN have their own configuration. */
import hostedApi from './hosted-api.json' with { type: 'json' };

export function hostedApiUrl(path, siteUrl) {
  const origin = siteUrl ? new URL(siteUrl).origin : globalThis.location?.origin;
  const useHosted = !origin || hostedApi.allowedOrigins.includes(origin);
  const apiOrigin = useHosted && hostedApi.apiOrigin;
  return (apiOrigin || (siteUrl ? origin : '')) + path;
}

export const HOSTED_API_ORIGIN = hostedApiUrl('');

/** Where a hosted page finds the self-serve account service (`/v1/fleet/*`). Empty means the page's own
 * server, which is also what a local or self-hosted page always uses. */
export function hostedFleetOrigin(siteUrl) {
  const origin = siteUrl ? new URL(siteUrl).origin : globalThis.location?.origin;
  return origin && hostedApi.allowedOrigins.includes(origin) ? hostedApi.fleetOrigin || '' : '';
}
