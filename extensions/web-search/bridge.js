/** The extension side of Reploid's browser search: it answers one Reploid page over one connection.
 *
 * A page is served only if its origin is in the manifest's externally_connectable list and the person allowed that
 * origin in the popup. Both are checked for every search and page read, so removing the allowance stops the next
 * request and aborts the ones in flight. Chrome ends the connection when the tab or this worker goes away; the
 * page treats that as a lost search. Nothing here falls back to another service.
 *
 * Messages (JSON over the port, protocol reploid.browser-search/v1):
 *   page -> { type: 'hello', protocol }                       -> { type: 'status', protocol, granted, service }
 *   page -> { type: 'search', id, query, maxResults }         -> { type: 'result', id, ok, results | code }
 *   page -> { type: 'fetch', id, url, maxBytes }              -> { type: 'result', id, ok, status, url, contentType, body | code }
 *   page -> { type: 'cancel', id }, { type: 'ping' }
 * `body` is the page's bytes in base64; Reploid extracts the text and passages itself, so the same bytes give the
 * same hashes as its other search routes. */
import { MAX_BODY_BYTES, PAGE_CONTENT_TYPES, PAGE_TIMEOUT_MS, publicPageUrl } from './page-policy.js';

export const PROTOCOL = 'reploid.browser-search/v1';
const MAX_CALLS = 16, MAX_RESULTS = 10, MAX_QUERY_CHARACTERS = 2000;
const ACCEPT = 'text/html,application/xhtml+xml,text/plain;q=0.9';
const failure = code => Object.assign(new Error(code), { code });
const originOf = sender => {
  if (typeof sender?.origin === 'string') return sender.origin;
  try { return new URL(sender?.url).origin; } catch { return ''; }
};

function base64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

async function readStreamChunks(reader, limit, signal) {
  const abort = () => { void reader.cancel().catch(() => { /* Aborted body read. */ }); };
  signal?.addEventListener('abort', abort, { once: true });
  const chunks = [];
  let total = 0;
  try {
    if (signal?.aborted) {
      await reader.cancel().catch(() => { /* Aborted before reading stream. */ });
      throw signal.reason ?? failure('timeout');
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => { /* The body is being discarded; a failed cancel changes nothing. */ });
        throw failure('too-large');
      }
      chunks.push(value);
    }
    return { chunks, total };
  } finally {
    signal?.removeEventListener('abort', abort);
    try { reader.releaseLock(); } catch { /* Already released or errored. */ }
  }
}

async function readBounded(response, limit, signal) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel?.().catch(() => { /* The body is being discarded; a failed cancel changes nothing. */ });
    throw failure('too-large');
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const { chunks, total } = await readStreamChunks(reader, limit, signal);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/**
 * `backend`: the search service (search-backend.js). `isAllowedOrigin(origin)`: the manifest's list.
 * `isGranted(origin)`: the person's stored allowance. `onRequest(origin)`: an allowed origin asked to connect
 * without an allowance, so the popup can offer it. `fetch`: page reads.
 */
export function createSearchBridge({ backend, isAllowedOrigin, isGranted, onRequest = () => {}, fetch = (...args) => globalThis.fetch(...args) }) {
  const connections = new Set();
  const send = (connection, message) => { try { connection.port.postMessage(message); } catch { /* The page went away. */ } };
  const status = connection => send(connection, { type: 'status', protocol: PROTOCOL, granted: isGranted(connection.origin) === true,
    service: { id: backend.id, origin: backend.origin } });

  async function search(message, signal) {
    const query = typeof message.query === 'string' ? message.query.trim() : '';
    if (!query || query.length > MAX_QUERY_CHARACTERS) throw failure('invalid-query');
    const maxResults = Math.min(MAX_RESULTS, Math.max(1, Number.isSafeInteger(message.maxResults) ? message.maxResults : 5));
    const results = await backend.search(query, { maxResults, signal });
    return { results: results.filter(result => publicPageUrl(result.url)).slice(0, maxResults) };
  }

  async function read(message, signal) {
    const url = publicPageUrl(message.url);
    if (!url) throw failure('blocked-address');
    const limit = Math.min(MAX_BODY_BYTES, Number.isSafeInteger(message.maxBytes) && message.maxBytes > 0 ? message.maxBytes : MAX_BODY_BYTES);
    // No cookies, credentials or referrer: the page is read as a signed-out visitor would see it. Redirects are
    // refused because the hops between cannot be checked against the address limits.
    const response = await fetch(url.href, { method: 'GET', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', cache: 'no-store', headers: { Accept: ACCEPT }, signal });
    const discard = () => response.body?.cancel?.().catch(() => { /* An unread body is dropped; a failed cancel changes nothing. */ });
    if (!publicPageUrl(response.url || url.href)) { discard(); throw failure('blocked-address'); }
    const contentType = String(response.headers.get('content-type') || '');
    if (!PAGE_CONTENT_TYPES.includes(contentType.split(';')[0].trim().toLowerCase())) { discard(); throw failure('unsupported-content-type'); }
    const bytes = response.ok ? await readBounded(response, limit, signal) : (discard(), new Uint8Array(0));
    return { status: response.status, url: response.url || url.href, contentType: contentType.slice(0, 200), body: base64(bytes) };
  }

  async function run(connection, message, operation) {
    const { id } = message;
    if (typeof id !== 'string' || !id || id.length > 64 || connection.calls.has(id)) return;
    if (connection.calls.size >= MAX_CALLS) { send(connection, { type: 'result', id, ok: false, code: 'busy' }); return; }
    // Checked before any network request: an origin without the person's allowance gets nothing.
    if (isGranted(connection.origin) !== true) { send(connection, { type: 'result', id, ok: false, code: 'not-allowed' }); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(failure('timeout')), PAGE_TIMEOUT_MS);
    connection.calls.set(id, controller);
    try {
      const result = await operation(message, controller.signal);
      controller.signal.throwIfAborted();
      if (isGranted(connection.origin) !== true) throw failure('not-allowed');
      send(connection, { type: 'result', id, ok: true, ...result });
    } catch (error) {
      const reason = controller.signal.aborted ? controller.signal.reason : error;
      send(connection, { type: 'result', id, ok: false, code: typeof reason?.code === 'string' ? reason.code : 'failed' });
    } finally {
      clearTimeout(timer);
      connection.calls.delete(id);
    }
  }

  function handle(connection, message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'hello') {
      if (isGranted(connection.origin) !== true) onRequest(connection.origin);
      status(connection);
    } else if (message.type === 'cancel') connection.calls.get(message.id)?.abort(failure('cancelled'));
    else if (message.type === 'search') void run(connection, message, search);
    else if (message.type === 'fetch') void run(connection, message, read);
  }

  return Object.freeze({
    /** Takes one external connection; anything but an allowed Reploid origin speaking this protocol is closed. */
    accept(port) {
      const origin = originOf(port.sender);
      if (port.name !== PROTOCOL || !isAllowedOrigin(origin)) { port.disconnect(); return false; }
      const connection = { port, origin, calls: new Map() };
      connections.add(connection);
      port.onDisconnect.addListener(() => {
        connections.delete(connection);
        for (const controller of connection.calls.values()) controller.abort(failure('disconnected'));
      });
      port.onMessage.addListener(message => handle(connection, message));
      return true;
    },
    /** The allowances changed: stop work for origins that lost theirs and tell every page where it stands. */
    refresh() {
      for (const connection of connections) {
        if (isGranted(connection.origin) !== true) for (const controller of connection.calls.values()) controller.abort(failure('not-allowed'));
        status(connection);
      }
    }
  });
}
