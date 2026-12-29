/**
 * @fileoverview The part of IndexedDB used by the Pack job journal and release checkpoints, kept in one
 * SQLite file per database so a Node provider retains both across restarts.
 *
 * Covered: open with a version and an upgrade that creates object stores (inline or explicit keys) and single-field
 * indexes; readwrite transactions over named stores; get, getAll, put, add, delete, and an index's getAll and
 * getAllKeys. Keys are strings, numbers or arrays of them, ordered as IndexedDB orders them; values are JSON.
 *
 * Each transaction runs in one SQLite transaction (WAL, synchronous FULL) and commits, as IndexedDB does, once
 * a turn of the event loop passes with no request outstanding. Transactions run one at a time. A failed
 * request aborts its transaction. The file and its folder are owner-only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS stores (name TEXT PRIMARY KEY, key_path TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS store_indexes (store TEXT NOT NULL, name TEXT NOT NULL, key_path TEXT NOT NULL, PRIMARY KEY (store, name))',
  'CREATE TABLE IF NOT EXISTS records (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (store, key))',
  'CREATE TABLE IF NOT EXISTS index_entries (store TEXT NOT NULL, name TEXT NOT NULL, index_key TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (store, name, index_key, key))'
];

const domError = (name, message) => Object.assign(new Error(message), { name });
const TYPE_RANKS = { number: 1, string: 2, object: 3 };
const typeRank = key => TYPE_RANKS[typeof key];

function assertKey(key) {
  if (typeof key === 'number' && Number.isFinite(key)) return key;
  if (typeof key === 'string') return key;
  if (Array.isArray(key)) { key.forEach(assertKey); return key; }
  throw domError('DataError', 'Unsupported key: only numbers, strings and arrays of them');
}

/** IndexedDB key order: numbers, then strings, then arrays, element by element. */
export function compareKeys(left, right) {
  if (typeRank(left) !== typeRank(right)) return typeRank(left) - typeRank(right);
  if (Array.isArray(left)) {
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      const difference = compareKeys(left[index], right[index]);
      if (difference) return difference;
    }
    return left.length - right.length;
  }
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

// Fires a transaction's handler in a later task, as IndexedDB does: after the handlers of its last requests.
const fire = (target, handler, event = {}) => setImmediate(() => target[handler]?.({ target, ...event }));

function createRequest() {
  return { result: undefined, error: null, onsuccess: null, onerror: null, readyState: 'pending' };
}

/**
 * An IDBFactory-like object whose databases live in `directory` (created owner-only). `open(name, version)`
 * maps the name to one file, so names may hold any characters.
 */
export function createSqliteIndexedDB(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new TypeError('An absolute directory is required');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fileFor = name => path.join(directory, `${createHash('sha256').update(String(name)).digest('hex').slice(0, 32)}.sqlite`);
  return {
    open(name, version) {
      const opening = { ...createRequest(), onupgradeneeded: null, onblocked: null, transaction: null };
      setTimeout(() => {
        let sqlite = null, upgrading = false;
        try {
          const file = fileFor(name);
          if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, 'wx', 0o600));
          const stat = fs.lstatSync(file);
          if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
            throw domError('SecurityError', 'Journal file must be a regular owner-only file');
          }
          sqlite = new DatabaseSync(file);
          sqlite.exec('PRAGMA journal_mode = WAL');
          sqlite.exec('PRAGMA synchronous = FULL');
          sqlite.exec('PRAGMA busy_timeout = 5000');
          for (const statement of SCHEMA) sqlite.exec(statement);
          const db = createDatabase(sqlite, name);
          const stored = Number(sqlite.prepare("SELECT value FROM meta WHERE name = 'version'").get()?.value || 0);
          const requested = version === undefined ? Math.max(stored, 1) : version;
          if (!Number.isSafeInteger(requested) || requested < 1) throw new TypeError('Invalid database version');
          if (requested < stored) throw domError('VersionError', `Stored version ${stored} is newer than ${requested}`);
          opening.result = db;
          if (requested > stored) {
            sqlite.exec('BEGIN IMMEDIATE');
            upgrading = true;
            let aborted = false;
            opening.transaction = { abort() { aborted = true; } };
            db.upgrading = true;
            try { opening.onupgradeneeded?.({ target: opening, oldVersion: stored, newVersion: requested }); }
            finally { db.upgrading = false; }
            if (aborted) throw domError('AbortError', 'Upgrade aborted');
            sqlite.prepare("INSERT INTO meta (name, value) VALUES ('version', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(String(requested));
            sqlite.exec('COMMIT');
            upgrading = false;
          }
          opening.readyState = 'done';
          opening.onsuccess?.({ target: opening });
        } catch (error) {
          // A failed open leaves no lock and no open handle behind.
          if (upgrading) { try { sqlite.exec('ROLLBACK'); } catch { /* Nothing to roll back. */ } }
          try { sqlite?.close(); } catch { /* Already closed. */ }
          opening.readyState = 'done';
          opening.error = error;
          opening.onerror?.({ target: opening });
        }
      }, 0);
      return opening;
    }
  };
}

function createDatabase(sqlite, name) {
  const statements = {
    stores: sqlite.prepare('SELECT name, key_path FROM stores'),
    indexes: sqlite.prepare('SELECT store, name, key_path FROM store_indexes'),
    addStore: sqlite.prepare('INSERT INTO stores (name, key_path) VALUES (?, ?)'),
    addIndex: sqlite.prepare('INSERT INTO store_indexes (store, name, key_path) VALUES (?, ?, ?)'),
    all: sqlite.prepare('SELECT key, value FROM records WHERE store = ?'),
    get: sqlite.prepare('SELECT value FROM records WHERE store = ? AND key = ?'),
    put: sqlite.prepare('INSERT INTO records (store, key, value) VALUES (?, ?, ?) ON CONFLICT(store, key) DO UPDATE SET value = excluded.value'),
    remove: sqlite.prepare('DELETE FROM records WHERE store = ? AND key = ?'),
    entries: sqlite.prepare('SELECT key FROM index_entries WHERE store = ? AND name = ? AND index_key = ?'),
    addEntry: sqlite.prepare('INSERT OR IGNORE INTO index_entries (store, name, index_key, key) VALUES (?, ?, ?, ?)'),
    removeEntries: sqlite.prepare('DELETE FROM index_entries WHERE store = ? AND key = ?')
  };
  const schema = () => {
    const stores = new Map(statements.stores.all().map(row => [row.name, { keyPath: row.key_path, indexes: new Map() }]));
    for (const row of statements.indexes.all()) stores.get(row.store)?.indexes.set(row.name, row.key_path);
    return stores;
  };
  let stores = schema();
  let closed = false;
  let queue = Promise.resolve();

  const db = {
    name, upgrading: false, onversionchange: null,
    get objectStoreNames() { return { contains: storeName => stores.has(storeName), length: stores.size }; },
    createObjectStore(storeName, { keyPath } = {}) {
      if (!db.upgrading) throw domError('InvalidStateError', 'Object stores are created only during an upgrade');
      if (keyPath !== undefined && (typeof keyPath !== 'string' || !keyPath)) throw domError('InvalidAccessError', 'Invalid key path');
      // The existing NOT NULL column reserves the empty path for a key supplied with each write.
      statements.addStore.run(storeName, keyPath ?? '');
      stores = schema();
      return {
        createIndex(indexName, indexKeyPath) {
          if (typeof indexKeyPath !== 'string' || !indexKeyPath) throw domError('InvalidAccessError', 'A string index key path is required');
          statements.addIndex.run(storeName, indexName, indexKeyPath);
          stores = schema();
        }
      };
    },
    transaction(names, mode = 'readonly') {
      if (closed) throw domError('InvalidStateError', 'Database is closed');
      const scope = [].concat(names);
      for (const storeName of scope) if (!stores.has(storeName)) throw domError('NotFoundError', `No object store ${storeName}`);
      return createTransaction(scope, mode);
    },
    close() {
      if (closed) return;
      closed = true;
      queue.then(() => sqlite.close(), () => sqlite.close());
    }
  };

  function createTransaction(scope, mode) {
    const pending = [];
    let state = 'waiting', outstanding = 0, check = null;
    const tx = { mode, error: null, oncomplete: null, onabort: null, onerror: null,
      objectStore(storeName) {
        if (!scope.includes(storeName)) throw domError('NotFoundError', `${storeName} is not in this transaction`);
        return objectStore(storeName);
      },
      abort() {
        if (state === 'committed' || state === 'aborted') throw domError('InvalidStateError', 'Transaction already finished');
        finish(domError('AbortError', 'Transaction aborted'));
      }
    };
    let release;
    const turn = new Promise(resolve => { release = resolve; });
    const previous = queue;
    queue = previous.then(() => turn);
    previous.then(() => {
      if (state === 'aborted') { release(); return; }
      // A lock another connection holds past busy_timeout fails the whole transaction and each queued request.
      try { sqlite.exec('BEGIN IMMEDIATE'); }
      catch (error) { finish(error); return; }
      state = 'active';
      for (const { run } of pending.splice(0)) run();
      schedule();
    });

    function schedule() {
      if (check || state !== 'active') return;
      check = setImmediate(() => {
        check = null;
        if (state !== 'active' || outstanding > 0 || pending.length) return;
        try {
          sqlite.exec('COMMIT');
          state = 'committed';
          release();
          fire(tx, 'oncomplete');
        } catch (error) { finish(error); }
      });
    }
    function finish(error) {
      if (state === 'committed' || state === 'aborted') return;
      const wasActive = state === 'active';
      state = 'aborted';
      if (check) { clearImmediate(check); check = null; }
      if (wasActive) { try { sqlite.exec('ROLLBACK'); } catch { /* Nothing to roll back. */ } }
      tx.error = error;
      for (const { fail } of pending.splice(0)) fail(error);
      release();
      fire(tx, 'onabort');
    }
    function request(operation) {
      const req = createRequest();
      if (state === 'committed' || state === 'aborted') throw domError('TransactionInactiveError', 'Transaction is not active');
      outstanding += 1;
      const fail = error => {
        req.readyState = 'done';
        req.error = error;
        queueMicrotask(() => { outstanding -= 1; req.onerror?.({ target: req }); });
      };
      const run = () => {
        if (state !== 'active') { fail(tx.error || domError('TransactionInactiveError', 'Transaction is not active')); return; }
        try {
          if (mode !== 'readwrite' && operation.writes) throw domError('ReadOnlyError', 'Transaction is read-only');
          req.result = operation.run();
          req.readyState = 'done';
          // A request whose transaction failed meanwhile reports that failure, not its rolled-back result.
          queueMicrotask(() => {
            outstanding -= 1;
            if (state === 'aborted') { req.error = tx.error; req.onerror?.({ target: req }); return; }
            req.onsuccess?.({ target: req }); schedule();
          });
        } catch (error) {
          req.readyState = 'done';
          req.error = error;
          queueMicrotask(() => {
            outstanding -= 1;
            req.onerror?.({ target: req });
            tx.onerror?.({ target: req });
            finish(error);
          });
        }
      };
      if (state === 'active') run(); else pending.push({ run, fail });
      return req;
    }
    function objectStore(storeName) {
      const { keyPath } = stores.get(storeName);
      const read = () => statements.all.all(storeName)
        .map(row => ({ key: JSON.parse(row.key), value: JSON.parse(row.value) }))
        .sort((left, right) => compareKeys(left.key, right.key));
      const write = (value, suppliedKey, { overwrite }) => {
        if (keyPath && suppliedKey !== undefined) throw domError('DataError', 'Inline keys cannot be overridden');
        const key = assertKey(keyPath ? value?.[keyPath] : suppliedKey);
        const encoded = JSON.stringify(key);
        if (!overwrite && statements.get.get(storeName, encoded)) throw domError('ConstraintError', 'Key already exists');
        statements.put.run(storeName, encoded, JSON.stringify(value));
        statements.removeEntries.run(storeName, encoded);
        for (const [indexName, indexKeyPath] of stores.get(storeName).indexes) {
          if (value[indexKeyPath] === undefined) continue;
          statements.addEntry.run(storeName, indexName, JSON.stringify(assertKey(value[indexKeyPath])), encoded);
        }
        return key;
      };
      const limit = (rows, count) => (count === undefined || count === null ? rows : rows.slice(0, count));
      return {
        get: key => request({ run: () => {
          const row = statements.get.get(storeName, JSON.stringify(assertKey(key)));
          return row ? JSON.parse(row.value) : undefined;
        } }),
        getAll: (query = null, count) => request({ run: () => {
          if (query !== null && query !== undefined) throw domError('DataError', 'Only an unbounded getAll is supported');
          return limit(read().map(row => row.value), count);
        } }),
        put: (value, key) => request({ writes: true, run: () => write(value, key, { overwrite: true }) }),
        add: (value, key) => request({ writes: true, run: () => write(value, key, { overwrite: false }) }),
        delete: key => request({ writes: true, run: () => {
          const encoded = JSON.stringify(assertKey(key));
          statements.remove.run(storeName, encoded);
          statements.removeEntries.run(storeName, encoded);
        } }),
        index(indexName) {
          if (!stores.get(storeName).indexes.has(indexName)) throw domError('NotFoundError', `No index ${indexName}`);
          const keysFor = indexKey => statements.entries.all(storeName, indexName, JSON.stringify(assertKey(indexKey)))
            .map(row => JSON.parse(row.key)).sort(compareKeys);
          return {
            getAll: indexKey => request({ run: () => keysFor(indexKey)
              .map(key => JSON.parse(statements.get.get(storeName, JSON.stringify(key)).value)) }),
            getAllKeys: indexKey => request({ run: () => keysFor(indexKey) })
          };
        }
      };
    }
    return tx;
  }
  return db;
}
