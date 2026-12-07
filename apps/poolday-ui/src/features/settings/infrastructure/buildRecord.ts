import type { BuildRecord } from '../domain/services';

export const BUILD_RECORD_URL = '/build.json';
const SCHEMA = 'reploid/build-record/v1';

/** The record when it is the release's build record; anything else is no record. */
export function parseBuildRecord(value: unknown): BuildRecord | null {
  if (!value || typeof value !== 'object') return null;
  const { schema, commit, deployedAt } = value as Record<string, unknown>;
  if (schema !== SCHEMA || typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) return null;
  if (typeof deployedAt !== 'string' || Number.isNaN(Date.parse(deployedAt))) return null;
  return { commit, deployedAt };
}

/** Calls `load` at most once and shares its result. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | null = null;
  return () => (result ??= load());
}

/** Reads the build record the deploy published. A local server publishes none, which is not an error. */
export async function loadBuildRecord(url = BUILD_RECORD_URL, load: typeof fetch = fetch): Promise<BuildRecord | null> {
  try {
    const response = await load(url, { cache: 'no-store' });
    return response.ok ? parseBuildRecord(await response.json()) : null;
  } catch {
    return null;
  }
}
