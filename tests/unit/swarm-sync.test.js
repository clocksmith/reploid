// SwarmSync over the real EventBus, Utils and VFS. Peers share an in-memory transport with the five calls SwarmSync
// makes; every message is cloned, and the receiver learns the sender from the connection, never from a payload.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SwarmSync from '../../self/capabilities/communication/swarm-sync.js';
import { createMemoryStore, createVfs } from '../../packages/reploid/src/artifacts/store.js';
import UtilsModule from '../../core/utils.js';
import EventBusModule from '../../infrastructure/event-bus.js';

const KIB = 1024, CHUNK = 32 * KIB, LIMIT = 256 * KIB;

async function swarm(...ids) {
  const peers = new Map(), sent = [];
  const deliver = (from, to, type, payload) => {
    sent.push({ from, to, type, payload: structuredClone(payload) });
    const peer = peers.get(to);
    if (!peer) return false;
    peer.handlers.get(type)?.(from, structuredClone(payload));
    return true;
  };
  for (const id of ids) {
    const handlers = new Map(), events = [];
    let clock = 0;
    const Utils = { ...UtilsModule.factory(), logger: { info() {}, warn() {}, error: vi.fn(), debug() {} } };
    const bus = EventBusModule.factory({ Utils });
    const EventBus = { on: bus.on, emit: (name, data) => { events.push({ name, data }); bus.emit(name, data); } };
    const SwarmTransport = {
      tick: () => ++clock,
      getPeerId: () => id,
      onMessage: (type, handler) => handlers.set(type, handler),
      sendToPeer: (to, type, payload) => deliver(id, to, type, payload),
      broadcast: (type, payload) => ids.filter(to => to !== id).map(to => deliver(id, to, type, payload)).length
    };
    const VFS = createVfs({ store: createMemoryStore() });
    const ReflectionStore = { add: vi.fn(async reflection => { EventBus.emit('reflection:added', reflection); }) };
    const sync = SwarmSync.factory({ Utils, EventBus, SwarmTransport, VFS, ReflectionStore });
    peers.set(id, { id, sync, handlers, VFS, events, EventBus, ReflectionStore,
      setClock: value => { clock = value; },
      of: name => events.filter(event => event.name === name).map(event => event.data) });
    await sync.init();
  }
  return { ...Object.fromEntries(peers), sent, deliver, of: type => sent.filter(message => message.type === type) };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('last-writer-wins state', () => {
  it.each([
    ['a higher remote clock', { clock: 5, peerId: 'z' }, { clock: 6, peerId: 'a' }, 'remote'],
    ['a higher local clock', { clock: 6, peerId: 'a' }, { clock: 5, peerId: 'z' }, 'local'],
    ['equal clocks, greater remote peer', { clock: 5, peerId: 'a' }, { clock: 5, peerId: 'b' }, 'remote'],
    ['equal clocks, greater local peer', { clock: 5, peerId: 'b' }, { clock: 5, peerId: 'a' }, 'local'],
    ['the same entry', { clock: 5, peerId: 'a' }, { clock: 5, peerId: 'a' }, 'local']
  ])('decides %s', async (_case, local, remote, winner) => {
    const { a } = await swarm('a');
    expect(a.sync.merge(local, remote)).toEqual({ winner, value: winner === 'remote' ? remote : local });
    a.sync.applyRemote('goal', { ...local, value: 'local' });
    expect(a.sync.applyRemote('goal', { ...remote, value: 'remote' }).accepted).toBe(winner === 'remote');
    expect(a.sync.get('goal').value).toBe(winner);
  });

  it('gives a local write the next clock, broadcasts it, and records who it came from', async () => {
    const { a, b, of } = await swarm('a', 'b');
    a.setClock(9);
    a.EventBus.emit('goal:set', { id: 'goal', goal: 'ship', timestamp: 1 });
    expect(a.sync.get('goal')).toMatchObject({ id: 'goal', clock: 10, peerId: 'a', sharedFrom: null, value: { type: 'goal', goal: 'ship' } });
    expect(b.sync.get('goal')).toMatchObject({ clock: 10, peerId: 'a', sharedFrom: 'a', value: { type: 'goal', goal: 'ship' } });
    expect(of('goal-update')).toHaveLength(1);
    expect(a.of('swarm:state-updated').map(event => event.source)).toEqual(['local']);
    expect(b.of('swarm:state-updated').map(event => event.source)).toEqual(['remote']);
  });

  it('attributes an update to the connected peer, not to the peer its payload names', async () => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('a', 'b', 'goal-update', { id: 'goal', value: 'forged', clock: 1, peerId: 'zz', updatedAt: 1 });
    expect(b.sync.get('goal')).toMatchObject({ peerId: 'a', sharedFrom: 'a' });
  });

  it('converges concurrent writes to the same winner on every peer, in either order', async () => {
    const { a, b, c } = await swarm('a', 'b', 'c');
    const first = { clock: 3, peerId: 'a', value: 'from a' }, second = { clock: 3, peerId: 'b', value: 'from b' };
    for (const [peer, order] of [[a, [first, second]], [b, [second, first]], [c, [second, second, first]]]) {
      for (const entry of order) peer.sync.applyRemote('goal', entry);
    }
    expect([a, b, c].map(peer => peer.sync.get('goal').value)).toEqual(['from b', 'from b', 'from b']);
  });

  it('answers a sync request with its whole state, which merges without replacing newer entries', async () => {
    const { a, b, deliver } = await swarm('a', 'b');
    a.sync.applyRemote('old', { clock: 1, peerId: 'a', value: 'stale' });
    a.sync.applyRemote('new', { clock: 4, peerId: 'c', value: 'from c' });
    b.sync.applyRemote('old', { clock: 2, peerId: 'b', value: 'kept' });
    deliver('b', 'a', 'sync-request', {});
    expect(b.sync.get('old').value).toBe('kept');
    expect(b.sync.get('new')).toMatchObject({ value: 'from c', peerId: 'c', sharedFrom: 'c' });
    expect(b.of('swarm:sync-complete')).toEqual([{ peerId: 'a', count: 2 }]);
    expect(b.sync.getAll()).toHaveLength(2);
    expect(b.sync.getStats().syncedEntries).toBe(2);
  });
});

describe('reflections', () => {
  it('stores a shared reflection with its sender and never shares it onward', async () => {
    const { a, b, of } = await swarm('a', 'b');
    a.EventBus.emit('reflection:added', { type: 'insight', content: 'Cache it', tags: ['perf'], context: { cycle: 2 } });
    await settle();
    expect(b.ReflectionStore.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: 'Cache it',
      tags: ['perf', 'shared_from_a'], context: expect.objectContaining({ cycle: 2, sharedFrom: 'a' }) }));
    expect(b.of('swarm:reflection-received')).toHaveLength(1);
    expect(of('reflection-share')).toHaveLength(1);
    // The tag alone, without context, also stops it.
    b.EventBus.emit('reflection:added', { content: 'again', tags: ['shared_from_a'] });
    expect(of('reflection-share')).toHaveLength(1);
  });

  it('ignores a reflection without content', async () => {
    const { b, deliver } = await swarm('a', 'b');
    for (const reflection of [undefined, {}, { type: 'insight', content: '' }]) deliver('a', 'b', 'reflection-share', { reflection });
    await settle();
    expect(b.ReflectionStore.add).not.toHaveBeenCalled();
  });
});

describe('artifacts', () => {
  it('announces a file within the size limit and refuses a missing or larger one', async () => {
    const { a, b, of } = await swarm('a', 'b');
    await a.VFS.write('/data/full.txt', 'x'.repeat(LIMIT));
    await a.VFS.write('/data/other.txt', 'y'.repeat(LIMIT));
    await a.VFS.write('/data/large.txt', 'x'.repeat(LIMIT + 1));
    expect(await a.sync.announceArtifact('/data/large.txt')).toBe(0);
    expect(await a.sync.announceArtifact('/data/missing.txt')).toBe(0);
    expect(of('artifact-announce')).toEqual([]);
    expect(await a.sync.announceArtifact('/data/full.txt')).toBe(1);
    await a.sync.announceArtifact('/data/full.txt');
    await a.sync.announceArtifact('/data/other.txt');
    const [first, again, other] = b.of('swarm:artifact-available');
    expect(first).toEqual({ peerId: 'a', id: '/data/full.txt', name: 'full.txt', type: 'file', size: LIMIT, hash: expect.stringMatching(/^-?[0-9a-f]+$/) });
    expect(again.hash).toBe(first.hash);
    expect(other.hash).not.toBe(first.hash);
  });

  it.each([
    ['one byte', 1, [1]], ['exactly one chunk', CHUNK, [CHUNK]], ['one over a chunk', CHUNK + 1, [CHUNK, 1]],
    ['the size limit', LIMIT, Array(8).fill(CHUNK)]
  ])('transfers %s in bounded chunks and saves it under /shared', async (_case, size, lengths) => {
    const { a, b, of } = await swarm('a', 'b');
    const content = Array.from({ length: size }, (_, i) => String.fromCharCode(97 + (i % 25))).join('');
    await a.VFS.write('/data/report.txt', content);
    expect(b.sync.requestArtifact('a', '/data/report.txt')).toBe(true);
    await settle();
    const chunks = of('artifact-chunk').map(message => message.payload);
    expect(chunks.map(chunk => chunk.data.length)).toEqual(lengths);
    expect(chunks.map(chunk => [chunk.seq, chunk.total])).toEqual(lengths.map((_, i) => [i, lengths.length]));
    expect(of('artifact-ack').map(message => message.payload.seq)).toEqual(lengths.map((_, i) => i));
    expect(await b.VFS.read('/shared/data/report.txt')).toBe(content);
    expect(b.of('swarm:artifact-received')).toEqual([{ peerId: 'a', artifactId: '/data/report.txt', content, sharedFrom: 'a' }]);
    expect(b.sync.getStats()).toEqual({ syncedEntries: 0, pendingTransfers: 0, activeTransfers: 0 });
  });

  it('sends nothing for a missing, empty or oversized file', async () => {
    const { a, b, of } = await swarm('a', 'b');
    await a.VFS.write('/empty', '');
    await a.VFS.write('/large', 'x'.repeat(LIMIT + 1));
    for (const id of ['/missing', '/empty', '/large']) b.sync.requestArtifact('a', id);
    await settle();
    expect(of('artifact-request')).toHaveLength(3);
    expect(of('artifact-chunk')).toEqual([]);
  });

  it('reassembles chunks by sequence when they arrive out of order or twice', async () => {
    const { b, deliver } = await swarm('a', 'b');
    const chunk = (seq, data) => deliver('a', 'b', 'artifact-chunk', { transferId: 't', artifactId: 'note.txt', seq, total: 3, data });
    chunk(2, 'C'); chunk(0, 'A'); chunk(2, 'late'); chunk(0, 'late');
    expect(b.sync.getStats().pendingTransfers).toBe(1);
    expect(b.of('swarm:artifact-received')).toEqual([]);
    chunk(1, 'B');
    await settle();
    expect(await b.VFS.read('/shared/note.txt')).toBe('ABC');
  });

  it('saves nothing for a name that leaves /shared', async () => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('a', 'b', 'artifact-chunk', { transferId: 't', artifactId: '/../self/tools/Tool.js', seq: 0, total: 1, data: 'code' });
    await settle();
    expect(await b.VFS.list('/')).toEqual([]);
  });
});

describe('transfer limits', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs at most three transfers, one per file and peer, and frees the slot on completion', async () => {
    const { b, deliver, of } = await swarm('a', 'b');
    for (const id of ['1', '2']) expect(b.sync.requestArtifact('a', id)).toBe(true);
    expect(b.sync.requestArtifact('a', '1')).toBe(false);
    expect(b.sync.requestArtifact('a', '3')).toBe(true);
    expect(b.sync.requestArtifact('a', '4')).toBe(false);
    expect(of('artifact-request').map(message => message.payload.id)).toEqual(['1', '2', '3']);
    deliver('a', 'b', 'artifact-chunk', { transferId: 't', artifactId: '2', seq: 0, total: 1, data: 'done' });
    expect(b.sync.requestArtifact('a', '4')).toBe(true);
  });

  it('frees the slot and reports a peer that never answers', async () => {
    const { b } = await swarm('a', 'b');
    b.sync.requestArtifact('a', '/silent');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(b.of('swarm:artifact-timeout')).toEqual([]);
    expect(b.sync.getStats().activeTransfers).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(b.of('swarm:artifact-timeout')).toEqual([{ peerId: 'a', artifactId: '/silent' }]);
    expect(b.sync.getStats().activeTransfers).toBe(0);
    expect(b.sync.requestArtifact('a', '/silent')).toBe(true);
  });

  it('drops a transfer that stops part way, and a late chunk does not complete it', async () => {
    const { b, deliver } = await swarm('a', 'b');
    const chunk = (seq, data) => deliver('a', 'b', 'artifact-chunk', { transferId: 't', artifactId: '/part', seq, total: 2, data });
    b.sync.requestArtifact('a', '/part');
    chunk(0, 'A');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(b.sync.getStats()).toMatchObject({ pendingTransfers: 0, activeTransfers: 0 });
    expect(b.of('swarm:artifact-timeout')).toEqual([]);
    chunk(1, 'B');
    expect(b.of('swarm:artifact-received')).toEqual([]);
  });
});
