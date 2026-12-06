/** The person's allowances, kept in the extension's own storage: `grants` maps an allowed origin to when it was
 * allowed, `requests` lists allowed-list origins that asked to connect and wait for a decision in the popup. */
export const HOST_ACCESS = Object.freeze({ origins: ['https://en.wikipedia.org/*'] });
export const ALLOW_INTENT_MS = 60_000;
const KEYS = ['grants', 'requests', 'allowing'];
const record = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const storageQueues = new WeakMap();

function serialize(storage, task) {
  const previous = storageQueues.get(storage) ?? Promise.resolve();
  const next = previous.then(task, task);
  storageQueues.set(storage, next.catch(() => { /* Keep queue healthy for later callers even when one storage write rejects. */ }));
  return next;
}

function validIntent(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.origin === 'string' && value.origin && Number.isFinite(value.at)
    ? value : null;
}

export async function readAllowances(storage = chrome.storage.local) {
  const stored = await storage.get(KEYS);
  return { grants: record(stored.grants), requests: record(stored.requests), allowing: validIntent(stored.allowing) };
}

export async function recordRequest(origin, storage = chrome.storage.local) {
  return serialize(storage, async () => {
    const { grants, requests } = await readAllowances(storage);
    if (grants[origin] || requests[origin]) return;
    await storage.set({ requests: { ...requests, [origin]: Date.now() } });
  });
}

export async function allowOrigin(origin, storage = chrome.storage.local) {
  return serialize(storage, async () => {
    const { grants, requests } = await readAllowances(storage);
    const { [origin]: _asked, ...waiting } = requests;
    await storage.set({ grants: { ...grants, [origin]: Date.now() }, requests: waiting });
    await storage.remove?.('allowing');
  });
}

export async function beginAllow(origin, storage = chrome.storage.local, now = Date.now) {
  return serialize(storage, async () => {
    await storage.set({ allowing: { origin, at: now() } });
  });
}

export async function clearAllow(storage = chrome.storage.local) {
  return serialize(storage, async () => {
    await storage.remove?.('allowing');
  });
}

export async function finishAllow(storage = chrome.storage.local, now = Date.now) {
  return serialize(storage, async () => {
    const { grants, requests, allowing } = await readAllowances(storage);
    await storage.remove?.('allowing');
    if (!allowing || now() - allowing.at > ALLOW_INTENT_MS) return null;
    const { [allowing.origin]: _asked, ...waiting } = requests;
    await storage.set({ grants: { ...grants, [allowing.origin]: now() }, requests: waiting });
    return allowing.origin;
  });
}

export async function demoteAllGrants(storage = chrome.storage.local, now = Date.now) {
  return serialize(storage, async () => {
    const { grants, requests } = await readAllowances(storage);
    const demoted = Object.keys(grants);
    await storage.remove?.('allowing');
    if (demoted.length === 0) return;
    const nextRequests = { ...requests };
    const at = now();
    for (const origin of demoted) nextRequests[origin] = nextRequests[origin] || at;
    await storage.set({ grants: {}, requests: nextRequests });
  });
}

/** Removing an allowance keeps the origin listed as waiting, so it can be allowed again without reloading Reploid. */
export async function removeOrigin(origin, storage = chrome.storage.local) {
  return serialize(storage, async () => {
    const { grants, requests } = await readAllowances(storage);
    const { [origin]: _granted, ...kept } = grants;
    await storage.set({ grants: kept, requests: { ...requests, [origin]: Date.now() } });
  });
}

export async function releaseUnusedAccess(storage = chrome.storage.local, permissions = chrome.permissions, now = Date.now) {
  return serialize(storage, async () => {
    const { grants, allowing } = await readAllowances(storage);
    if (Object.keys(grants).length > 0) return false;
    if (allowing && now() - allowing.at <= ALLOW_INTENT_MS) return false;
    if (typeof permissions?.remove !== 'function') return false;
    return Boolean(await permissions.remove(HOST_ACCESS));
  });
}
