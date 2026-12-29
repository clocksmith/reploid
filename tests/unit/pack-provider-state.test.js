import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

import { compareKeys, createSqliteIndexedDB } from '../../server/jobs/sqlite-indexeddb.js';
import { openPackProviderIdentity, openPackProviderState } from '../../server/jobs/provider-state.js';
import { createSigningKeyPair, exportPrivateKey } from '../../shared/pool/inference-receipt.js';
import { openPackReleaseCheckpoints } from '../../shared/infrastructure/pack-release-storage.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const folders = [];
const folder = async () => { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-provider-state-')); folders.push(dir); return dir; };
afterEach(async () => { for (const dir of folders.splice(0)) await fs.rm(dir, { recursive: true, force: true }); });

const request = operation => new Promise((resolve, reject) => { operation.onsuccess = () => resolve(operation.result); operation.onerror = () => reject(operation.error); });
const open = (factory, name, version, upgrade) => new Promise((resolve, reject) => {
  const opening = factory.open(name, version);
  opening.onupgradeneeded = () => upgrade?.(opening.result);
  opening.onsuccess = () => resolve(opening.result);
  opening.onerror = () => reject(opening.error);
});
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
const hash = digit => `sha256:${String(digit).repeat(64)}`;

describe('SQLite stand-in for the IndexedDB the Pack journal uses', () => {
  it('persists release checkpoints by namespace and refuses rollback, fork and stale updates after reopen', async () => {
    const dir = await folder();
    const checkpoints = () => openPackReleaseCheckpoints({ indexedDB: createSqliteIndexedDB(dir) });
    const start = { sequence: 0, digest: null }, next = { sequence: 2, digest: hash('a') };
    const key = hash('1');
    let store = await checkpoints();
    try {
      expect(await store.read(key)).toEqual(start);
      expect(await store.advance(key, start, next)).toEqual(next);
    } finally { store.close(); }
    store = await checkpoints();
    try {
      expect(await store.read(hash('2'))).toEqual(start);
      expect(await store.read(key)).toEqual(next);
      await expect(store.advance(key, start, { sequence: 3, digest: hash('c') })).rejects.toThrow('changed');
      for (const sequence of [1, 2]) {
        await expect(store.advance(key, next, { sequence, digest: hash('b') })).rejects.toThrow('rollback or fork');
      }
      expect(await store.read(key)).toEqual(next);
    } finally { store.close(); }
  });

  it('orders keys as IndexedDB does: numbers, strings, then arrays element by element', () => {
    const keys = [['a', 10], 'b', 3, ['a', 2], 'a', -1, ['a'], ['b', 0]];
    expect([...keys].sort(compareKeys)).toEqual([-1, 3, 'a', 'b', ['a'], ['a', 2], ['a', 10], ['b', 0]]);
  });

  it('commits a transaction once no request is outstanding, rolls back a failed one, and keeps data across reopening', async () => {
    const dir = await folder();
    const upgrade = db => { db.createObjectStore('items', { keyPath: 'key' }).createIndex('group', 'group'); };
    let db = await open(createSqliteIndexedDB(dir), 'store:one', 1, upgrade);
    let tx = db.transaction(['items'], 'readwrite');
    const items = tx.objectStore('items');
    await request(items.add({ key: ['g', 2], group: 'g', n: 2 }));
    await request(items.add({ key: ['g', 10], group: 'g', n: 10 }));
    await request(items.put({ key: 'other', group: 'h', n: 1 }));
    await done(tx);

    tx = db.transaction(['items'], 'readwrite');
    await request(tx.objectStore('items').put({ key: 'late', group: 'g', n: 3 }));
    await expect(request(tx.objectStore('items').add({ key: ['g', 2], group: 'g', n: 0 }))).rejects.toMatchObject({ name: 'ConstraintError' });
    await expect(done(tx)).rejects.toMatchObject({ name: 'ConstraintError' });
    db.close();

    db = await open(createSqliteIndexedDB(dir), 'store:one', 1);
    tx = db.transaction(['items'], 'readwrite');
    const reopened = tx.objectStore('items');
    expect((await request(reopened.getAll())).map(item => item.n)).toEqual([1, 2, 10]);
    expect(await request(reopened.index('group').getAllKeys('g'))).toEqual([['g', 2], ['g', 10]]);
    await request(reopened.delete(['g', 2]));
    expect((await request(reopened.index('group').getAll('g'))).map(item => item.n)).toEqual([10]);
    await done(tx);
    db.close();
    const file = (await fs.readdir(dir)).find(name => name.endsWith('.sqlite'));
    expect((await fs.stat(path.join(dir, file))).mode & 0o077).toBe(0);
  });

  it('fails a transaction, and each of its requests, while another connection holds the file, then works again', async () => {
    const dir = await folder();
    const db = await open(createSqliteIndexedDB(dir), 'store:lock', 1, db => db.createObjectStore('items', { keyPath: 'key' }));
    const file = path.join(dir, (await fs.readdir(dir)).find(name => name.endsWith('.sqlite')));
    const other = new DatabaseSync(file);
    other.exec('PRAGMA busy_timeout = 0');
    other.exec('BEGIN IMMEDIATE');
    const tx = db.transaction(['items'], 'readwrite');
    const pending = request(tx.objectStore('items').put({ key: 'a' }));
    await expect(pending).rejects.toThrow(/locked|busy/i);
    await expect(done(tx)).rejects.toThrow(/locked|busy/i);
    other.exec('ROLLBACK');
    other.close();
    const retry = db.transaction(['items'], 'readwrite');
    await request(retry.objectStore('items').put({ key: 'a' }));
    await done(retry);
    db.close();
  }, 15_000);

  it('leaves no lock or handle after a failed upgrade, and closes once', async () => {
    const dir = await folder();
    const factory = createSqliteIndexedDB(dir);
    await expect(open(factory, 'store:bad', 1, () => { throw new Error('upgrade failed'); })).rejects.toThrow(/upgrade failed/);
    const file = path.join(dir, (await fs.readdir(dir)).find(name => name.endsWith('.sqlite')));
    const other = new DatabaseSync(file);
    other.exec('PRAGMA busy_timeout = 0');
    other.exec('BEGIN IMMEDIATE');
    other.exec('ROLLBACK');
    other.close();
    const db = await open(factory, 'store:bad', 1, db => db.createObjectStore('items', { keyPath: 'key' }));
    expect(db.objectStoreNames.contains('items')).toBe(true);
    db.close();
    db.close();
  });

  it('runs overlapping transactions one after the other', async () => {
    const db = await open(createSqliteIndexedDB(await folder()), 'store:two', 1, db => db.createObjectStore('counter', { keyPath: 'key' }));
    const bump = async () => {
      const tx = db.transaction(['counter'], 'readwrite');
      const store = tx.objectStore('counter');
      const [current] = await request(store.getAll());
      await request(store.put({ key: 'c', n: (current?.n ?? 0) + 1 }));
      await done(tx);
    };
    await Promise.all(Array.from({ length: 8 }, bump));
    const tx = db.transaction(['counter'], 'readwrite');
    expect(await request(tx.objectStore('counter').getAll())).toEqual([{ key: 'c', n: 8 }]);
    await done(tx);
    db.close();
  });
});

describe('Node Pack provider state', () => {
  it('keeps one signing identity in an owner-only file and refuses a damaged one', async () => {
    const dir = await folder();
    const file = path.join(dir, 'identity.json');
    const first = await openPackProviderIdentity(file);
    const again = await openPackProviderIdentity(file);
    expect(again.keyId).toBe(first.keyId);
    const racing = path.join(dir, 'racing.json');
    const opened = await Promise.all(Array.from({ length: 4 }, () => openPackProviderIdentity(racing)));
    expect(new Set(opened.map(identity => identity.keyId)).size).toBe(1);
    await fs.writeFile(path.join(dir, 'null.json'), 'null', { mode: 0o600 });
    await expect(openPackProviderIdentity(path.join(dir, 'null.json'))).rejects.toThrow(/Invalid Pack provider identity/);
    expect(first.keyId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect((await fs.stat(file)).mode & 0o077).toBe(0);
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...stored, keyId: hash(1) }), { mode: 0o600 });
    await expect(openPackProviderIdentity(file)).rejects.toThrow(/Invalid Pack provider identity/);
    const stranger = await createSigningKeyPair();
    await fs.writeFile(file, JSON.stringify({ ...stored, privateKey: await exportPrivateKey(stranger.privateKey) }), { mode: 0o600 });
    await expect(openPackProviderIdentity(file)).rejects.toThrow(/does not match/);
  });

  it('keeps an attempt and its signed updates across a provider restart, with the browser journal\'s rules', async () => {
    const directory = await folder();
    const attempt = { requesterId: hash(2), jobId: 'job-1', attemptId: 'attempt-1', jobHash: hash(3), expiresAt: Date.now() + 60_000,
      binding: { requestHash: hash(4), assignmentId: 'assignment-1', attemptNumber: 1, operation: 'generate', model: { id: 'm' }, adapterSet: [] } };
    const update = (index, status, previous) => ({ messageHash: hash(5 + index), body: { jobHash: attempt.jobHash,
      requestHash: attempt.binding.requestHash, updateIndex: index, previousUpdateHash: previous, status } });

    let state = await openPackProviderState({ directory });
    const keyId = state.identity.keyId;
    expect((await state.journal.claim(attempt, 'owner-1')).created).toBe(true);
    await state.journal.markRunning(attempt, 'owner-1');
    await state.journal.append(attempt, 'owner-1', update(0, 'partial', null));
    await expect(state.journal.append(attempt, 'owner-1', update(2, 'partial', hash(5)))).rejects.toThrow(/does not extend durable stream/);
    expect(await state.journal.getStats()).toMatchObject({ attempts: 1, storage: 'sqlite', persistence: 'node-file' });
    state.journal.close();

    state = await openPackProviderState({ directory });
    expect(state.identity.keyId).toBe(keyId);
    // The restarted provider is a new writer: the running attempt is interrupted, its partial update kept.
    const { created, record } = await state.journal.claim(attempt, 'owner-2');
    expect(created).toBe(false);
    expect(record).toMatchObject({ status: 'interrupted', outcome: 'provider-replaced', owner: 'owner-2' });
    expect(record.updates.map(entry => entry.body.status)).toEqual(['partial']);
    const cancelled = await state.journal.cancel(attempt, 'owner-2');
    expect(cancelled.status).toBe('cancelled');
    state.journal.close();
  });
});
