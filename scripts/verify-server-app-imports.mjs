#!/usr/bin/env node
/**
 * server/ runs on native hosts and the hosted backend; it must not depend on the Poolday
 * web app for shared policy. Policy both sides need lives in shared/ (served at the same
 * URL), so the app and the server read one file.
 *
 * The imports that still cross from server/ into apps/ are frozen in
 * scripts/server-app-imports.json. This check fails when
 *   - a server file imports an apps/ module that is not in the list (a new dependency), or
 *   - the list names an import that no longer exists (remove it, so the list only shrinks).
 *
 * Usage: node scripts/verify-server-app-imports.mjs [--write]
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = 'scripts/server-app-imports.json';
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"\n]+)\1/g;
const posix = value => value.split(path.sep).join('/');

/** Every `server file -> apps module` import under a repository root, sorted. */
export function serverAppImports(root = ROOT) {
  const edges = new Set();
  for (const name of readdirSync(path.join(root, 'server'), { recursive: true })) {
    if (!/\.(?:js|mjs|ts)$/.test(name) || name.split(path.sep).includes('node_modules')) continue;
    const file = posix(path.join('server', name));
    const text = readFileSync(path.join(root, file), 'utf8');
    for (const match of text.matchAll(SPECIFIER)) {
      const target = posix(path.normalize(path.join(path.dirname(file), match[2])));
      if (target.startsWith('apps/')) edges.add(`${file} -> ${target}`);
    }
  }
  return [...edges].sort();
}

/** Problems between the imports found and the frozen list; empty when they agree. */
export function compareServerAppImports(found, allowed) {
  const known = new Set(allowed);
  const present = new Set(found);
  return [
    ...found.filter(edge => !known.has(edge)).map(edge => `new server import of app code: ${edge}`),
    ...allowed.filter(edge => !present.has(edge)).map(edge => `listed import is gone; remove it from ${RECORD}: ${edge}`)
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = serverAppImports();
  if (process.argv.includes('--write')) {
    writeFileSync(path.join(ROOT, RECORD), JSON.stringify({
      note: 'server/ imports of apps/ code that predate the rule. Move the module to shared/ and delete its line; never add one.',
      imports: found
    }, null, 2) + '\n');
    console.log(`[server-app-imports] wrote ${found.length} imports`);
  } else {
    const allowed = JSON.parse(readFileSync(path.join(ROOT, RECORD), 'utf8')).imports;
    const problems = compareServerAppImports(found, allowed);
    if (problems.length) {
      console.error(problems.map(line => `[server-app-imports] ${line}`).join('\n'));
      console.error('[server-app-imports] Put policy that the server and the app share in shared/.');
      process.exit(1);
    }
    console.log(`[server-app-imports] ${found.length} frozen imports, no new ones`);
  }
}
