// SwarmSync over the real EventBus, Utils and VFS. Peers share an in-memory transport with the five calls SwarmSync
// makes; every message is cloned, and the receiver learns the sender from the connection, never from a payload.
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SwarmSync from '../../self/capabilities/communication/swarm-sync.js';
import { createMemoryStore, createVfs } from '../../packages/reploid/src/artifacts/store.js';
import UtilsModule from '../../core/utils.js';
import EventBusModule from '../../infrastructure/event-bus.js';
import { tool as shareFile } from '../../self/tools/SwarmShareFile.js';
import { tool as requestFile } from '../../self/tools/SwarmRequestFile.js';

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
    const Utils = { ...UtilsModule.factory(), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug() {} } };
    const bus = EventBusModule.factory({ Utils });
    const EventBus = { on: bus.on, emit: (name, data) => { events.push({ name, data }); bus.emit(name, data); } };
    const SwarmTransport = {
      tick: () => ++clock,
      getPeerId: () => id,
      onMessage: (type, handler) => handlers.set(type, handler),
      sendToPeer: (to, type, payload) => deliver(id, to, type, payload),
      broadcast: (type, payload) => ids.filter(to => to !== id).map(to => deliver(id, to, type, payload)).length,
      getStats: () => ({ transport: 'webrtc', connectionState: 'connected' }),
      getConnectedPeers: () => ids.filter(to => to !== id).map(to => ({ id: to }))
    };
    const store = createMemoryStore(), reads = [];
    const VFS = createVfs({ store: { ...store, get: key => { reads.push(key); return store.get(key); } } });
    const ReflectionStore = { add: vi.fn(async reflection => { EventBus.emit('reflection:added', reflection); }) };
    const sync = SwarmSync.factory({ Utils, EventBus, SwarmTransport, VFS, ReflectionStore });
    peers.set(id, { id, sync, handlers, VFS, reads, events, EventBus, ReflectionStore, logger: Utils.logger,
      deps: { SwarmSync: sync, SwarmTransport, VFS },
      setClock: value => { clock = value; },
      of: name => events.filter(event => event.name === name).map(event => event.data) });
    await sync.init();
  }
  return { ...Object.fromEntries(peers), sent, deliver, of: type => sent.filter(message => message.type === type) };
}
// Real time, also under fake timers: SHA-256 settles on a thread, not on a timer.
const settle = () => delay(20);
const until = async check => { for (let i = 0; i < 200 && !check(); i += 1) await delay(5); expect(check()).toBeTruthy(); };
const sha256 = text => createHash('sha256').update(text).digest('hex');
const IDLE = { pendingTransfers: 0, activeTransfers: 0 };
/** Announce `content` as a connected peer would, without a file behind it. */
const offer = (deliver, id, content, fields = {}, [from, to] = ['a', 'b']) => deliver(from, to, 'artifact-announce',
  { id, name: id.split('/').pop(), type: 'file', size: content.length, hash: '0', sha256: sha256(content), ...fields });
const chunkOf = (deliver, from = 'a') => fields => deliver(from, 'b', 'artifact-chunk',
  { transferId: 't', artifactId: '/note.txt', seq: 0, total: 1, data: 'ABC', ...fields });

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
    // The relaying peer is the one this connection can vouch for; the author it names only breaks ties.
    expect(b.sync.get('new')).toMatchObject({ value: 'from c', peerId: 'a', origin: 'c', sharedFrom: 'a' });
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

describe('entries from peers', () => {
  const update = { id: 'goal', value: { goal: 'ship' }, clock: 1, updatedAt: 1 };
  const refused = [
    ['no clock', { clock: undefined }], ['a text clock', { clock: '5' }], ['NaN', { clock: NaN }], ['Infinity', { clock: Infinity }],
    ['a fractional clock', { clock: 1.5 }], ['a negative clock', { clock: -1 }], ['an unsafe clock', { clock: 2 ** 60 }],
    ['a clock far beyond any seen', { clock: Number.MAX_SAFE_INTEGER }],
    ['no id', { id: undefined }], ['an empty id', { id: '' }], ['an object id', { id: {} }], ['a huge id', { id: 'x'.repeat(10_000) }],
    ['no value', { value: undefined }], ['a huge value', { value: 'x'.repeat(LIMIT) }], ['an unserializable value', { value: 1n }]
  ];

  it.each(refused)('ignores an update with %s', async (_case, fields) => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('a', 'b', 'goal-update', { ...update, ...fields });
    expect(b.sync.getAll()).toEqual([]);
    expect(b.of('swarm:state-updated')).toEqual([]);
  });

  it.each(refused)('ignores a synced entry with %s and keeps the valid ones beside it', async (_case, fields) => {
    const { b, deliver } = await swarm('a', 'b');
    const bad = { ...update, peerId: 'a', ...fields }, good = { ...update, id: 'kept', peerId: 'a' };
    deliver('a', 'b', 'sync-response', { state: [[bad.id, bad], ['kept', good]] });
    expect(b.sync.getAll().map(entry => entry.id)).toEqual(['kept']);
  });

  it.each([[undefined], [null], ['text'], [{}], [{ state: 'text' }], [{ state: { length: 1 } }], [{ state: [null, 1, 'x', [], ['id'], ['id', null]] }],
    [{ reflection: 'text' }]])('ignores the malformed payload %j in every message', async payload => {
    const { b, deliver } = await swarm('a', 'b');
    for (const type of b.handlers.keys()) if (type !== 'sync-request') await b.handlers.get(type)('a', payload);
    deliver('a', 'b', 'sync-response', payload);
    expect(b.sync.getStats()).toEqual({ syncedEntries: 0, ...IDLE });
    expect(b.ReflectionStore.add).not.toHaveBeenCalled();
    expect(b.logger.error).not.toHaveBeenCalled();
  });

  it('attributes a synced entry to the peer that sent it, whoever it names', async () => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('a', 'b', 'sync-response', { state: [['goal', { ...update, peerId: 'b', sharedFrom: 'b', extra: 'x' }],
      ['other', { ...update, peerId: { evil: 1 } }]] });
    for (const id of ['goal', 'other']) {
      expect(b.sync.get(id)).toEqual({ id, value: { goal: 'ship' }, clock: 1, peerId: 'a', sharedFrom: 'a', updatedAt: 1 });
    }
  });

  it('a relayed entry loses and wins the same ties as the original', async () => {
    const { a, b, c, deliver } = await swarm('a', 'b', 'c', 'z');
    const fromB = { ...update, value: 'from b' };
    // z relays b's write; c's own write has the same clock and a greater author.
    deliver('z', 'a', 'sync-response', { state: [['goal', { ...fromB, peerId: 'b' }]] });
    deliver('c', 'a', 'goal-update', { ...update, value: 'from c' });
    deliver('b', 'c', 'goal-update', fromB);
    deliver('c', 'c', 'goal-update', { ...update, value: 'from c' });
    deliver('c', 'b', 'goal-update', { ...update, value: 'from c' });
    expect([a, b, c].map(peer => peer.sync.get('goal').value)).toEqual(['from c', 'from c', 'from c']);
  });

  it('a local write replaces the newest remote entry, and peers accept it', async () => {
    const { a, b } = await swarm('a', 'b');
    a.setClock(5000);
    a.sync.setLocal('goal', 'from a');
    b.sync.setLocal('goal', 'from b');
    expect(b.sync.get('goal')).toMatchObject({ value: 'from b', clock: 5002 });
    expect(a.sync.get('goal')).toMatchObject({ value: 'from b', peerId: 'b' });
  });

  it('an unusable transport clock never reaches an entry', async () => {
    const { a, b } = await swarm('a', 'b');
    a.setClock(Infinity);
    a.sync.setLocal('goal', 'from a');
    expect(a.sync.get('goal').clock).toBe(1);
    expect(b.sync.get('goal')).toMatchObject({ value: 'from a', clock: 1 });
  });

  it('keeps a bounded number of entries from a peer, newest last, and never drops a local one', async () => {
    const { b, deliver } = await swarm('a', 'b', 'c');
    b.sync.setLocal('mine', 'kept');
    deliver('c', 'b', 'goal-update', { ...update, id: 'from c' });
    for (let i = 0; i < 2000; i += 1) deliver('a', 'b', 'goal-update', { ...update, id: `goal-${i}`, clock: 1 });
    const held = b.sync.getAll();
    expect(held.filter(entry => entry.sharedFrom === 'a')).toHaveLength(128);
    expect(b.sync.get('goal-1999')).toBeDefined();
    expect(b.sync.get('goal-0')).toBeUndefined();
    expect(b.sync.get('mine')).toBeDefined();
    expect(b.sync.get('from c')).toBeDefined();
  });

  it('bounds the entries of any number of peers', async () => {
    const { b, deliver } = await swarm('a', 'b');
    for (let i = 0; i < 2000; i += 1) deliver(`peer-${i}`, 'b', 'goal-update', { ...update, id: `goal-${i}` });
    expect(b.sync.getStats().syncedEntries).toBe(512);
  });

  it('answers a sync request within one message, its own entries first, and only so often', async () => {
    const { b, deliver, of } = await swarm('a', 'b');
    for (let i = 0; i < 20; i += 1) deliver('a', 'b', 'goal-update', { ...update, id: `big-${i}`, value: 'x'.repeat(20 * KIB) });
    b.sync.setLocal('mine', 'kept');
    for (let i = 0; i < 200; i += 1) deliver('a', 'b', 'sync-request', {});
    const answers = of('sync-response');
    expect(JSON.stringify(answers[0].payload).length).toBeLessThanOrEqual(64 * KIB);
    expect(answers[0].payload.state.map(([id]) => id)).toEqual(['mine', 'big-0', 'big-1']);
    expect(answers.length).toBeLessThanOrEqual(10);
  });

  it('logs a bounded number of refusals', async () => {
    const { b, deliver } = await swarm('a', 'b');
    for (let i = 0; i < 500; i += 1) {
      deliver('a', 'b', 'goal-update', { ...update, clock: -1 });
      deliver('a', 'b', 'artifact-request', { id: `/missing-${i}` });
      deliver('a', 'b', 'artifact-chunk', { transferId: `t${i}`, artifactId: '/x', seq: 0, total: 2, data: 'x' });
      deliver('a', 'b', 'artifact-announce', { id: '' });
      deliver('a', 'b', 'reflection-share', {});
    }
    await settle();
    expect(b.logger.info.mock.calls.length + b.logger.warn.mock.calls.length + b.logger.error.mock.calls.length).toBeLessThan(60);
  });
});

describe('reflections from peers', () => {
  const reflection = { type: 'insight', content: 'Cache it', tags: ['perf'], context: { cycle: 2 } };

  it.each([
    ['content that is not text', { content: { text: 1 } }], ['oversized content', { content: 'x'.repeat(LIMIT) }],
    ['a type that is not text', { type: {} }], ['tags that are not a list', { tags: 'perf' }], ['a tag that is not text', { tags: [1] }],
    ['many tags', { tags: Array(1000).fill('t') }], ['a long tag', { tags: ['t'.repeat(10_000)] }],
    ['context that is not an object', { context: 'x' }], ['a list as context', { context: [] }], ['oversized context', { context: { x: 'x'.repeat(LIMIT) } }],
    ['a description that is not text', { description: {} }]
  ])('ignores one with %s', async (_case, fields) => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('a', 'b', 'reflection-share', { reflection: { ...reflection, ...fields } });
    await settle();
    expect(b.ReflectionStore.add).not.toHaveBeenCalled();
  });

  it('keeps only known fields and names the sending peer, whoever the reflection names', async () => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('a', 'b', 'reflection-share', { reflection: { ...reflection, id: 'ref_1', ts: 9e15, extra: 'x',
      tags: ['perf', 'shared_from_z'], context: { cycle: 2, sharedFrom: 'z', sharedAt: 1 } } });
    await settle();
    expect(b.ReflectionStore.add).toHaveBeenCalledExactlyOnceWith({ type: 'insight', content: 'Cache it', tags: ['perf', 'shared_from_a'],
      context: { cycle: 2, sharedFrom: 'a', sharedAt: expect.any(Number) } });
    expect(b.ReflectionStore.add.mock.calls[0][0].context.sharedAt).toBeGreaterThan(1);
  });

  it('stores a bounded number per minute from one peer and from all peers', async () => {
    const { b, deliver } = await swarm('a', 'b');
    for (let i = 0; i < 100; i += 1) deliver('a', 'b', 'reflection-share', { reflection });
    await settle();
    expect(b.ReflectionStore.add).toHaveBeenCalledTimes(20);
    for (let i = 0; i < 100; i += 1) deliver(`peer-${i}`, 'b', 'reflection-share', { reflection });
    await settle();
    expect(b.ReflectionStore.add).toHaveBeenCalledTimes(60);
  });
});

describe('artifacts', () => {
  it('announces a file within the size limit and refuses a missing, empty or larger one', async () => {
    const { a, b, of } = await swarm('a', 'b');
    await a.VFS.write('/data/full.txt', 'x'.repeat(LIMIT));
    await a.VFS.write('/data/other.txt', 'y'.repeat(LIMIT));
    await a.VFS.write('/data/large.txt', 'x'.repeat(LIMIT + 1));
    await a.VFS.write('/data/empty.txt', '');
    for (const path of ['/data/large.txt', '/data/missing.txt', '/data/empty.txt', '/../x', '']) {
      expect(await a.sync.announceArtifact(path)).toBe(0);
    }
    expect(of('artifact-announce')).toEqual([]);
    expect(await a.sync.announceArtifact('data/full.txt')).toBe(1);
    await a.sync.announceArtifact('/data/full.txt');
    await a.sync.announceArtifact('/data/other.txt');
    const [first, again, other] = b.of('swarm:artifact-available');
    expect(first).toEqual({ peerId: 'a', id: '/data/full.txt', name: 'full.txt', type: 'file', size: LIMIT,
      hash: expect.stringMatching(/^-?[0-9a-f]+$/), sha256: sha256('x'.repeat(LIMIT)) });
    expect(again).toEqual(first);
    expect([other.hash, other.sha256]).not.toEqual([first.hash, first.sha256]);
  });

  it.each([
    ['one byte', 1, [1]], ['exactly one chunk', CHUNK, [CHUNK]], ['one over a chunk', CHUNK + 1, [CHUNK, 1]],
    ['the size limit', LIMIT, Array(8).fill(CHUNK)]
  ])('transfers %s in bounded chunks and saves it under /shared', async (_case, size, lengths) => {
    const { a, b, of } = await swarm('a', 'b');
    const content = Array.from({ length: size }, (_, i) => String.fromCharCode(97 + (i % 25))).join('');
    await a.VFS.write('/data/report.txt', content);
    await a.sync.announceArtifact('/data/report.txt');
    expect(b.sync.requestArtifact('a', '/data/report.txt')).toBe(true);
    await until(() => b.of('swarm:artifact-received').length);
    const chunks = of('artifact-chunk').map(message => message.payload);
    expect(chunks.map(chunk => chunk.data.length)).toEqual(lengths);
    expect(chunks.map(chunk => [chunk.seq, chunk.total])).toEqual(lengths.map((_, i) => [i, lengths.length]));
    expect(of('artifact-ack').map(message => message.payload.seq)).toEqual(lengths.map((_, i) => i));
    expect(await b.VFS.read('/shared/data/report.txt')).toBe(content);
    expect(b.of('swarm:artifact-received')).toEqual([{ peerId: 'a', artifactId: '/data/report.txt', content, sharedFrom: 'a' }]);
    expect(b.sync.getStats()).toEqual({ syncedEntries: 0, ...IDLE });
  });

  it('transfers text whose characters straddle chunks', async () => {
    const { a, b } = await swarm('a', 'b');
    const content = `x${'\u{1F9EA}é'.repeat(20_000)}`;
    await a.VFS.write('/wide.txt', content);
    await a.sync.announceArtifact('/wide.txt');
    b.sync.requestArtifact('a', '/wide.txt');
    await until(() => b.of('swarm:artifact-received').length);
    expect(await b.VFS.read('/shared/wide.txt')).toBe(content);
  });
});

describe('serving files', () => {
  it.each([
    ['one never announced', '/.memory/secret.txt'], ['another spelling of an announced one', 'data/report.txt'],
    ['an announced one through a parent', '/data/../data/report.txt'], ['an announced one with spaces', ' /data/report.txt '],
    ['a path inside an announced one', '/data/report.txt/x'], ['its folder', '/data'], ['no path', undefined], ['an object', { id: 1 }], ['a list', ['/data/report.txt']]
  ])('sends nothing for %s', async (_case, id) => {
    const { a, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'public');
    await a.VFS.write('/.memory/secret.txt', 'private');
    await a.sync.announceArtifact('/data/report.txt');
    deliver('b', 'a', 'artifact-request', { id });
    await settle();
    expect(of('artifact-chunk')).toEqual([]);
  });

  it('reads nothing for a path it did not announce', async () => {
    const { a, deliver } = await swarm('a', 'b');
    await a.VFS.write('/secret.txt', 'private');
    a.reads.length = 0;
    deliver('b', 'a', 'artifact-request', { id: '/secret.txt' });
    await settle();
    expect(a.reads).toEqual([]);
    expect(a.logger.error).not.toHaveBeenCalled();
  });

  it('sends the announced bytes only, until the file is announced again', async () => {
    const { a, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'first');
    await a.sync.announceArtifact('/data/report.txt');
    await a.VFS.write('/data/report.txt', 'after');
    deliver('b', 'a', 'artifact-request', { id: '/data/report.txt' });
    await settle();
    expect(of('artifact-chunk')).toEqual([]);
    await a.sync.announceArtifact('/data/report.txt');
    deliver('b', 'a', 'artifact-request', { id: '/data/report.txt' });
    await until(() => of('artifact-chunk').length);
    expect(of('artifact-chunk')[0].payload.data).toBe('after');
  });

  it('sends nothing for an announced file that was deleted', async () => {
    const { a, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'first');
    await a.sync.announceArtifact('/data/report.txt');
    await a.VFS.delete('/data/report.txt');
    deliver('b', 'a', 'artifact-request', { id: '/data/report.txt' });
    await settle();
    expect(of('artifact-chunk')).toEqual([]);
  });

  it('answers one peer a bounded number of times a minute', async () => {
    const { a, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'public');
    await a.sync.announceArtifact('/data/report.txt');
    for (let i = 0; i < 40; i += 1) {
      deliver('b', 'a', 'artifact-request', { id: '/data/report.txt' });
      deliver('b', 'a', 'artifact-request', { id: '/data/report.txt' }); // while the first is still being read
      await delay(3);
    }
    await settle();
    expect(of('artifact-chunk')).toHaveLength(30);
  });

  it('keeps the latest 32 announced files on offer', async () => {
    const { a, deliver, of } = await swarm('a', 'b');
    for (let i = 0; i < 33; i += 1) {
      await a.VFS.write(`/note-${i}.txt`, 'public');
      await a.sync.announceArtifact(`/note-${i}.txt`);
    }
    expect([0, 1, 32].map(i => a.sync.isAnnounced(`/note-${i}.txt`))).toEqual([false, true, true]);
    for (const i of [0, 1]) deliver('b', 'a', 'artifact-request', { id: `/note-${i}.txt` });
    await until(() => of('artifact-chunk').length);
    await settle();
    expect(of('artifact-chunk').map(message => message.payload.artifactId)).toEqual(['/note-1.txt']);
  });

  it('sends nothing for an announcement replaced while the file is being read', async () => {
    const { a, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'public');
    await a.sync.announceArtifact('/data/report.txt');
    deliver('b', 'a', 'artifact-request', { id: '/data/report.txt' });
    await a.sync.announceArtifact('/data/report.txt');
    await settle();
    expect(of('artifact-chunk')).toEqual([]);
  });

  it('stops at the first chunk that cannot be sent', async () => {
    const { a, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'x'.repeat(LIMIT));
    await a.sync.announceArtifact('/data/report.txt');
    deliver('gone', 'a', 'artifact-request', { id: '/data/report.txt' });
    await until(() => of('artifact-chunk').length);
    await settle();
    expect(of('artifact-chunk')).toHaveLength(1);
  });

  it('tells a peer that joins later which files were announced', async () => {
    const { a, b, deliver, of } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'public');
    await a.sync.announceArtifact('/data/report.txt');
    b.EventBus.emit('swarm:peer-disconnected', { peerId: 'a' });
    expect(b.sync.requestArtifact('a', '/data/report.txt')).toBe(false);
    deliver('b', 'a', 'sync-request', {});
    expect(of('artifact-announce')).toHaveLength(2);
    expect(b.sync.requestArtifact('a', '/data/report.txt')).toBe(true);
    await until(() => b.of('swarm:artifact-received').length);
  });
});

describe('receiving files', () => {
  const requested = async (content = 'ABC', id = '/note.txt') => {
    const s = await swarm('a', 'b', 'c');
    offer(s.deliver, id, content);
    expect(s.b.sync.requestArtifact('a', id)).toBe(true);
    return s;
  };

  it('reassembles chunks by sequence when they arrive out of order or twice', async () => {
    const content = `${'A'.repeat(CHUNK)}${'B'.repeat(CHUNK)}C`;
    const { b, deliver, of } = await requested(content);
    const send = chunkOf(deliver), part = seq => send({ seq, total: 3, data: content.slice(seq * CHUNK, (seq + 1) * CHUNK) });
    part(2); part(0); part(2); part(0);
    expect(b.sync.getStats().pendingTransfers).toBe(1);
    expect(of('artifact-ack').map(message => message.payload.seq)).toEqual([2, 0]);
    expect(b.of('swarm:artifact-received')).toEqual([]);
    part(1);
    await until(() => b.of('swarm:artifact-received').length);
    expect(await b.VFS.read('/shared/note.txt')).toBe(content);
  });

  it('ignores chunks nobody asked for, with no state, reply or file', async () => {
    const { b, deliver, sent } = await swarm('a', 'b');
    offer(deliver, '/note.txt', 'ABC');
    const before = sent.length;
    for (let i = 0; i < 50; i += 1) chunkOf(deliver)({ transferId: `t${i}`, total: 2 });
    chunkOf(deliver)({});
    chunkOf(deliver)({ artifactId: '/../self/tools/Tool.js' });
    await settle();
    expect(b.sync.getStats()).toEqual({ syncedEntries: 0, ...IDLE });
    expect(sent.slice(before).every(message => message.from === 'a')).toBe(true);
    expect(await b.VFS.list('/')).toEqual([]);
    expect(b.of('swarm:artifact-received')).toEqual([]);
  });

  it('ignores chunks for a requested file from a peer it was not requested from', async () => {
    const { b, deliver } = await requested();
    chunkOf(deliver, 'c')({});
    await settle();
    expect(b.of('swarm:artifact-received')).toEqual([]);
    expect(b.sync.getStats()).toMatchObject({ pendingTransfers: 0, activeTransfers: 1 });
    chunkOf(deliver)({});
    await until(() => b.of('swarm:artifact-received').length);
    expect(b.of('swarm:artifact-received')[0].peerId).toBe('a');
  });

  it.each([
    ['a sequence beyond the total', { seq: 1 }], ['a negative sequence', { seq: -1 }], ['a fractional sequence', { seq: 0.5 }],
    ['a text sequence', { seq: '0' }], ['a property name as sequence', { seq: 'length' }], ['no sequence', { seq: undefined }],
    ['a zero total', { total: 0 }], ['a negative total', { total: -1 }], ['a huge total', { total: 2 ** 32 }], ['a fractional total', { total: 1.5 }],
    ['an unannounced total', { total: 2 }], ['short data', { data: 'AB' }], ['long data', { data: 'ABCD' }], ['data that is not text', { data: ['A', 'B', 'C'] }],
    ['an object that claims a length', { data: { length: 3 } }], ['no transfer id', { transferId: undefined }], ['a huge transfer id', { transferId: 't'.repeat(10_000) }],
    ['another file', { artifactId: '/other.txt' }], ['a file id that is not text', { artifactId: ['/note.txt'] }]
  ])('ignores a chunk with %s and still accepts the real one', async (_case, fields) => {
    const { b, deliver, of } = await requested();
    expect(() => chunkOf(deliver)(fields)).not.toThrow();
    expect(b.sync.getStats()).toMatchObject({ pendingTransfers: 0, activeTransfers: 1 });
    expect(of('artifact-ack')).toEqual([]);
    chunkOf(deliver)({});
    await until(() => b.of('swarm:artifact-received').length);
    expect(await b.VFS.read('/shared/note.txt')).toBe('ABC');
  });

  it.each([[0.5], ['0'], [NaN], [-0.5]])('ignores a whole chunk at sequence %s', async seq => {
    const content = 'A'.repeat(2 * CHUNK);
    const { b, deliver } = await requested(content);
    chunkOf(deliver)({ seq, total: 2, data: content.slice(0, CHUNK) });
    expect(b.sync.getStats()).toMatchObject({ pendingTransfers: 0, activeTransfers: 1 });
  });

  it('keeps to the transfer that answered first', async () => {
    const content = 'A'.repeat(CHUNK + 1);
    const { b, deliver } = await requested(content);
    const send = chunkOf(deliver);
    send({ total: 2, data: content.slice(0, CHUNK) });
    for (let i = 0; i < 50; i += 1) send({ transferId: `other${i}`, seq: 1, total: 2, data: 'Z' });
    expect(b.sync.getStats()).toMatchObject({ pendingTransfers: 1, activeTransfers: 1 });
    send({ seq: 1, total: 2, data: 'A' });
    await until(() => b.of('swarm:artifact-received').length);
  });

  it('refuses content that does not match the announced hash and frees the slot', async () => {
    const { b, deliver } = await requested();
    chunkOf(deliver)({ data: 'XYZ' });
    await until(() => b.of('swarm:artifact-rejected').length);
    expect(b.of('swarm:artifact-rejected')).toEqual([{ peerId: 'a', artifactId: '/note.txt' }]);
    expect(b.of('swarm:artifact-received')).toEqual([]);
    expect(await b.VFS.list('/')).toEqual([]);
    expect(b.sync.getStats()).toMatchObject(IDLE);
    expect(b.sync.requestArtifact('a', '/note.txt')).toBe(true);
  });

  it('checks against the announcement the request was made for', async () => {
    const { b, deliver } = await requested();
    offer(deliver, '/note.txt', 'XYZ');
    chunkOf(deliver)({ data: 'XYZ' });
    await until(() => b.of('swarm:artifact-rejected').length);
    expect(await b.VFS.list('/')).toEqual([]);
  });

  it('frees the slot when the file cannot be saved', async () => {
    const { b, deliver } = await requested();
    await b.VFS.close();
    chunkOf(deliver)({});
    await until(() => !b.sync.getStats().activeTransfers);
    expect(b.of('swarm:artifact-received')).toEqual([]);
  });

  it('saves nothing when the peer disconnects before the content is checked', async () => {
    const { b, deliver } = await requested();
    chunkOf(deliver)({});
    b.EventBus.emit('swarm:peer-disconnected', { peerId: 'a' });
    await settle();
    expect(await b.VFS.list('/')).toEqual([]);
    expect(b.sync.getStats()).toMatchObject(IDLE);
  });

  it('drops a transfer and the announcements of a peer that disconnects', async () => {
    const { b, deliver } = await requested();
    b.EventBus.emit('swarm:peer-disconnected', { peerId: 'a' });
    expect(b.sync.getStats()).toMatchObject(IDLE);
    expect(b.sync.requestArtifact('a', '/note.txt')).toBe(false);
    chunkOf(deliver)({});
    await settle();
    expect(b.of('swarm:artifact-received')).toEqual([]);
  });

  it.each([
    ['no SHA-256', { sha256: undefined }], ['a hash that is not SHA-256', { sha256: 'abc' }], ['a hash that is not text', { sha256: {} }],
    ['an empty file', { size: 0 }], ['an oversized file', { size: LIMIT + 1 }], ['a negative size', { size: -1 }], ['a fractional size', { size: 1.5 }],
    ['a text size', { size: '3' }], ['a path that is not normalized', { id: 'note.txt' }], ['a path that leaves /shared', { id: '/../note.txt' }],
    ['a path with a control character', { id: '/note\n.txt' }], ['a long path', { id: `/${'x'.repeat(10_000)}` }]
  ])('requests nothing announced with %s', async (_case, fields) => {
    const { b, deliver, of } = await swarm('a', 'b');
    offer(deliver, '/note.txt', 'ABC', fields);
    expect(b.sync.requestArtifact('a', fields.id || '/note.txt')).toBe(false);
    expect(of('artifact-request')).toEqual([]);
    expect(b.sync.getStats()).toMatchObject(IDLE);
  });

  it('reports an older peer\'s announcement without SHA-256 but does not make it requestable', async () => {
    const { b, deliver } = await swarm('a', 'b');
    offer(deliver, '/note.txt', 'ABC', { sha256: undefined, name: '../x', type: {}, hash: { x: 1 } });
    expect(b.of('swarm:artifact-available')).toEqual([{ peerId: 'a', id: '/note.txt', name: 'note.txt', type: 'file', size: 3, hash: null, sha256: null }]);
    expect(b.sync.getAnnouncement('a', '/note.txt')).toBeNull();
  });

  it('requests a file only from the peer that announced it', async () => {
    const { b, deliver } = await swarm('a', 'b', 'c');
    offer(deliver, '/note.txt', 'ABC');
    expect(b.sync.requestArtifact('c', '/note.txt')).toBe(false);
    expect(b.sync.requestArtifact('a', 'note.txt')).toBe(true);
  });

  it('remembers a bounded number of announcements, the latest of each peer', async () => {
    const { b, deliver } = await swarm('a', 'b');
    for (let i = 0; i < 100; i += 1) offer(deliver, `/note-${i}.txt`, 'ABC');
    expect(b.sync.getAnnouncement('a', '/note-0.txt')).toBeNull();
    expect(b.sync.getAnnouncement('a', '/note-67.txt')).toBeNull();
    expect(b.sync.getAnnouncement('a', '/note-68.txt')).toMatchObject({ size: 3, sha256: sha256('ABC') });
    for (let i = 0; i < 100; i += 1) deliver(`peer-${i}`, 'b', 'artifact-announce', { id: '/n', size: 3, sha256: sha256('ABC') });
    expect(b.sync.getAnnouncement('a', '/note-99.txt')).toBeNull();
    expect(b.sync.getAnnouncement('peer-99', '/n')).not.toBeNull();
  });
});

describe('transfer limits', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs at most three transfers, one per file and peer, and frees the slot on completion', async () => {
    const { b, deliver, of } = await swarm('a', 'b');
    for (const id of ['/1', '/2', '/3', '/4']) offer(deliver, id, 'done');
    for (const id of ['/1', '/2']) expect(b.sync.requestArtifact('a', id)).toBe(true);
    expect(b.sync.requestArtifact('a', '/1')).toBe(false);
    expect(b.sync.requestArtifact('a', '/3')).toBe(true);
    expect(b.sync.requestArtifact('a', '/4')).toBe(false);
    expect(of('artifact-request').map(message => message.payload.id)).toEqual(['/1', '/2', '/3']);
    chunkOf(deliver)({ artifactId: '/2', data: 'done' });
    await until(() => b.of('swarm:artifact-received').length);
    expect(b.sync.requestArtifact('a', '/4')).toBe(true);
  });

  it('frees the slot when the request cannot be sent', async () => {
    const { b, deliver } = await swarm('a', 'b');
    deliver('gone', 'b', 'artifact-announce', { id: '/x', size: 3, sha256: sha256('ABC') });
    expect(b.sync.requestArtifact('gone', '/x')).toBe(false);
    expect(b.sync.getStats()).toMatchObject(IDLE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('frees the slot and reports a peer that never answers', async () => {
    const { b, deliver } = await swarm('a', 'b');
    offer(deliver, '/silent', 'ABC');
    b.sync.requestArtifact('a', '/silent');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(b.of('swarm:artifact-timeout')).toEqual([]);
    expect(b.sync.getStats().activeTransfers).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(b.of('swarm:artifact-timeout')).toEqual([{ peerId: 'a', artifactId: '/silent' }]);
    expect(b.sync.getStats().activeTransfers).toBe(0);
    expect(b.sync.requestArtifact('a', '/silent')).toBe(true);
  });

  it('a peer that sends only unusable chunks does not hold the slot longer', async () => {
    const { b, deliver } = await swarm('a', 'b');
    offer(deliver, '/note.txt', 'ABC');
    b.sync.requestArtifact('a', '/note.txt');
    await vi.advanceTimersByTimeAsync(20_000);
    chunkOf(deliver)({ total: 9 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.of('swarm:artifact-timeout')).toHaveLength(1);
    expect(b.sync.getStats()).toMatchObject(IDLE);
  });

  it('drops a transfer that stops part way, and a late chunk does not complete it', async () => {
    const { b, deliver } = await swarm('a', 'b');
    const content = 'A'.repeat(CHUNK + 1), send = chunkOf(deliver);
    offer(deliver, '/note.txt', content);
    b.sync.requestArtifact('a', '/note.txt');
    send({ total: 2, data: content.slice(0, CHUNK) });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(b.sync.getStats()).toMatchObject(IDLE);
    expect(b.of('swarm:artifact-timeout')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    send({ seq: 1, total: 2, data: 'A' });
    await settle();
    expect(b.of('swarm:artifact-received')).toEqual([]);
    expect(b.sync.getStats()).toMatchObject(IDLE);
  });
});

describe('agent tools', () => {
  it('share and request a file, then say why one cannot be shared or requested', async () => {
    const { a, b } = await swarm('a', 'b');
    await a.VFS.write('/data/report.txt', 'public');
    await a.VFS.write('/data/large.txt', 'x'.repeat(LIMIT + 1));
    expect(await requestFile.call({ peerId: 'a', path: '/data/report.txt' }, b.deps)).toMatch(/has not announced \/data\/report.txt with a SHA-256/);
    expect(await shareFile.call({ path: 'data/report.txt' }, a.deps)).toMatch(/^Announced data\/report.txt to 1 peer/);
    expect(await requestFile.call({ peerId: 'a', path: 'data/report.txt' }, b.deps)).toMatch(/saved to \/shared\/data\/report.txt/);
    await until(() => b.of('swarm:artifact-received').length);
    expect(await b.VFS.read('/shared/data/report.txt')).toBe('public');
    expect(await shareFile.call({ path: '/data/large.txt' }, a.deps)).toMatch(/^Could not announce \/data\/large.txt/);
  });

  it('says an announced file waits for peers when nobody is connected', async () => {
    const { a } = await swarm('a');
    await a.VFS.write('/data/report.txt', 'public');
    expect(await shareFile.call({ path: '/data/report.txt' }, a.deps)).toMatch(/no peers connected/);
    await a.VFS.write('/data/report.txt', '');
    expect(await shareFile.call({ path: '/data/report.txt' }, a.deps)).toMatch(/^Could not announce/);
  });
});
