/**
 * Source roots of the served browser tree. Each root holds files at their served
 * paths, so a served path such as /config/chat-models.json resolves to the one root
 * that contains it. The library's source is served under its mount, /vendor/reploid/.
 * Dependency-free: native delivery and the hosted backend use it.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The library's source (@reploid/core). */
export const LIBRARY_ROOT = 'packages/reploid/src';
/** Agent substrate, code both surfaces load, the Poolday product and the library. */
export const BROWSER_ROOTS = Object.freeze(['self', 'shared', 'apps/poolday', LIBRARY_ROOT]);
const MOUNTS = Object.freeze({ [LIBRARY_ROOT]: 'vendor/reploid/' });
/** The served path a root starts at: '' or a directory with its slash. */
export const mountOf = root => MOUNTS[root] ?? '';
/** A mounted package serves its modules and data, not its declarations or notes. */
export const servesFile = (root, name) => !mountOf(root) || /\.(?:js|json)$/.test(name);

const toPosix = value => String(value).split(path.sep).join('/');

/** The root that contains a repository-relative path, or null. */
export function rootOf(sourcePath, roots = BROWSER_ROOTS) {
  const normalized = toPosix(sourcePath).replace(/^\.\//, '');
  return [...roots].sort((a, b) => b.length - a.length)
    .find(root => normalized.startsWith(root + '/')) || null;
}

/** The served path of a repository-relative source path, or null outside the roots. */
export function servedPathOf(sourcePath, roots = BROWSER_ROOTS) {
  const normalized = toPosix(sourcePath).replace(/^\.\//, '');
  const root = rootOf(normalized, roots);
  return root ? mountOf(root) + normalized.slice(root.length + 1) : null;
}

/** The repository-relative source a root would serve a path from, or null when it cannot. */
export function sourceIn(root, served) {
  const mount = mountOf(root), name = served.slice(mount.length);
  return served.startsWith(mount) && name && servesFile(root, name) ? `${root}/${name}` : null;
}

/**
 * Absolute path of the source that serves a path or origin-relative URL. A path no
 * root holds resolves inside the first root, so reading it fails as a missing file.
 */
export function resolveServedFile(servedPath, { repoRoot = REPOSITORY_ROOT, roots = BROWSER_ROOTS } = {}) {
  const served = String(servedPath).replace(/[?#].*$/, '').replace(/^\/+/, '');
  if (!served || served.split('/').some(part => part === '..' || part === '.')) throw new Error(`Invalid served path: ${servedPath}`);
  for (const root of roots) {
    const source = sourceIn(root, served);
    if (source && existsSync(path.join(repoRoot, source))) return path.join(repoRoot, source);
  }
  return path.join(repoRoot, roots[0], served);
}
