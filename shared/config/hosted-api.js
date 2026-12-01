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
