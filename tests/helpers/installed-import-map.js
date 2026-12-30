/**
 * Browser import map for a page that runs a repository fixture against installed packages.
 * It holds every bare specifier the page reaches: the fixture's own, and those the installed
 * `@reploid/*` packages import from each other, found by following their static imports.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const staticImports = async file => parse(await readFile(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
  .body.flatMap(node => node.source ? [node.source.value] : []);

/** `{ specifier: '/installed/<path inside the consumer>' }`, sorted by specifier. */
export async function installedImportMap({ consumer, fixture }) {
  const installed = path.join(await realpath(consumer), 'node_modules') + path.sep;
  const resolveEntry = name => fileURLToPath(execFileSync(process.execPath, ['--input-type=module', '-e',
    `process.stdout.write(import.meta.resolve(${JSON.stringify(name)}))`], { cwd: consumer, encoding: 'utf8' }).trim());
  const entries = new Map(), files = new Set([fixture]);
  // A Set visits members added while it is iterated, and each file once.
  for (const file of files) {
    for (const specifier of await staticImports(file)) {
      const bare = !/^\.{0,2}\//.test(specifier);
      if (bare && !entries.has(specifier)) {
        const entry = resolveEntry(specifier);
        assert(entry.startsWith(installed), `Public imports must resolve to installed files: ${specifier}`);
        entries.set(specifier, entry);
      }
      const target = bare ? entries.get(specifier) : path.resolve(path.dirname(file), specifier);
      if (target.startsWith(path.join(installed, '@reploid') + path.sep) && /\.m?js$/.test(target)) files.add(target);
    }
  }
  return Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : 1).map(([name, entry]) =>
    [name, '/installed/node_modules/' + path.relative(installed, entry).split(path.sep).join('/')]));
}
