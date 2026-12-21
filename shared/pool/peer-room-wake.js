/**
 * @fileoverview A room's push hint: a WebSocket that only says "the room has something new". The relay's message
 * list stays the one source of what was said; a hint makes the bus read it now instead of at its next poll, so the
 * bus can poll rarely while hints arrive. A hint carries no message and may be lost; the slow poll still finds what
 * a lost hint would have announced. Servers without the socket just refuse it, and the bus polls as before.
 */

export const PEER_ROOM_WAKE_TYPE = 'relay-wake';
export const DEFAULT_WAKE_MAX_FAILURES = 3;
export const DEFAULT_WAKE_RETRY_MS = 2000;
// A socket that stayed open this long counts as working again: a later drop starts the failure count over.
const HEALTHY_OPEN_MS = 30000;

/** The room's socket URL under an HTTP(S) relay base URL (`.../pool`), or null when there is none to derive. */
export function peerRoomSocketUrl(baseUrl, roomId, origin = globalThis.location?.origin) {
  try {
    const url = new URL(`${String(baseUrl).replace(/\/$/, '')}/peer/rooms/${encodeURIComponent(roomId)}/socket`, origin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Opens the room's hint socket and keeps it open. `onWake({ sequence, from })` runs on each hint (the new message's
 * relay sequence and sender, either null when the relay leaves it out); `onState('open' | 'closed')` when the
 * socket opens or drops. After `maxFailures` drops in a row with no hint between, it stops trying: the bus polls.
 */
export function openPeerRoomWake({
  url, onWake, onState = () => {}, WebSocketImpl = globalThis.WebSocket,
  maxFailures = DEFAULT_WAKE_MAX_FAILURES, retryMs = DEFAULT_WAKE_RETRY_MS
}) {
  let socket = null;
  let retry = null;
  let failures = 0;
  let closed = false;
  if (!url || typeof WebSocketImpl !== 'function') return { close() {} };

  const connect = () => {
    retry = null;
    if (closed) return;
    let opened = false;
    let openedAt = 0;
    let ended = false;
    let current;
    try { current = new WebSocketImpl(url); } catch { socket = null; return dropped(false); }
    socket = current;
    // A socket ends once, by close or by error (Node's WebSocket reports a refused handshake only as an error), and
    // only the current socket's end counts.
    const end = () => {
      if (ended) return;
      ended = true;
      if (socket !== current) return;
      if (opened && Date.now() - openedAt >= HEALTHY_OPEN_MS) failures = 0;
      dropped(opened);
    };
    current.addEventListener('open', () => { if (closed) return; opened = true; openedAt = Date.now(); onState('open'); });
    current.addEventListener('message', (event) => {
      if (closed) return;
      let hint;
      try { hint = JSON.parse(String(event.data)); } catch { return; }
      if (hint?.type !== PEER_ROOM_WAKE_TYPE) return;
      failures = 0;
      onWake({ sequence: Number.isSafeInteger(hint.sequence) ? hint.sequence : null, from: typeof hint.from === 'string' ? hint.from : null });
    });
    current.addEventListener('close', end);
    // No close() here: on a socket still connecting, Node reports that as another error.
    current.addEventListener('error', end);
  };
  const dropped = (wasOpen) => {
    socket = null;
    if (closed) return;
    if (wasOpen) onState('closed');
    failures += 1;
    if (failures >= Math.max(1, maxFailures)) return;
    retry = globalThis.setTimeout(connect, retryMs * failures);
  };

  connect();
  return {
    close() {
      closed = true;
      if (retry) globalThis.clearTimeout(retry);
      retry = null;
      try { socket?.close(1000); } catch { /* already closed */ }
      socket = null;
    }
  };
}
