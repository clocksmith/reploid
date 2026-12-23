import { untilAborted } from '../../packages/reploid/src/cancellation.js';
import { WEB_ACCESS_POLICY } from '../../packages/reploid/src/mesh/index.js';

// One exact lookup per background tick. No prompt, adapter selection, or disclosure grant enters the directory.
const scanIntervalMs = 5000;
const requestDeadlineMs = 15000;
const maxPagesPerLookup = 2;
const maxRememberedRequests = 4;
const anyone = Object.freeze({ recipientIds: null, adapterIdentities: [] });

export function localCapabilitySelectors(catalog, { supplierModel, ready, stage, files, searchService }) {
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
  if (Object.hasOwn(WEB_ACCESS_POLICY.directoryIdentities, searchService ?? '')) {
    rows.push({ kind: 'web-search', modelIdentity: WEB_ACCESS_POLICY.directoryIdentities[searchService] });
  }
  return rows;
}

/**
 * The host owns catalog admission, background work, and the lifetime of channel-bound discovery.
 *
 * Background lookups skip what is already reachable. Every other one goes to what people want: a search
 * contributor when none is connected, then models requested on this page and the featured families. The rest
 * walk the whole catalog, so no model waits behind the wanted ones for ever.
 */
export function createWorkCapabilityDiscovery({ catalog, directory, hasPeers, available, blocked, featured = [], needsSearch = () => false }) {
  const lifetime = new AbortController(), pending = new Map(), cursors = new Map(), requested = [];
  const favored = featured.flatMap(family => catalog.filter(row => row.id === family || row.id.startsWith(family + '-')));
  let next = 0, turn = 0, timer;
  async function find(selector, permitted, reached, signal) {
    const key = selector.modelIdentity;
    let cursor = cursors.get(key) ?? null;
    for (let page = 0; page < maxPagesPerLookup; page++) {
      const shortlist = await directory.lookupCapabilities(selector, { signal, cursor });
      signal.throwIfAborted();
      cursor = shortlist.nextCursor;
      if (cursor) cursors.set(key, cursor);
      else cursors.delete(key);
      for (const candidate of shortlist.candidates) {
        signal.throwIfAborted();
        if (candidate.modelIdentity !== key || blocked(candidate.peerId) || blocked(candidate.participantId) || !permitted(candidate)) continue;
        if (await directory.connectCapability(candidate, { signal }) && reached(candidate)) {
          cursors.delete(key);
          return true;
        }
      }
      if (!cursor) break;
    }
    return false;
  }
  const search = async (model, selection, signal) => await find({ kind: 'whole-model', modelIdentity: model.identity },
    candidate => !selection.recipientIds || selection.recipientIds.includes(candidate.participantId),
    candidate => available(model, candidate.peerId, selection), signal) || available(model, null, selection);
  async function discover(modelIdentity, { signal, recipientIds = null, adapterIdentities = [], background = false } = {}) {
    signal?.throwIfAborted();
    const model = catalog.find(row => row.identity === modelIdentity);
    if (!model || lifetime.signal.aborted) return false;
    if (!background) {
      if (requested.includes(model)) requested.splice(requested.indexOf(model), 1);
      requested.unshift(model); requested.length = Math.min(requested.length, maxRememberedRequests);
    }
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
  // A connected search contributor announces its own offer; this only opens the connection.
  async function discoverSearch() {
    const scope = AbortSignal.any([lifetime.signal, AbortSignal.timeout(requestDeadlineMs)]);
    for (const modelIdentity of Object.values(WEB_ACCESS_POLICY.directoryIdentities)) {
      if (await find({ kind: 'web-search', modelIdentity }, () => true, () => true, scope)) return;
    }
  }
  async function lookNext() {
    const missing = model => !available(model, null, anyone);
    if (turn++ % 2 === 0) {
      const wanted = [...new Set([...requested, ...favored])].filter(missing), choices = [...(needsSearch() ? [null] : []), ...wanted];
      if (choices.length) {
        const choice = choices[(turn >> 1) % choices.length];
        return choice ? discover(choice.identity, { background: true }) : discoverSearch();
      }
    }
    for (let step = 0; step < catalog.length; step++) {
      const model = catalog[next++ % catalog.length];
      if (missing(model)) return discover(model.identity, { background: true });
    }
    return false;
  }
  async function tick() {
    try {
      if (catalog.length && !pending.size && hasPeers()) await lookNext();
    } catch { /* A failed lookup confers no capacity. The next tick can use fresh routes. */ }
    finally { if (!lifetime.signal.aborted) schedule(scanIntervalMs + Math.floor(Math.random() * 1000)); }
  }
  function schedule(delay) { timer = setTimeout(tick, delay); timer.unref?.(); }
  schedule(1000 + Math.floor(Math.random() * 1000));
  return { discover, close() { clearTimeout(timer); lifetime.abort(); } };
}
