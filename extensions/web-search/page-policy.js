/** Which addresses the extension reads for a page. It holds broad host access, so it applies the limits itself
 * instead of trusting the page that asks: https only, no embedded credentials, and no IP literal, single-label or
 * local name. It cannot check where a public name resolves. */
export const MAX_URL_CHARACTERS = 2048;
export const MAX_BODY_BYTES = 2000000;
export const PAGE_TIMEOUT_MS = 15000;
export const PAGE_CONTENT_TYPES = Object.freeze(['text/html', 'application/xhtml+xml', 'text/plain']);
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home.arpa'];

/** The URL when the extension may read it, otherwise null. */
export function publicPageUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > MAX_URL_CHARACTERS) return null;
  // The URL parser normalizes IPv4 shorthand to dotted form and keeps IPv6 in brackets.
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  if (host === 'localhost' || LOCAL_SUFFIXES.some(suffix => host.endsWith(suffix))) return null;
  return url;
}

/** Whether `origin` is one of the manifest's externally_connectable patterns. A pattern without a port covers
 * every port of its host, which is what a local development server needs. */
export function originAllowed(origin, patterns) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin) return false;
  return patterns.some(pattern => {
    const match = /^(https?):\/\/([^/:]+)(?::(\d+))?\/\*$/.exec(pattern);
    return !!match && url.protocol === `${match[1]}:` && url.hostname === match[2] && (match[3] === undefined || url.port === match[3]);
  });
}
