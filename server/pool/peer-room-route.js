/**
 * @fileoverview Transport-neutral rules for a peer room's relay, shared by every relay that serves one: the hosted
 * room objects (server/cloudflare/api) and the relay a provider serves itself (direct-room.js).
 */

// The relay's room routes, matched as Express matches them (case-insensitive, optional trailing slash), so no form
// of a room route reaches a different store than the room's own; `socket` is the room's push-hint WebSocket.
const ROOM_ROUTE = /^\/pool\/peer\/rooms\/([^/]+)\/(messages|summary|socket)\/?$/i;
// A room id is one plain segment: no slash, dot segment, surrounding space or control characters.
const ROOM_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/**
 * The room a request's path addresses: `null` when the path is not a room route, `{ roomId, route }` for a valid room
 * (route: messages, summary or socket), or `{ error }` for a room route whose id no store could hold.
 */
export function peerRoomOf(pathname) {
  const [, encoded, route] = ROOM_ROUTE.exec(pathname) || [];
  if (encoded === undefined) return null;
  let roomId;
  try { roomId = decodeURIComponent(encoded); } catch { return { error: 'Invalid room id' }; }
  return ROOM_ID.test(roomId) ? { roomId, route: route.toLowerCase() } : { error: 'Invalid room id' };
}

/**
 * Relay sequences start at the current time in microseconds and keep counting from there, so a store that takes
 * over a room (the coordinator to a room's object at rollout, or back at rollback) issues numbers above every
 * cursor a client holds from the other. Safe integers last until the year 2255.
 */
export const relaySequenceFloor = (now = Date.now) => () => Math.floor(now()) * 1000;
