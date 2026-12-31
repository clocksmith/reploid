/**
 * The served browser tree: one URL namespace composed from source roots.
 *
 * Each root holds its files at their served path: self/core/vfs.js and
 * apps/poolday/ui/pool-home/index.js are served at /core/vfs.js and
 * /ui/pool-home/index.js. The library is served under its mount: packages/reploid/src/mesh/index.js
 * at /vendor/reploid/mesh/index.js. A served path has exactly one source. Module
 * specifiers in source are ordinary relative paths between source files, so
 * Node, bundlers and editors resolve them directly. Serving rewrites only the
 * specifiers that cross roots into their served-relative form; every other byte
 * is served unchanged.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { browserModuleReferences } from './browser-module-references.js';
import { BROWSER_ROOTS, REPOSITORY_ROOT, mountOf, rootOf, servedPathOf, servesFile, sourceIn } from './browser-roots.js';

export { BROWSER_ROOTS, REPOSITORY_ROOT, rootOf, servedPathOf, resolveServedFile } from './browser-roots.js';

const posix = path.posix;

/**
 * Source-directory charters (component maps and intent) govern the repository;
 * they are never served, mirrored or shipped, and each root keeps its own at the top.
 */
const CHARTER_FILES = Object.freeze(new Set(['catscan.json', 'intent.json', 'CATSCAN.md', 'INTENT.md']));
export const isCharterFile = name => CHARTER_FILES.has(name);

const toPosix = value => String(value).split(path.sep).join('/');

async function walk(root, relative = '') {
  let entries;
  try { entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT' && !relative) return []; throw error; }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || isCharterFile(entry.name)) continue;
    const name = posix.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await walk(root, name));
    else if (entry.isFile()) files.push(name);
    else throw new Error(`Browser assets must be regular files: ${name}`);
  }
  return files;
}

const SPECIFIER_SUFFIX = /[?#].*$/;
const relativeUrl = (fromServed, toServed) => {
  const relative = posix.relative(posix.dirname(fromServed), toServed);
  return relative.startsWith('../') ? relative : `./${relative}`;
};

/**
 * Rewrites relative specifiers and literal asset paths that resolve into another
 * root to their served-relative form. Returns the input unchanged when nothing
 * crosses a root. An invalid module is reported instead of silently served.
 */
export function toServedModuleSource(code, sourcePath, roots = BROWSER_ROOTS) {
  const source = toPosix(sourcePath);
  const ownRoot = rootOf(source, roots);
  if (!ownRoot) throw new Error(`Not a browser source path: ${sourcePath}`);
  const served = servedPathOf(source, roots);
  // A specifier must climb above the file's own root to reach another one.
  if (!code.includes('../'.repeat(source.slice(ownRoot.length + 1).split('/').length))) return code;
  let output = '', cursor = 0;
  const references = browserModuleReferences(code).filter(reference => reference.value && /^\.\.?\//.test(reference.value))
    .sort((a, b) => a.start - b.start);
  for (const reference of references) {
    const suffix = reference.value.match(SPECIFIER_SUFFIX)?.[0] || '';
    const target = posix.normalize(posix.join(posix.dirname(source), reference.value.slice(0, reference.value.length - suffix.length)));
    const targetRoot = rootOf(target, roots);
    if (!targetRoot || targetRoot === ownRoot) continue;
    output += code.slice(cursor, reference.start) + relativeUrl(served, servedPathOf(target, roots)) + suffix;
    cursor = reference.end;
  }
  return cursor ? output + code.slice(cursor) : code;
}

const isModuleSource = name => /\.m?js$/.test(name);

/** Index the served tree, refusing a served path with more than one source. */
export async function openBrowserTree({ repoRoot = REPOSITORY_ROOT, roots = BROWSER_ROOTS } = {}) {
  const sources = new Map();
  for (const root of roots) {
    for (const name of await walk(path.join(repoRoot, root))) {
      if (!servesFile(root, name)) continue;
      const served = mountOf(root) + name, source = `${root}/${name}`;
      if (sources.has(served)) throw new Error(`Served path ${served} has two sources: ${sources.get(served)} and ${source}`);
      sources.set(served, source);
    }
  }
  const files = [...sources.keys()].sort();
  const crossesRoots = roots.length > 1;
  return Object.freeze({
    repoRoot, roots, files,
    has: served => sources.has(served),
    /** Repository-relative source path of a served path. */
    source: served => sources.get(served) || null,
    absolute(served) {
      const source = sources.get(served);
      if (!source) throw new Error(`Not in the served browser tree: ${served}`);
      return path.join(repoRoot, source);
    },
    owner: served => (sources.has(served) ? rootOf(sources.get(served), roots) : null),
    /** Where to write a served path: its source, or the first root for a new file. */
    writable: served => (sources.has(served) ? path.join(repoRoot, sources.get(served)) : path.join(repoRoot, roots[0], served)),
    /** The bytes served for a path. */
    async read(served) {
      const bytes = await fs.readFile(this.absolute(served));
      if (!crossesRoots || !isModuleSource(served)) return bytes;
      const code = bytes.toString('utf8');
      const rewritten = toServedModuleSource(code, sources.get(served), roots);
      return rewritten === code ? bytes : Buffer.from(rewritten, 'utf8');
    }
  });
}

/** A tree of one directory, for callers and fixtures that supply a single public root. */
export function openDirectoryTree(directory) {
  const resolved = path.resolve(directory);
  return openBrowserTree({ repoRoot: path.dirname(resolved), roots: [path.basename(resolved)] });
}

/**
 * Express-compatible static serving for the composed tree. Files resolve per
 * request, so files added during development are served without a restart;
 * module sources are rewritten as Hosting packages them. Directory requests
 * serve their index document, as express.static does.
 */
export function serveBrowserTree({ repoRoot = REPOSITORY_ROOT, roots = BROWSER_ROOTS, prefix = '', index = 'index.html', setHeaders } = {}) {
  const cache = new Map();
  const locate = async served => {
    for (const root of roots) {
      // A directory request names no file, so a mounted root answers only for the files it serves.
      const source = mountOf(root) ? sourceIn(root, served) : posix.join(root, served);
      if (!source) continue;
      const absolute = path.join(repoRoot, source);
      try { return { source, absolute, stat: await fs.stat(absolute) }; } catch { /* Try the next root. */ }
    }
    return null;
  };
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let requested;
    try { requested = decodeURIComponent(req.path); }
    catch { return next(); }
    let served = posix.join(prefix, requested.replace(/^\/+/, ''));
    if (served === '.' ) served = '';
    if (served.split('/').some(part => part === '..' || (part.startsWith('.') && part !== ''))) return next();
    if (isCharterFile(posix.basename(served))) return next();
    if (!served || requested.endsWith('/')) {
      if (!index) return next();
      served = posix.join(served, index);
    }
    let found = await locate(served);
    if (found?.stat.isDirectory()) {
      if (!index) return next();
      const query = req.originalUrl.slice(req.originalUrl.split('?')[0].length);
      return res.redirect(301, `${req.originalUrl.split('?')[0]}/${query}`);
    }
    if (!found?.stat.isFile()) return next();
    const { source, absolute, stat } = found;
    if (!isModuleSource(served)) {
      setHeaders?.(res, absolute);
      return res.sendFile(absolute, error => { if (error && !res.headersSent) next(error.status === 404 ? undefined : error); });
    }
    const key = `${stat.mtimeMs}:${stat.size}`;
    let body = cache.get(absolute)?.key === key ? cache.get(absolute).body : null;
    if (!body) {
      const code = await fs.readFile(absolute, 'utf8');
      body = Buffer.from(toServedModuleSource(code, source, roots), 'utf8');
      cache.set(absolute, { key, body });
    }
    res.type('text/javascript');
    setHeaders?.(res, absolute);
    return res.send(body);
  };
}
