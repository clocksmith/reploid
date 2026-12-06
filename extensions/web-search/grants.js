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

export async function clearAllow(originOrStorage = null, maybeStorage = null) {
  const origin = typeof originOrStorage === 'string' ? originOrStorage : null;
  const storage = (origin !== null || originOrStorage === null ? maybeStorage : originOrStorage) ?? globalThis.chrome?.storage?.local;
  return serialize(storage, async () => {
    if (origin) {
      const { allowing } = await readAllowances(storage);
      if (allowing && allowing.origin !== origin) return;
    }
    await storage.remove?.('allowing');
  });
}

export async function finishAllow(storage = chrome.storage.local, now = Date.now, isAllowedOrigin = () => true) {
  return serialize(storage, async () => {
    const { grants, requests, allowing } = await readAllowances(storage);
    await storage.remove?.('allowing');
    if (!allowing || now() - allowing.at > ALLOW_INTENT_MS || !isAllowedOrigin(allowing.origin)) return null;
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

/** Sole serialized owner for persisted allowance state and permission mutations inside the worker. */
export function createAllowanceAuthority({ storage = chrome.storage.local, permissions = chrome.permissions,
  isAllowedOrigin = () => true, onChange = () => {}, now = Date.now } = {}) {
  let grants = {}, hostAccess = false, grantsRevision = 0, hostAccessRevision = 0;
  let queue = Promise.resolve();
  const enqueue = task => {
    const next = queue.then(task, task);
    queue = next.catch(() => { /* Keep the worker mutation queue healthy when an earlier step rejects. */ });
    return next;
  };
  const loaded = Promise.all([readAllowances(storage), permissions?.contains ? permissions.contains(HOST_ACCESS) : Promise.resolve(false)])
    .then(([stored, granted]) => { if (grantsRevision === 0) grants = stored.grants; if (hostAccessRevision === 0) hostAccess = granted === true; })
    .catch(() => { if (grantsRevision === 0) grants = {}; if (hostAccessRevision === 0) hostAccess = false; });

  const refreshGrants = async () => { grants = (await readAllowances(storage)).grants; grantsRevision += 1; };
  const readHostAccess = async () => Boolean(permissions?.contains && await permissions.contains(HOST_ACCESS));

  const syncHostAccess = () => enqueue(async () => {
    await loaded;
    hostAccess = await readHostAccess();
    hostAccessRevision += 1;
    if (hostAccess) { await finishAllow(storage, now, isAllowedOrigin); await refreshGrants(); }
    else { await demoteAllGrants(storage, now); grants = {}; grantsRevision += 1; }
    onChange();
    return { grants, hostAccess };
  });

  const completeAllow = async (origin, requestedGrant) => {
    hostAccess = await readHostAccess();
    hostAccessRevision += 1;
    const granted = requestedGrant && hostAccess;
    if (granted) { await allowOrigin(origin, storage); await refreshGrants(); }
    else {
      await clearAllow(origin, storage);
      if (!hostAccess) { await demoteAllGrants(storage, now); grants = {}; grantsRevision += 1; }
    }
    onChange();
    return { ok: true, granted };
  };

  const removeAndRelease = async origin => {
    await removeOrigin(origin, storage);
    await releaseUnusedAccess(storage, permissions, now);
    hostAccess = await readHostAccess();
    hostAccessRevision += 1;
    await refreshGrants();
    onChange();
    return { ok: true };
  };

  return Object.freeze({
    ready: () => loaded,
    isGranted: origin => hostAccess && Object.hasOwn(grants, origin),
    requestOrigin: origin => enqueue(async () => {
      await loaded;
      if (isAllowedOrigin(origin) && !Object.hasOwn(grants, origin)) await recordRequest(origin, storage);
    }),
    handleStorageChange(changes, area) {
      if (area !== 'local' || !changes.grants) return;
      grantsRevision += 1;
      grants = record(changes.grants.newValue);
      onChange();
    },
    syncHostAccess,
    handlePopupMessage(message, sender, runtimeId) {
      if (runtimeId && sender?.id !== runtimeId) return Promise.reject(new Error('Unauthorized extension sender'));
      const origin = typeof message?.origin === 'string' ? message.origin : '';
      return enqueue(async () => {
        await loaded;
        if (!isAllowedOrigin(origin)) throw new Error('Disallowed site origin');
        if (message?.type === 'popup:begin-allow') { await beginAllow(origin, storage, now); return { ok: true }; }
        if (message?.type === 'popup:complete-allow') return completeAllow(origin, message.granted === true);
        if (message?.type === 'popup:remove-origin') return removeAndRelease(origin);
        throw new Error('Unknown popup action');
      });
    }
  });
}
