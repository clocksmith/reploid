/** The person's allowances, kept in the extension's own storage: `grants` maps an allowed origin to when it was
 * allowed, `requests` lists allowed-list origins that asked to connect and wait for a decision in the popup. */
const KEYS = ['grants', 'requests'];
const record = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

export async function readAllowances(storage = chrome.storage.local) {
  const stored = await storage.get(KEYS);
  return { grants: record(stored.grants), requests: record(stored.requests) };
}
export async function recordRequest(origin, storage = chrome.storage.local) {
  const { grants, requests } = await readAllowances(storage);
  if (grants[origin] || requests[origin]) return;
  await storage.set({ requests: { ...requests, [origin]: Date.now() } });
}
export async function allowOrigin(origin, storage = chrome.storage.local) {
  const { grants, requests } = await readAllowances(storage);
  const { [origin]: _asked, ...waiting } = requests;
  await storage.set({ grants: { ...grants, [origin]: Date.now() }, requests: waiting });
}
/** Removing an allowance keeps the origin listed as waiting, so it can be allowed again without reloading Reploid. */
export async function removeOrigin(origin, storage = chrome.storage.local) {
  const { grants, requests } = await readAllowances(storage);
  const { [origin]: _granted, ...kept } = grants;
  await storage.set({ grants: kept, requests: { ...requests, [origin]: Date.now() } });
}
