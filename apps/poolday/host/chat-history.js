/** Bounded requester-owned history over the existing browser storage owner. */
import { openCanonicalWorkspaceHistory } from '../../../shared/vendor/reploid/chat/index.js';
import { verifyPartitionStageCommit } from '../../../shared/vendor/reploid/mesh/index.js';
import { createIndexedDbStore } from '../../../shared/vendor/reploid/adapters/browser.js';

const CANONICAL_VALIDATORS = ['validateResidentAttemptIdentity', 'canonicalGenerationIdentity',
  'validateExecutionPublication', 'validateAdmissionPublication'];
const newWriterEpoch = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

export async function openChatHistory({ name, maxConversations, maxConversationBytes, openTimeoutMs,
  indexedDB = globalThis.indexedDB }) {
  if (typeof name !== 'string' || !name || name.length > 256
    || !Number.isSafeInteger(maxConversations) || maxConversations < 1
    || !Number.isSafeInteger(maxConversationBytes) || maxConversationBytes < 1
    || !Number.isSafeInteger(maxConversations * maxConversationBytes)) {
    throw new Error('Transactional chat history requires an explicit bounded database.');
  }
  const store = createIndexedDbStore({ databaseName: name, storeName: 'conversations', version: 1,
    openTimeoutMs, indexedDB });
  try { await store.init(); } catch (error) {
    try { await store.close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Chat history opening and cleanup failed', { cause: error }); }
    throw error;
  }
  let closed = false;
  const pending = new Set();
  const run = (key, operation) => {
    if (typeof key !== 'string' || !key || key.length > 256) throw new Error('Invalid conversation storage key.');
    if (closed) throw new Error('Chat history is closed.');
    const result = operation();
    pending.add(result);
    result.then(() => pending.delete(result), () => pending.delete(result));
    return result;
  };
  return Object.freeze({
    schema: 'reploid.transactional-chat-store/v1',
    read: key => run(key, () => store.get(key)),
    transact: (key, reducer) => run(key, () => store.transactEntry(key, reducer,
      { maxEntries: maxConversations, maxBytes: maxConversationBytes })),
    async close() {
      closed = true;
      await Promise.allSettled([...pending]);
      await store.close();
    },
  });
}

/** Local saved-history verification never renews remote compute/disclosure.
 * The session supplies the separate live-attempt publication authorization.
 * `publication: 'ordered'` admits only ordinary ordered records, which need
 * Doppler's metadataDigest alone; canonical attempts also need its four
 * canonical validators. `expectedWriterEpoch: 'stored'` takes over the epoch
 * saved in this store; the caller must hold the profile's history owner lock.
 * `release` is called once the store has closed or opening failed. */
export async function openCanonicalChatHistory({ name, maxWorkspaceBytes, maxThreads, openTimeoutMs, runtime,
  meshId, participantId, writerEpoch = newWriterEpoch(), expectedWriterEpoch, legacy, authorizeExecution,
  publication = 'canonical', release = () => {}, openStore = openChatHistory, indexedDB = globalThis.indexedDB }) {
  const ordered = publication === 'ordered';
  let store, history;
  const settledCloseOwners = new Set();
  const cleanup = async () => {
    const failures = [];
    for (const [key, close] of [['history', () => history?.close()], ['store', () => store?.close()], ['release', release]]) {
      if (typeof close !== 'function' || settledCloseOwners.has(key)) continue;
      try {
        await close();
        settledCloseOwners.add(key);
      } catch (error) { failures.push(error); }
    }
    return failures;
  };
  try {
    if (!['canonical', 'ordered'].includes(publication) || typeof authorizeExecution !== 'function' || typeof release !== 'function'
      || typeof runtime?.metadataDigest !== 'function'
      || !ordered && !CANONICAL_VALIDATORS.every(name => typeof runtime[name] === 'function')) {
      throw Error('Explicit canonical runtime and live publication authorization required.');
    }
    // Ordered history receives only the digest port, so the writer refuses any canonical attempt.
    const doppler = ordered ? Object.freeze({ metadataDigest: runtime.metadataDigest }) : runtime;
    store = await openStore({ name, maxConversations: 1, maxConversationBytes: maxWorkspaceBytes, openTimeoutMs, indexedDB });
    const expected = expectedWriterEpoch === 'stored' ? (await store.read('workspace'))?.writerEpoch ?? null : expectedWriterEpoch;
    history = await openCanonicalWorkspaceHistory({ allowWholeModel: ordered, store, key: 'workspace', meshId, participantId, writerEpoch,
      expectedWriterEpoch: expected, legacy, maxWorkspaceBytes, maxThreads,
      publicationOptions: () => ({ doppler,
        authorize: scope => ['writer', 'read', 'replay'].includes(scope.action) || authorizeExecution(scope) === true,
        // Ordinary ordered records carry no stage commitments to authenticate.
        authenticateCommit: ordered ? async () => false : (acknowledgment, stage, attempt, evidence) =>
          verifyPartitionStageCommit({ runtime, acknowledgment, stage, attempt, evidence }) }) });
    let closing = null;
    return Object.freeze({ ...history, close() {
      return closing ??= Promise.resolve().then(cleanup).then(failures => {
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) throw new AggregateError(failures, 'Canonical history cleanup failed');
      }).catch(error => {
        closing = null;
        throw error;
      });
    } });
  } catch (error) {
    const failures = await cleanup();
    if (failures.length) throw new AggregateError([error, ...failures], 'Canonical history opening and cleanup failed', { cause: error });
    throw error;
  }
}

/** One history writer per browser profile, matching the one-connected-tab
 * contract: a second tab is refused instead of fencing the owner's writer.
 * A tab that is closing or reloading can still hold the lock for a moment, so a
 * busy lock is awaited for up to `waitMs` before this tab is refused.
 * Resolves to a release function, or null when another tab holds it. */
export async function acquireChatHistoryOwner({ name, locks, waitMs = 2000 }) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const request = options => new Promise((resolve, reject) => {
    locks.request(`reploid:chat-history:${name}`, options, lock => {
      resolve(!!lock);
      return lock ? held : undefined;
    }).catch(reject);
  });
  let acquired = await request({ ifAvailable: true });
  if (!acquired && waitMs > 0) {
    acquired = await request({ signal: AbortSignal.timeout(waitMs) }).catch(error => {
      if (['AbortError', 'TimeoutError'].includes(error?.name)) return false;
      throw error;
    });
  }
  return acquired ? () => release() : null;
}

/** The owner's hold on the profile's history, which an idle background tab lets go of and takes back. `release` ends it. */
export function createHistoryHold({ name, locks, release }) {
  let drop = release, ended = false;
  const letGo = () => { const held = drop; drop = null; held?.(); };
  return Object.freeze({
    release() { ended = true; letGo(); },
    letGo,
    async takeBack() {
      if (ended || drop) return !ended;
      const next = await acquireChatHistoryOwner({ name, locks, waitMs: 0 });
      if (!next) return false;
      if (ended) { next(); return false; }
      drop = next;
      return true;
    }
  });
}

/** History of a tab that does not own the profile: it reports the refusal as
 * its storage error and never reads or writes the owner's records. */
export function refusedChatHistory({ meshId, participantId, reason }) {
  const refuse = async () => { throw new Error(reason); };
  return Object.freeze({ mode: 'transactional', writerEpoch: null, legacyDrafts: null, drafts: null,
    load: () => ({ schema: 'reploid.chat-workspace/v1', meshId, participantId, threads: [] }),
    save: refuse, saveDrafts: refuse, assertCurrentWriter: refuse, publication: refuse, project: refuse, async close() {} });
}
