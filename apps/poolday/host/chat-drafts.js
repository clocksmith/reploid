/** Bounded local draft persistence, separate from execution and disclosure. */
export function createChatDrafts({ storage, key, maxThreads, maxCharacters, maxFiles, maxFileBytes, maxInputBytes, persist = null, journal = null }) {
  if (persist !== null && typeof persist !== 'function') throw Error('Invalid draft persistence port.');
  let drafts = {}, tail = null, failure = null, closed = false;
  try { const value = JSON.parse(storage?.getItem?.(key) || '{}'); if (value && typeof value === 'object' && !Array.isArray(value)) drafts = value; } catch { /* Unreadable draft storage is never executed. */ }
  // An asynchronous store can lose the last edit when the page unloads first. The journal
  // keeps the latest requested drafts synchronously until the store confirms them, and a
  // journal left by an unloaded page is replayed into the store on the next open.
  const journalKey = `${key}:journal`, useJournal = !!(persist && journal);
  const readJournal = () => { try { return journal.getItem(journalKey); } catch { return null; } };
  const clearJournal = raw => { try { if (readJournal() === raw) journal.removeItem(journalKey); } catch { /* retried on the next save */ } };
  if (useJournal) {
    const raw = readJournal();
    try {
      const value = raw ? JSON.parse(raw) : null;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        drafts = value;
        tail = Promise.resolve(persist(raw)).then(() => clearJournal(raw), error => { failure = error; });
      }
    } catch { /* An unreadable journal is never executed. */ }
  }
  let intended = drafts, flushing = null, dirty = false;
  const runWrite = () => {
    dirty = false;
    const next = structuredClone(intended);
    const raw = JSON.stringify(next);
    return Promise.resolve(persist(raw)).then(() => {
      drafts = next;
      if (useJournal) clearJournal(raw);
    });
  };
  const drain = async () => {
    while (dirty) {
      if (failure) throw Error('Draft storage outcome is unknown; reopen history.');
      await runWrite();
    }
  };
  const flush = () => {
    if (flushing) return flushing;
    const started = tail === null ? runWrite().then(drain) : tail.then(drain);
    flushing = started.catch(error => {
      failure = error;
      throw error;
    }).finally(() => {
      flushing = null;
    });
    tail = flushing.catch(() => {});
    return flushing;
  };
  const validate = value => {
    if (!value || typeof value.text !== 'string' || value.text.length > maxCharacters || !Array.isArray(value.files) || value.files.length > maxFiles) throw Error('Draft exceeds its allowance.');
    let total = 0;
    for (const file of value.files) {
      if (!file || typeof file.name !== 'string' || typeof file.text !== 'string') throw Error('Invalid draft attachment.');
      const bytes = new TextEncoder().encode(file.text).byteLength; total += bytes;
      if (bytes > maxFileBytes) throw Error('Draft attachment exceeds its allowance.');
    }
    if (total > maxInputBytes) throw Error('Draft attachments exceed their allowance.');
    return structuredClone(value);
  };
  return Object.freeze({
    get(threadId) {
      // A read right after a save returns what was saved: while a journal is in use it
      // already holds the latest requested drafts before the store confirms them.
      try { return validate((useJournal ? intended : drafts)[threadId || 'new']); }
      catch { return { text: '', files: [] }; }
    },
    save(threadId, value) {
      if (closed) throw Error('Draft storage is closed.');
      if (failure) throw Error('Draft storage outcome is unknown; reopen history.');
      const id = threadId || 'new', captured = value === null ? null : validate(value);
      const next = { ...intended };
      if (captured === null) delete next[id]; else Object.defineProperty(next, id, { value: captured, enumerable: true, configurable: true, writable: true });
      if (Object.keys(next).length > maxThreads + 1) throw Error('Draft conversation allowance reached.');
      intended = next;
      const raw = JSON.stringify(next);
      if (useJournal) {
        try { journal.setItem(journalKey, raw); } catch { /* the store write still proceeds */ }
      }
      if (!persist) {
        storage?.setItem?.(key, raw);
        drafts = next;
        return;
      }
      dirty = true;
      return flush();
    },
    async close() {
      closed = true; await tail;
      if (failure) throw failure;
    }
  });
}
