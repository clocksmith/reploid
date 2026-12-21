import { describe, expect, it } from 'vitest';

import { createPruneSchedule, peerRoomOf, relaySequenceFloor, targetOf } from '../../server/cloudflare/api/peer-room-routing.js';
import { createFirestorePoolStore } from '../../server/pool/firebase-store.js';
import { createNodeSqliteFirestore } from '../helpers/node-sqlite-firestore.js';

const message = (n) => ({ type: 'provider-advert', fromPeerId: 'peer-a', relayId: `relay-${n}`, body: { n } });
const newer = async (store, roomId, afterSequence) =>
  (await store.listPeerRoomMessages(roomId, { afterSequence })).map((record) => record.body.n);

describe('per-room relay routing (reploid-api PeerRoom)', () => {
  it('sends every form Express serves for a room route to that room, and refuses ids no store could hold', () => {
    for (const path of ['/pool/peer/rooms/alpha/messages', '/pool/peer/rooms/alpha/messages/', '/pool/peer/rooms/alpha/summary',
      '/pool/peer/rooms/alpha/summary/', '/pool/peer/rooms/alpha/MESSAGES', '/pool/peer/rooms/%61lpha/messages']) {
      expect(peerRoomOf(path)?.roomId, path).toBe('alpha');
    }
    for (const path of ['/pool/peer/rooms/%E0%A4%A/messages', '/pool/peer/rooms/a%2Fb/messages', '/pool/peer/rooms/..%2Ffoo/messages',
      '/pool/peer/rooms/%20foo%20/messages', '/pool/peer/rooms/%2E%2E/messages', `/pool/peer/rooms/${'a'.repeat(129)}/messages`]) {
      expect(peerRoomOf(path), path).toEqual({ error: 'Invalid room id' });
    }
    expect(peerRoomOf('/pool/peer/rooms/alpha/Socket')).toEqual({ roomId: 'alpha', route: 'socket' });
    for (const path of ['/pool/peer/rooms', '/pool/peer/rooms/alpha', '/pool/peer/rooms/alpha/other', '/pool/status']) {
      expect(peerRoomOf(path), path).toBeNull();
    }
  });

  it('uses the room objects only when they are bound', () => {
    const named = [];
    const binding = (kind) => ({ getByName: (name) => { named.push(`${kind}:${name}`); return kind; } });
    expect(targetOf('/pool/peer/rooms/alpha/messages/', { PEER_ROOMS: binding('rooms'), COORDINATOR: binding('coordinator') }).stub).toBe('rooms');
    expect(targetOf('/pool/peer/rooms/a%2Fb/messages', { PEER_ROOMS: binding('rooms'), COORDINATOR: binding('coordinator') }).error).toBe('Invalid room id');
    expect(targetOf('/pool/peer/rooms/alpha/messages', { COORDINATOR: binding('coordinator') }).stub).toBe('coordinator');
    expect(targetOf('/pool/status', { PEER_ROOMS: binding('rooms'), COORDINATOR: binding('coordinator') }).stub).toBe('coordinator');
    expect(named).toEqual(['rooms:room:alpha', 'coordinator:coordinator', 'coordinator:coordinator']);
  });

  it('runs the cleanup alarm only while records remain, and arms it again on a later request', async () => {
    let clock = 0;
    let alarm = null;
    let records = 0;
    let reads = 0;
    const storage = { getAlarm: async () => { reads += 1; return alarm; }, setAlarm: async (at) => { alarm = at; } };
    const fire = async (schedule) => { clock = alarm; alarm = null; await schedule.fired(async () => { records = 0; }); };
    const schedule = createPruneSchedule({ storage, everyMs: 600, now: () => clock, remaining: async () => records > 0 });

    records = 2;
    await schedule.touch();
    await schedule.touch();
    expect([alarm, reads]).toEqual([600, 1]);
    await fire(schedule);
    expect(alarm).toBeNull();
    // Idle: nothing arms it, however long the room sits.
    clock = 1e9;
    expect(alarm).toBeNull();

    // A later request on the same warm instance arms it again, and a prune that leaves records keeps it running.
    await schedule.touch();
    expect(alarm).toBe(1e9 + 600);
    const keep = createPruneSchedule({ storage, everyMs: 600, now: () => clock, remaining: async () => true });
    await keep.touch();
    clock = alarm; alarm = null;
    await keep.fired(async () => {});
    expect(alarm).toBe(clock + 600);

    // A fresh instance (after eviction) reads the pending alarm instead of arming a second.
    const fresh = createPruneSchedule({ storage, everyMs: 600, now: () => clock + 5, remaining: async () => true });
    const pending = alarm;
    await fresh.touch();
    expect(alarm).toBe(pending);
  });

  it('keeps a client polling across a move to the room object, and back, with no message missed', async () => {
    let clock = Date.parse('2026-12-21T17:00:00Z');
    const now = () => clock;
    // Before the rollout the coordinator counts from 1.
    const coordinatorDocuments = createNodeSqliteFirestore().firestore;
    const coordinator = createFirestorePoolStore({ firestore: coordinatorDocuments });
    for (const n of [1, 2, 3]) await coordinator.appendPeerRoomMessage('alpha', message(n));
    let cursor = 2; // The client has read 1 and 2; 3 is pending.

    // The room's object takes over the room's unexpired messages, then counts from the time.
    const room = createFirestorePoolStore({ firestore: createNodeSqliteFirestore().firestore, relaySequenceFloor: relaySequenceFloor(now) });
    expect(await room.importPeerRoom('alpha', await coordinator.exportPeerRoom('alpha'))).toBe(3);
    expect(await room.importPeerRoom('alpha', await coordinator.exportPeerRoom('alpha'))).toBe(0);
    await room.appendPeerRoomMessage('alpha', message(4));
    expect(await newer(room, 'alpha', cursor)).toEqual([3, 4]);
    cursor = (await room.listPeerRoomMessages('alpha', { afterSequence: cursor })).at(-1).relaySequence;
    expect(cursor).toBeGreaterThanOrEqual(clock * 1000);

    // Without the takeover (the coordinator could not answer), new messages still land above the old cursor.
    const cold = createFirestorePoolStore({ firestore: createNodeSqliteFirestore().firestore, relaySequenceFloor: relaySequenceFloor(now) });
    await cold.appendPeerRoomMessage('alpha', message(5));
    expect(await newer(cold, 'alpha', 2)).toEqual([5]);

    // Rollback, a moment later: the coordinator, now with the floor, numbers above the room object's cursors.
    clock += 1;
    const rolledBack = createFirestorePoolStore({ firestore: coordinatorDocuments, relaySequenceFloor: relaySequenceFloor(now) });
    await rolledBack.appendPeerRoomMessage('alpha', message(6));
    expect(await newer(rolledBack, 'alpha', cursor)).toEqual([6]);
  });

  it('merges what the coordinator accepted during a rollback when the room object returns', async () => {
    let clock = Date.parse('2026-12-21T18:00:00Z');
    const now = () => clock;
    const floor = relaySequenceFloor(now);
    const coordinator = createFirestorePoolStore({ firestore: createNodeSqliteFirestore().firestore, relaySequenceFloor: floor });
    const room = createFirestorePoolStore({ firestore: createNodeSqliteFirestore().firestore, relaySequenceFloor: floor });
    await coordinator.appendPeerRoomMessage('alpha', message('before'));
    await room.importPeerRoom('alpha', await coordinator.exportPeerRoom('alpha'));
    const a = await room.appendPeerRoomMessage('alpha', message('a'));
    // Rolled back: the coordinator takes a message the room object never saw.
    clock += 1;
    await coordinator.appendPeerRoomMessage('alpha', message('pending'));
    // The room object returns in a new deploy's window and merges the room again: only what it lacks, once.
    clock += 1;
    expect(await room.importPeerRoom('alpha', await coordinator.exportPeerRoom('alpha'))).toBe(1);
    expect(await room.importPeerRoom('alpha', await coordinator.exportPeerRoom('alpha'))).toBe(0);
    await room.appendPeerRoomMessage('alpha', message('b'));
    const after = await room.listPeerRoomMessages('alpha', { afterSequence: a.relaySequence });
    expect(after.map((record) => record.body.n)).toEqual(['pending', 'b']);
    expect(after[0].relaySequence).toBeLessThan(after[1].relaySequence);
    expect(after[0].relayId).toBe('relay-pending');
  });
});
