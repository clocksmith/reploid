import { identifyComputer } from '../../../shared/vendor/reploid/mesh/computer-identity.js';
import { captureGpuSignature, compareGpuSignatures } from '../../../shared/vendor/reploid/mesh/gpu-signature.js';
import policy from '../config/computer-preferences.json' with { type: 'json' };
import { WEB_SETTINGS } from '../config/web-settings.js';
import { storageEventAffectsKey } from '../../../shared/instance.js';
import { isParticipantId } from '../../../shared/vendor/reploid/contracts/computer-records.js';

const clone = value => structuredClone(value);
const participant = value => isParticipantId(value);

/** Local display preferences and an explicitly requested diagnostic, never peer authentication. */
export function createComputerPreferences({ storage = globalThis.localStorage, storageEvents = globalThis.window, verifyPeer, capture = captureGpuSignature } = {}) {
  const key = WEB_SETTINGS.computerName.storageKey;
  const empty = () => ({ schema: policy.schema, names: {}, baseline: null, blocked: [] });
  let saved = empty(), lastRead;
  // A blocked entry is a verified signing identity, or a connection id when no identity was proven.
  const computerId = value => typeof value === 'string' && value.length > 0 && value.length <= policy.maxComputerIdLength
    && !/[\u0000-\u001f\u007f]/.test(value);
  let latest = null, error = '', operation = null, closed = false, baselineStored = false, baselineFromCurrent = false;
  const listeners = new Set();
  const validName = ([id, name]) => participant(id) && typeof name === 'string'
    && !!name.trim() && name.length <= WEB_SETTINGS.computerName.maximumLength && !/[\u0000-\u001f\u007f]/.test(name);
  const validateBaseline = value => {
    if (value === null || value === undefined) return;
    if (!value || typeof value !== 'object' || compareGpuSignatures(value, value).distance === null) {
      throw new Error('Saved GPU baseline is invalid');
    }
  };
  function reload() {
    const raw = storage?.getItem(key) ?? null;
    if (raw === lastRead) return;
    lastRead = raw;
    if (raw === null) saved = empty();
    else {
      if (new TextEncoder().encode(raw).byteLength > policy.maxStoreBytes) throw new Error('Saved computer preferences exceed the size limit');
      const value = JSON.parse(raw);
      if (value.schema !== policy.schema || !value.names || typeof value.names !== 'object' || Array.isArray(value.names)
        || Object.keys(value.names).length > policy.maxNames
        || !Object.entries(value.names).every(validName)) {
        throw new Error('Saved computer names are invalid');
      }
      const blocked = value.blocked ?? [];
      if (!Array.isArray(blocked) || blocked.length > policy.maxBlocked || !blocked.every(computerId)
        || new Set(blocked).size !== blocked.length) throw new Error('Saved blocked computers are invalid');
      saved = { schema: policy.schema, names: value.names, baseline: null, blocked: [...blocked] };
      baselineStored = value.baseline != null;
      baselineFromCurrent = false;
      validateBaseline(value.baseline);
      saved.baseline = value.baseline ?? null;
    }
    baselineStored = saved.baseline !== null;
    baselineFromCurrent = false;
  }
  try { reload(); } catch (cause) { error = cause.message; }
  const state = () => ({ names: clone(saved.names), blocked: [...saved.blocked], baselineAt: saved.baseline?.collectedAt ?? null, baselineStored, baselineFromCurrent,
    latest: latest ? { status: latest.status, reason: latest.reason ?? null, collectedAt: latest.collectedAt ?? null,
      elapsedMs: latest.elapsedMs ?? null, hardware: clone(latest.hardware ?? null) } : null,
    comparison: compareGpuSignatures(saved.baseline, latest), busy: !!operation, operation: operation?.kind ?? null,
    canSave: latest?.status === 'measured', error });
  const notify = () => { for (const listener of listeners) listener(state()); };
  const onStorage = event => {
    if (!storageEventAffectsKey(storage, event, key)) return;
    try { reload(); error = ''; } catch (cause) { error = cause.message; }
    notify();
  };
  storageEvents?.addEventListener('storage', onStorage);
  const persist = next => {
    const raw = JSON.stringify(next);
    if (new TextEncoder().encode(raw).byteLength > policy.maxStoreBytes) throw new Error('Computer preferences exceed the size limit');
    if (!storage?.setItem) throw new Error('Local storage is unavailable; computer preferences were not saved');
    storage.setItem(key, raw);
    lastRead = raw;
    saved = next;
    baselineStored = next.baseline !== null;
  };
  const run = (kind, work) => {
    if (closed) return Promise.reject(new Error('Computer preferences are closed'));
    if (operation) return Promise.reject(new Error('Another computer check or rename is still running'));
    const controller = new AbortController(), current = { kind, controller, settled: null };
    operation = current; error = '';
    current.settled = Promise.resolve().then(() => work(controller.signal)).catch(cause => {
      error = controller.signal.aborted ? 'Computer check stopped.' : cause.message;
      throw cause;
    }).finally(() => { operation = null; if (!closed) notify(); });
    notify();
    return current.settled;
  };
  const save = work => {
    if (closed || operation) throw new Error('Computer preferences cannot be changed now');
    try { reload(); work(); error = ''; } catch (cause) { error = cause.message; throw cause; }
    finally { notify(); }
  };
  return Object.freeze({
    getState: state,
    subscribe(listener) { listeners.add(listener); listener(state()); return () => listeners.delete(listener); },
    rename(connectionId, name, { participantId = null } = {}) {
      return run('rename', async signal => {
        const identity = await identifyComputer(connectionId, { verifyPeer, ownerLabel: name, signal });
        signal.throwIfAborted();
        if (participantId !== null && identity.participantId !== participantId) {
          throw new Error('This connection now belongs to another computer. Check its identity before renaming.');
        }
        reload();
        const names = { ...saved.names };
        if (name.trim()) names[identity.participantId] = identity.label;
        else delete names[identity.participantId];
        if (Object.keys(names).length > policy.maxNames) throw new Error('Saved computer name limit reached');
        persist({ ...saved, names });
      });
    },
    measure({ consent = false } = {}) {
      if (consent !== true) return Promise.reject(new Error('Approve the local GPU check before running it'));
      return run('gpu', async signal => {
        latest = null;
        baselineFromCurrent = false;
        const measured = await capture(null, { consent: true, signal });
        signal.throwIfAborted();
        if (measured.status === 'measured') validateBaseline(measured);
        latest = measured;
      });
    },
    /** Synchronous read for the requester's provider choice. */
    getBlocked() {
      try { reload(); } catch (cause) { error = cause.message; }
      return [...saved.blocked];
    },
    /** A local preference. It changes only which computers this computer sends its own requests to. */
    block(connectionId, { participantId = null } = {}) {
      return run('block', async signal => {
        if (!computerId(connectionId)) throw new Error('This computer cannot be blocked');
        // Prefer the signing identity, which survives a reconnect. Without a proof the block covers this connection only.
        let identity = participant(participantId) ? participantId : null;
        if (!identity && typeof verifyPeer === 'function') {
          try { const proven = await verifyPeer(connectionId, signal); if (participant(proven)) identity = proven; }
          catch (cause) { if (signal.aborted) throw cause; }
        }
        signal.throwIfAborted();
        reload();
        const id = identity || connectionId;
        if (saved.blocked.includes(id)) return;
        if (saved.blocked.length >= policy.maxBlocked) throw new Error('Blocked computer limit reached');
        persist({ ...saved, blocked: [...saved.blocked, id] });
      });
    },
    unblock(connectionId, { participantId = null } = {}) { save(() => {
      const remove = new Set([connectionId, participantId].filter(Boolean));
      const blocked = saved.blocked.filter(id => !remove.has(id));
      if (blocked.length !== saved.blocked.length) persist({ ...saved, blocked });
    }); },
    /** Adds names and blocks read from an export file. A name already saved here is kept, and nothing is
     * removed. `dryRun` validates and counts without saving. Returns how many of each would be, or were, added. */
    importPreferences({ names = {}, blocked = [] } = {}, { dryRun = false } = {}) {
      reload();
      if (!names || typeof names !== 'object' || Array.isArray(names) || !Object.entries(names).every(validName)) {
        throw new Error('The file holds invalid computer names');
      }
      if (!Array.isArray(blocked) || !blocked.every(computerId)) throw new Error('The file holds invalid blocked computers');
      const addNames = Object.entries(names).filter(([id]) => !Object.hasOwn(saved.names, id));
      const addBlocked = [...new Set(blocked)].filter(id => !saved.blocked.includes(id));
      const result = { names: addNames.length, namesSkipped: Object.keys(names).length - addNames.length,
        blocked: addBlocked.length, blockedSkipped: new Set(blocked).size - addBlocked.length };
      if (Object.keys(saved.names).length + addNames.length > policy.maxNames) throw new Error('Saved computer name limit reached');
      if (saved.blocked.length + addBlocked.length > policy.maxBlocked) throw new Error('Blocked computer limit reached');
      if (dryRun || !addNames.length && !addBlocked.length) return result;
      save(() => persist({ ...saved, names: { ...saved.names, ...Object.fromEntries(addNames) }, blocked: [...saved.blocked, ...addBlocked] }));
      return result;
    },
    saveBaseline() { save(() => {
      if (latest?.status !== 'measured') throw new Error('Run a GPU check before saving a baseline');
      persist({ ...saved, baseline: clone(latest) });
      baselineFromCurrent = true;
    }); },
    clearBaseline() { save(() => { persist({ ...saved, baseline: null }); baselineFromCurrent = false; }); },
    cancel() { operation?.controller.abort(new DOMException('Computer check stopped', 'AbortError')); },
    async close() {
      closed = true; listeners.clear();
      storageEvents?.removeEventListener('storage', onStorage);
      const pending = operation;
      pending?.controller.abort(new DOMException('Computer preferences closed', 'AbortError'));
      try { await pending?.settled; } catch (cause) { if (cause.name !== 'AbortError') throw cause; }
    }
  });
}
