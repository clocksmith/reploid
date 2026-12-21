/**
 * The Node server a page's address names with `?server=<origin>`, for any surface that can ask a Node server's client
 * API over HTTP (createInferenceClient) instead of joining the network itself: Zero, X and Poolday. Only a loopback
 * origin or the page's own is taken, because a link could otherwise send the person's words to any server without a
 * visible choice. The server lists the page's origin in its inference origins.
 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const REFUSED = '?server= takes the origin of a Reploid Node server on this computer, such as http://127.0.0.1:8000';

/** The loopback or same-origin http(s) origin of the Node server named by `?server=` on `location`, or null when the page asks the network itself. */
export function chosenServer(location = globalThis.location) {
  const named = location?.search ? new URLSearchParams(location.search).get('server') : null;
  if (!named) return null;
  const url = URL.canParse(named) ? new URL(named) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== named.replace(/\/$/, '') || !(LOOPBACK.has(url.hostname) || url.origin === location.origin)) {
    throw new Error(REFUSED);
  }
  return url.origin;
}

/**
 * The address of the page at `location` asking the Node server at `origin`, or the network when `origin` is null.
 * An origin chosenServer would refuse on that page throws its error, so a page never reloads onto a refused server.
 */
export function serverAddress(origin, location = globalThis.location) {
  const url = new URL(location.href);
  url.searchParams.delete('server');
  if (origin === null) return url.href;
  const named = String(origin ?? '').trim();
  const server = named ? chosenServer({ search: `?${new URLSearchParams({ server: named })}`, origin: location.origin }) : null;
  if (!server) throw new Error(REFUSED);
  url.searchParams.set('server', server);
  return url.href;
}
