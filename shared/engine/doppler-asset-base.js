/**
 * @fileoverview The one rule for where a page may load Doppler code from, owned by the engine adapter.
 * A leaf module: the lab kernel and VFS hydrator load it before any saved source.
 */
import dopplerPackage from '../config/doppler-package.json' with { type: 'json' };

export const DOPPLER_BROWSER_RELEASE_BASE_URL = `/vendor/doppler/${dopplerPackage.version}`;
const BASE_PARAMETER = 'dopplerBase';
const STORED_BASE_KEY = 'DOPPLER_BASE_URL';
const LOCAL_CHECKOUT_BASE = '/doppler';
const DEFAULT_KEYWORDS = new Set(['reset', 'clear', 'default', 'local']);
const OBSOLETE_STORED_BASES = [LOCAL_CHECKOUT_BASE];

const isLoopback = hostname => hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);

/**
 * A base is the page's own origin or, only when the page itself is on loopback, another loopback origin.
 * Returns the base's absolute URL without a trailing slash, or null when the base is refused.
 */
function acceptDopplerBase(value, page) {
  if (!value) return null;
  let url;
  try { url = new URL(String(value).replace(/\/+$/, '') + '/', page); } catch { return null; }
  // A blob URL shares its creator's origin, so the scheme is checked as well.
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  // The resolver appends the module path; a query or fragment would swallow it.
  if (url.search || url.hash) return null;
  if (url.origin !== page.origin && !(isLoopback(url.hostname) && isLoopback(page.hostname))) return null;
  return url.href.replace(/\/$/, '');
}

/** Resolves Doppler's asset URLs. A refused explicit or stored base falls back to the pinned package. */
export function resolveDopplerBrowserAssets({ pageUrl, explicitBase, storedBase } = {}) {
  const page = new URL(pageUrl);
  const stored = acceptDopplerBase(storedBase, page);
  const obsolete = OBSOLETE_STORED_BASES.some(base => stored === acceptDopplerBase(base, page));
  const baseUrl = acceptDopplerBase(explicitBase, page) || (!obsolete && stored)
    || new URL(DOPPLER_BROWSER_RELEASE_BASE_URL, page).href;
  return { baseUrl, moduleUrl: `${baseUrl}/src/index.js`, kernelBaseUrl: `${baseUrl}/src/gpu/kernels`,
    storageModuleUrl: `${baseUrl}/src/tooling-exports/storage.js` };
}

/** Reads the stored base, discarding one this page no longer accepts. `openStorage` may throw. */
export function readStoredDopplerBase({ pageUrl, openStorage }) {
  try {
    const storage = openStorage(), stored = storage.getItem(STORED_BASE_KEY);
    if (!stored || acceptDopplerBase(stored, new URL(pageUrl))) return stored;
    storage.removeItem(STORED_BASE_KEY);
  } catch { /* Storage is unavailable; nothing is saved. */ }
  return null;
}

/** The page's dopplerBase parameter when it is a keyword or an accepted base, for a link to another page. */
export function acceptedDopplerBaseParameter(pageUrl) {
  const page = new URL(pageUrl), requested = page.searchParams.get(BASE_PARAMETER);
  return DEFAULT_KEYWORDS.has(requested) || acceptDopplerBase(requested, page) ? requested : null;
}

/** Applies a page's dopplerBase parameter and saved base, saving only an accepted base. */
export function selectDopplerBrowserAssets({ pageUrl, openStorage }) {
  const requested = new URL(pageUrl).searchParams.get(BASE_PARAMETER);
  const accepted = acceptedDopplerBaseParameter(pageUrl);
  if (requested && !accepted) console.warn('[Doppler] Ignored a dopplerBase that is not on this site.');
  const keyword = DEFAULT_KEYWORDS.has(accepted);
  try {
    if (keyword) openStorage().removeItem(STORED_BASE_KEY);
    else if (accepted) openStorage().setItem(STORED_BASE_KEY, accepted);
  } catch { /* The selection still applies to this page. */ }
  const explicitBase = keyword ? null : accepted;
  return resolveDopplerBrowserAssets({ pageUrl, storedBase: readStoredDopplerBase({ pageUrl, openStorage }),
    explicitBase: accepted === 'local' ? LOCAL_CHECKOUT_BASE : explicitBase });
}
