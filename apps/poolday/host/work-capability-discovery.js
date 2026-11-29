import { untilAborted } from '../../../shared/vendor/reploid/cancellation.js';

// One exact catalog lookup per background tick. No prompt, adapter selection, or disclosure grant enters the directory.
const scanIntervalMs = 5000;
const requestDeadlineMs = 15000;
const maxPagesPerLookup = 2;

export function localCapabilitySelectors(catalog, { supplierModel, ready, stage, files }) {
  const rows = [];
  if (supplierModel) {
    if (ready && catalog.some(row => row.id === supplierModel.id && row.identity === supplierModel.identity)) {
      rows.push({ kind: 'whole-model', modelIdentity: supplierModel.identity });
    }
    return rows;
  }
  if (stage?.offering && stage.phase === 'ready' && stage.descriptor?.planId
    && catalog.some(row => row.id === stage.modelId && row.identity === stage.descriptor.modelIdentity)) {
    rows.push({ kind: 'model-stage', modelIdentity: stage.descriptor.modelIdentity, planId: stage.descriptor.planId });
  }
  const shared = files?.sharing && !files.stopping && catalog.find(row => row.id === files.model?.id);
  if (shared) rows.push({ kind: 'model-files', modelIdentity: shared.identity });
  return rows;
}

/** The host owns catalog admission, background work, and the lifetime of channel-bound discovery. */
export function createWorkCapabilityDiscovery({ catalog, directory, hasPeers, available, blocked }) {
  const lifetime = new AbortController(), pending = new Map(), cursors = new Map();
  let next = 0, timer;
  async function search(model, selection, signal) {
    let cursor = cursors.get(model.identity) ?? null;
    for (let page = 0; page < maxPagesPerLookup; page++) {
      const shortlist = await directory.lookupCapabilities({ kind: 'whole-model', modelIdentity: model.identity }, { signal, cursor });
      signal.throwIfAborted();
      cursor = shortlist.nextCursor;
      if (cursor) cursors.set(model.identity, cursor);
      else cursors.delete(model.identity);
      for (const candidate of shortlist.candidates) {
        signal.throwIfAborted();
        if (candidate.modelIdentity !== model.identity || blocked(candidate.peerId) || blocked(candidate.participantId)
          || selection.recipientIds && !selection.recipientIds.includes(candidate.participantId)) continue;
        if (await directory.connectCapability(candidate, { signal }) && available(model, candidate.peerId, selection)) {
          cursors.delete(model.identity);
          return true;
        }
      }
      if (!cursor) break;
    }
    return available(model, null, selection);
  }
  async function discover(modelIdentity, { signal, recipientIds = null, adapterIdentities = [] } = {}) {
    signal?.throwIfAborted();
    const model = catalog.find(row => row.identity === modelIdentity);
    if (!model || lifetime.signal.aborted) return false;
    const selection = { recipientIds, adapterIdentities };
    if (available(model, null, selection)) return true;
    if (!hasPeers()) return false;
    const key = JSON.stringify([modelIdentity, recipientIds, adapterIdentities]);
    let work = pending.get(key);
    if (!work) {
      // A background lookup cannot occupy both slots needed for on-demand discovery.
      if (pending.size >= 2) return false;
      const controller = new AbortController();
      const scope = AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(requestDeadlineMs)]);
      work = { controller, waiters: 0, result: search(model, selection, scope).catch(error => {
        if (!scope.aborted) throw error;
        return false;
      }) };
      pending.set(key, work);
    }
    work.waiters++;
    try { return signal ? await untilAborted(work.result, signal) : await work.result; }
    finally {
      if (--work.waiters === 0) {
        pending.delete(key);
        work.controller.abort();
      }
    }
  }
  async function tick() {
    try {
      if (catalog.length && !pending.size && hasPeers()) await discover(catalog[next++ % catalog.length].identity);
    } catch { /* A failed lookup confers no capacity. The next catalog tick can use fresh routes. */ }
    finally { if (!lifetime.signal.aborted) schedule(scanIntervalMs + Math.floor(Math.random() * 1000)); }
  }
  function schedule(delay) { timer = setTimeout(tick, delay); timer.unref?.(); }
  schedule(1000 + Math.floor(Math.random() * 1000));
  return { discover, close() { clearTimeout(timer); lifetime.abort(); } };
}
