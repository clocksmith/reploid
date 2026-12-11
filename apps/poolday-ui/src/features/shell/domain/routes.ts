/**
 * The product's routes. The conversation workspace answers /, /network and /work; every other
 * route is a page of its own beneath the app bar. /history is the records page under another name.
 * /models and /models/<modelId> resolve to the permanent model directory page.
 */
export type PageRoute = 'models' | 'ask' | 'compute' | 'improve' | 'examples' | 'records' | 'experiments' | 'operator';
export type ProductRoute = 'workspace' | PageRoute;

const PATHS: Readonly<Record<string, ProductRoute>> = {
  '/': 'workspace',
  '/network': 'workspace',
  '/work': 'workspace',
  '/models': 'models',
  '/ask': 'ask',
  '/compute': 'compute',
  '/improve': 'improve',
  '/examples': 'examples',
  '/records': 'records',
  '/history': 'records',
  '/experiments': 'experiments',
  '/operator': 'operator',
};

const normalizePathname = (pathname: string): string => pathname.replace(/\/+$/, '') || '/';

/** Extracts the permanent model ID slug from `/models/<modelId>`, or null for `/models` and other paths. */
export function modelSlugForPath(pathname: string): string | null {
  const normalized = normalizePathname(pathname);
  if (!normalized.startsWith('/models/')) return null;
  const raw = normalized.slice('/models/'.length);
  if (!raw || raw.includes('/')) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The route a path shows; an unknown path shows the workspace, as the vanilla shell did. */
export const routeForPath = (pathname: string): ProductRoute => {
  const normalized = normalizePathname(pathname);
  if (normalized === '/models' || modelSlugForPath(normalized) !== null) return 'models';
  return PATHS[normalized] ?? 'workspace';
};
