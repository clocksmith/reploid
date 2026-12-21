/**
 * @fileoverview Runtime-neutral pieces of the per-room relay (index.js PeerRoom): which object a request belongs to,
 * when a room's cleanup alarm runs, and the relay sequence floor. No Workers imports, so Node tests load it.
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

/** The object that serves a request: its room's own when rooms have objects (PEER_ROOMS), else the coordinator. */
export function targetOf(pathname, env) {
  const room = env.PEER_ROOMS ? peerRoomOf(pathname) : null;
  if (room?.error) return { error: room.error };
  return { stub: room ? env.PEER_ROOMS.getByName(`room:${room.roomId}`) : env.COORDINATOR.getByName('coordinator') };
}

/**
 * Relay sequences start at the current time in microseconds and keep counting from there, so a store that takes
 * over a room (the coordinator to a room's object at rollout, or back at rollback) issues numbers above every
 * cursor a client holds from the other. Safe integers last until the year 2255.
 */
export const relaySequenceFloor = (now = Date.now) => () => Math.floor(now()) * 1000;

/**
 * A room's cleanup alarm runs only while the room holds records that expire: `touch()` after a request arms it once
 * (one storage read for each fresh instance), and `fired(prune)` prunes and arms it again only if records remain.
 * An idle room's object then stops running, rather than waking every period forever.
 */
export function createPruneSchedule({ storage, everyMs, now = Date.now, remaining }) {
  let armed = false;
  return {
    async touch() {
      if (armed) return;
      if (await storage.getAlarm() === null) await storage.setAlarm(now() + everyMs);
      armed = true;
    },
    async fired(prune) {
      armed = false;
      await prune();
      if (await remaining()) {
        await storage.setAlarm(now() + everyMs);
        armed = true;
      }
    }
  };
}
