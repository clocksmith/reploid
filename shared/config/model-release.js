// The network routes by catalog ID and manifest digest. A different engine build can still serve the same pin.
import { isDigest } from '../../packages/reploid/src/contracts/computer-records.js';

const validPin = row => typeof row?.id === 'string' && row.id.length > 0 && isDigest(row.identity);

export function modelReleaseMismatch(catalog, id, identity, { installed = false } = {}) {
  if (!Array.isArray(catalog) || !id || !isDigest(identity)) return null;
  if (catalog.some(row => row.id === id && row.identity === identity)) return null;
  if (catalog.some(row => row.supersedes?.some(old => old.id === id && old.identity === identity))) return 'replaced';
  if (catalog.some(row => row.id === id && isDigest(row.identity))) return 'different';
  return installed ? 'removed' : null;
}

// Poll only while sync receives an explicitly enabled contributor's installed pin. Model IDs and
// hashes stay on the device. Failed revalidation clears any previous verdict and the next poll retries.
export function createContributorReleaseCheck({ url, onChange, load = (...args) => fetch(...args), intervalMs = 300_000 }) {
  let controller = null, timer, modelId, modelIdentity, status = null;
  function report(value) {
    if (status === value) return;
    status = value;
    onChange(value);
  }
  async function read(active) {
    let result = 'unknown';
    try {
      const response = await load(url, { cache: 'no-cache', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        signal: AbortSignal.any([active.signal, AbortSignal.timeout(10_000)]) });
      const rows = response.ok && await response.json();
      if (Array.isArray(rows) && rows.length && rows.every(row => validPin(row)
        && (row.supersedes === undefined || Array.isArray(row.supersedes) && row.supersedes.every(validPin)))
        && new Set(rows.map(row => row.id)).size === rows.length) {
        result = modelReleaseMismatch(rows, modelId, modelIdentity, { installed: true }) || 'current';
      }
    } catch { /* The published catalog could not be checked. */ }
    if (active.signal.aborted) return;
    report(result);
    if (!active.signal.aborted) timer = setTimeout(() => read(active), intervalMs);
  }
  function stop() {
    if (!controller) return;
    controller.abort();
    controller = null;
    clearTimeout(timer);
    modelId = modelIdentity = null;
    status = null;
  }
  return {
    get status() { return status; },
    sync(id, identity) {
      if (id === modelId && identity === modelIdentity) return;
      stop();
      if (!id || !isDigest(identity)) return;
      modelId = id;
      modelIdentity = identity;
      controller = new AbortController();
      void read(controller);
    },
    stop
  };
}
