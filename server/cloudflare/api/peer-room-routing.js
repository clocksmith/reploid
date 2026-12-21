/**
 * @fileoverview Runtime-neutral pieces of the per-room relay (index.js PeerRoom): which object a request belongs to,
 * and when a room's cleanup alarm runs. No Workers imports, so Node tests load it. The room selector and sequence
 * floor are every relay's (server/pool/peer-room-route.js).
 */
import { peerRoomOf } from '../../pool/peer-room-route.js';

export { peerRoomOf, relaySequenceFloor } from '../../pool/peer-room-route.js';

/** The object that serves a request: its room's own when rooms have objects (PEER_ROOMS), else the coordinator. */
export function targetOf(pathname, env) {
  const room = env.PEER_ROOMS ? peerRoomOf(pathname) : null;
  if (room?.error) return { error: room.error };
  return { stub: room ? env.PEER_ROOMS.getByName(`room:${room.roomId}`) : env.COORDINATOR.getByName('coordinator') };
}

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
