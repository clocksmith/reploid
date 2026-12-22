/** Native atomic attempt storage. Poolday supplies resolved policy and verifies signed evidence. */
import { snapshotJson } from '../config/index.js';

const assert = (ok, message) => { if (!ok) throw new Error(`Pack job journal: ${message}`); };
const bindingIdentity = value => JSON.stringify(snapshotJson(value));
const digest = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
const size = value => new TextEncoder().encode(JSON.stringify(value)).length;
const request = operation => new Promise((resolve, reject) => {
  operation.onsuccess = () => resolve(operation.result);
  operation.onerror = () => reject(operation.error);
});
const keyFor = value => JSON.stringify([value.requesterId, value.jobId, value.attemptId]);

// One attempt in this many, rounded down, may be a cancellation for a job never seen here: it needs no authorization, so
// anyone can send one. The rest is always left for jobs.
const UNSEEN_JOB_SHARE = 4;
// `storage` names what backs `indexedDB` in getStats: a browser's own, or a Node file (server/jobs/sqlite-indexeddb.js).
const STORAGE_LABELS = [{ storage: 'indexeddb', persistence: 'browser-managed' }, { storage: 'sqlite', persistence: 'node-file' }];

export async function openPackJobJournal({ providerId, policy: policyInput, name, maxAttempts, maxBytes,
  indexedDB = globalThis.indexedDB, storage = STORAGE_LABELS[0] } = {}) {
  const label = STORAGE_LABELS.find(entry => entry.storage === storage?.storage && entry.persistence === storage?.persistence);
  assert(label, 'unknown storage label');
  const policy = structuredClone(policyInput);
  assert(digest(providerId) && indexedDB && policy, 'provider identity, resolved policy and IndexedDB required');
  for (const field of ['databaseVersion', 'maxRecords', 'recordCeiling', 'maxSavedBytes', 'byteCeiling',
    'retentionMs', 'maxFutureMs', 'maxIdentityCharacters', 'storageTimeoutMs']) {
    assert(Number.isSafeInteger(policy[field]) && policy[field] > 0, `policy.${field} required`);
  }
  assert(policy.storageFailureBehavior === 'reject' && policy.durability === 'strict'
    && policy.cleanup === 'expire-then-delete-after-retention', 'unsupported storage policy');
  name = name === undefined ? policy.databaseName : name;
  maxAttempts = maxAttempts === undefined ? policy.maxRecords : maxAttempts;
  maxBytes = maxBytes === undefined ? policy.maxSavedBytes : maxBytes;
  assert(typeof name === 'string' && name.length > 0 && typeof policy.storeName === 'string'
    && Number.isSafeInteger(maxAttempts) && maxAttempts > 0 && maxAttempts <= policy.recordCeiling
    && Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= policy.byteCeiling, 'invalid storage bounds');
  assert(typeof policy.updatesStoreName === 'string' && policy.updatesStoreName !== policy.storeName
    && policy.updatesLayoutSchema === 'reploid.pack-job-updates/v1', 'incremental update storage policy required');
  const descriptor = input => {
    const value = structuredClone(input);
    assert(digest(value?.requesterId) && digest(value.jobHash), 'exact requester and signed job hashes required');
    for (const field of ['jobId', 'attemptId']) assert(typeof value[field] === 'string' && value[field].length > 0
      && value[field].length <= policy.maxIdentityCharacters, 'bounded attempt identity required');
    assert(Number.isSafeInteger(value.expiresAt) && value.expiresAt > Date.now()
      && value.expiresAt <= Date.now() + policy.maxFutureMs, 'bounded future expiry required');
    assert(value.binding === null || (value.binding && digest(value.binding.requestHash)
      && typeof value.binding.assignmentId === 'string' && Number.isSafeInteger(value.binding.attemptNumber)
      && value.binding.attemptNumber > 0 && value.binding.operation && value.binding.model && Array.isArray(value.binding.adapterSet)), 'explicit immutable attempt binding required');
    // The signed job itself, when given, is kept with its attempt: a provider that restarts can authorize it again and
    // answer a withdrawal from what it stored. It must be the very envelope the attempt names.
    assert(value.job === undefined || (value.job?.messageHash === value.jobHash && value.job.fromPeerId === value.requesterId),
      'retained job must be the attempt\'s own signed envelope');
    return { requesterId: value.requesterId, jobId: value.jobId, attemptId: value.attemptId,
      jobHash: value.jobHash, expiresAt: value.expiresAt, binding: value.binding, ...(value.job ? { job: value.job } : {}) };
  };
  const opening = indexedDB.open(`${name}:${providerId}`, policy.databaseVersion);
  const db = await new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } };
    const timer = setTimeout(() => fail(new Error('Pack job journal open deadline exceeded')), policy.storageTimeoutMs);
    opening.onupgradeneeded = () => {
      if (settled) { opening.transaction.abort(); return; }
      if (!opening.result.objectStoreNames.contains(policy.storeName)) opening.result.createObjectStore(policy.storeName, { keyPath: 'key' });
      if (!opening.result.objectStoreNames.contains(policy.updatesStoreName)) {
        opening.result.createObjectStore(policy.updatesStoreName, { keyPath: 'key' }).createIndex('attempt', 'attemptKey');
      }
    };
    opening.onblocked = () => fail(new Error('Pack job journal upgrade blocked'));
    opening.onerror = () => fail(opening.error);
    opening.onsuccess = () => {
      if (settled) { opening.result.close(); return; }
      settled = true; clearTimeout(timer); resolve(opening.result);
    };
  });
  let closed = false;
  db.onversionchange = () => { closed = true; db.close(); };
  const transact = async action => {
    assert(!closed, 'closed');
    const tx = db.transaction([policy.storeName, policy.updatesStoreName], 'readwrite', { durability: policy.durability });
    const timer = setTimeout(() => { try { tx.abort(); } catch { /* Already settled. */ } }, policy.storageTimeoutMs);
    const finished = new Promise((resolve, reject) => {
      tx.oncomplete = () => { clearTimeout(timer); resolve(); };
      tx.onabort = () => { clearTimeout(timer); reject(tx.error || new Error('Pack job journal transaction aborted')); };
      tx.onerror = () => {};
    });
    finished.catch(() => {});
    try {
      const store = tx.objectStore(policy.storeName);
      const updates = tx.objectStore(policy.updatesStoreName);
      const updateEntry = (key, index, message) => ({ key: [key, index], attemptKey: key, message });
      const storageRecord = async record => {
        if (record._stream !== undefined) {
          const stream = record._stream;
          assert(record.updates.length === 0 && stream?.schema === policy.updatesLayoutSchema
            && Number.isSafeInteger(stream.count) && stream.count >= 0
            && Number.isSafeInteger(stream.bytes) && stream.bytes >= 0
            && (stream.count === 0 ? stream.lastHash === null && stream.lastStatus === null
              : digest(stream.lastHash) && Object.hasOwn(policy.outcomeStates, stream.lastStatus)), 'corrupt update metadata');
          return record;
        }
        // One atomic migration of a legacy cumulative record. Signed messages
        // retain their bytes and order; normal appends never read this history.
        let bytes = 0;
        for (const [index, message] of record.updates.entries()) {
          const entry = updateEntry(record.key, index, message);
          bytes += size(entry); await request(updates.add(entry));
        }
        return { ...record, updates: [], _stream: { schema: policy.updatesLayoutSchema,
          count: record.updates.length, bytes, lastHash: record.updates.at(-1)?.messageHash ?? null,
          lastStatus: record.updates.at(-1)?.body?.status ?? null } };
      };
      const storedSize = record => size(record) + record._stream.bytes;
      const snapshot = async record => {
        const entries = await request(updates.index('attempt').getAll(record.key));
        assert(entries.length === record._stream.count
          && entries.reduce((sum, entry) => sum + size(entry), 0) === record._stream.bytes
          && entries.every((entry, index) => entry.key[0] === record.key && entry.key[1] === index)
          && (entries.at(-1)?.message.messageHash ?? null) === record._stream.lastHash
          && (entries.at(-1)?.message.body.status ?? null) === record._stream.lastStatus, 'corrupt stored update stream');
        const { _stream, ...value } = record;
        return { ...value, updates: entries.map(entry => entry.message) };
      };
      const records = await request(store.getAll(null, policy.recordCeiling + 1));
      assert(records.length <= policy.recordCeiling, 'record count exceeds protocol ceiling');
      const live = [];
      for (let record of records) {
        assert(record.key === keyFor(record) && digest(record.requesterId) && digest(record.jobHash)
          && Number.isSafeInteger(record.expiresAt) && Array.isArray(record.updates), 'corrupt persisted attempt; explicit recovery required');
        if (record.schema === policy.legacyRecordSchema) {
          assert(Object.hasOwn(policy.legacyStates, record.status), 'unknown legacy attempt state');
          record = { ...record, schema: policy.recordSchema, status: policy.legacyStates[record.status],
            outcome: record.updates.at(-1)?.body?.status ?? 'legacy-interrupted', binding: null,
            retainUntil: record.expiresAt + policy.retentionMs };
          await request(store.put(record));
        }
        assert(record.schema === policy.recordSchema && policy.states.includes(record.status)
          && Number.isSafeInteger(record.retainUntil) && record.retainUntil >= record.expiresAt, 'corrupt persisted state');
        if (record.retainUntil <= Date.now()) {
          const keys = await request(updates.index('attempt').getAllKeys(record.key));
          for (const key of keys) await request(updates.delete(key));
          await request(store.delete(record.key)); continue;
        }
        const migration = record._stream === undefined;
        record = await storageRecord(record);
        if (migration) await request(store.put(record));
        if (record.expiresAt <= Date.now() && record.status !== 'expired') {
          record = { ...record, status: 'expired' }; await request(store.put(record));
        }
        live.push(record);
      }
      assert(live.length <= maxAttempts && live.reduce((sum, record) => sum + storedSize(record), 0) <= maxBytes, 'persisted budget exceeded');
      const save = async (input, observe = true) => {
        const record = await storageRecord(input);
        const others = live.filter(row => row.key !== record.key);
        assert(others.length < maxAttempts && others.reduce((sum, row) => sum + storedSize(row), storedSize(record)) <= maxBytes, 'durable attempt budget exhausted');
        await request(store.put(record));
        return observe ? snapshot(record) : undefined;
      };
      const result = await action(live, save, {
        snapshot, storedSize,
        async append(prior, message) {
          const entry = updateEntry(prior.key, prior._stream.count, message);
          await request(updates.add(entry));
          return { ...prior._stream, count: prior._stream.count + 1,
            bytes: prior._stream.bytes + size(entry), lastHash: message.messageHash, lastStatus: message.body.status };
        },
      });
      await finished;
      assert(!closed, 'closed');
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* Already settled. */ }
      await finished.catch(() => {});
      throw error;
    }
  };
  const find = (records, value, owner) => {
    const prior = records.find(record => record.key === keyFor(value));
    assert(prior && prior.jobHash === value.jobHash && prior.owner === owner, 'attempt writer was superseded');
    assert(bindingIdentity(prior.binding) === bindingIdentity(value.binding), 'immutable attempt binding changed');
    return prior;
  };
  return {
    async claim(input, owner) {
      const value = descriptor(input);
      assert(value.binding !== null && typeof owner === 'string' && owner.length > 0, 'attempt binding and writer required');
      return transact(async (records, save) => {
        const key = keyFor(value);
        let prior = records.find(record => record.key === key);
        if (prior) {
          assert(prior.jobHash === value.jobHash, 'attempt was already observed with a different signed envelope');
          assert(prior.status !== 'expired', 'attempt expired');
          assert(prior.binding === null || bindingIdentity(prior.binding) === bindingIdentity(value.binding), 'immutable attempt binding changed');
          // A cancellation that came before the job left no envelope; the job now keeps it for a later restart.
          prior = { ...prior, binding: value.binding, expiresAt: value.expiresAt, ...(value.job && !prior.job ? { job: value.job } : {}) };
          if (['accepted', 'running'].includes(prior.status) && prior.owner !== owner) {
            prior = { ...prior, owner, status: 'interrupted', outcome: 'provider-replaced' };
          }
          if (['interrupted', 'cancelled'].includes(prior.status)) prior.owner = owner;
          return { created: false, record: await save(prior) };
        }
        return { created: true, record: await save({ schema: policy.recordSchema, key, ...value, owner,
          status: 'accepted', outcome: null, retainUntil: value.expiresAt + policy.retentionMs, updates: [] }) };
      });
    },
    async markRunning(input, owner) {
      const value = descriptor(input);
      return transact(async (records, save) => {
        const prior = find(records, value, owner);
        assert(prior.status === 'accepted' && prior._stream.count === 0, 'only accepted attempt can start');
        return save({ ...prior, status: 'running' });
      });
    },
    async append(input, owner, message, { snapshot = true } = {}) {
      const value = descriptor(input), copy = structuredClone(message);
      return transact(async (records, save, stream) => {
        const prior = find(records, value, owner), body = copy.body;
        assert(body.jobHash === prior.jobHash && body.requestHash === prior.binding.requestHash
          && body.updateIndex === prior._stream.count
          && body.previousUpdateHash === prior._stream.lastHash, 'response does not extend durable stream');
        assert(prior.status !== 'expired' && !['completed', 'failed', 'busy', 'cancelled'].includes(prior._stream.lastStatus), 'response after terminal record');
        assert(prior.status === 'running' || ['failed', 'busy', 'cancelled'].includes(body.status), 'unstarted or interrupted attempt cannot publish completion');
        assert(Object.hasOwn(policy.outcomeStates, body.status), 'invalid response status');
        const next = await stream.append(prior, copy);
        return save({ ...prior, status: policy.outcomeStates[body.status], outcome: body.status, _stream: next }, snapshot);
      });
    },
    async cancel(input, owner) {
      const value = descriptor(input);
      return transact(async (records, save, stream) => {
        const key = keyFor(value), prior = records.find(record => record.key === key);
        assert(!prior || prior.jobHash === value.jobHash, 'cancellation differs from retained attempt');
        assert(prior || records.filter(record => record.binding === null).length < Math.floor(maxAttempts / UNSEEN_JOB_SHARE),
          'too many cancellations for jobs not seen here');
        if (prior?.status === 'expired' || ['completed', 'failed', 'busy', 'cancelled'].includes(prior?._stream.lastStatus)) return stream.snapshot(prior);
        return save({ schema: policy.recordSchema, key, ...value, updates: [], ...prior, owner, status: 'cancelled',
          outcome: 'requester-cancelled', retainUntil: Math.max(prior?.retainUntil ?? 0, value.expiresAt + policy.retentionMs) });
      });
    },
    async getStats() {
      return transact((records, _save, stream) => ({ attempts: records.length, storedBytes: records.reduce((sum, record) => sum + stream.storedSize(record), 0),
        states: Object.fromEntries(policy.states.map(state => [state, records.filter(record => record.status === state).length])),
        maxAttempts, maxBytes, retentionMs: policy.retentionMs, ...label }));
    },
    close() { closed = true; db.close(); }
  };
}
