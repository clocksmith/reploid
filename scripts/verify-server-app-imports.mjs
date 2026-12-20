#!/usr/bin/env node
/**
 * server/ runs on Node servers and the hosted backend; it must not depend on the Poolday web app. Code both sides
 * need lives in shared/ (served at the same URL) or the library, so the app and the server read one file. This check
 * fails when a server file imports an apps/ module. Imports that reach apps/ through shared/ are caught by
 * verify:ownership-inventory: shared files load only shared files.
 *
 * Usage: node scripts/verify-server-app-imports.mjs
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = serverAppImports();
  if (found.length) {
    console.error(found.map(edge => `[server-app-imports] server import of app code: ${edge}`).join('\n'));
    console.error('[server-app-imports] Put code that the server and the app share in shared/ or the library.');
    process.exit(1);
  }
  console.log('[server-app-imports] no server file imports app code');
}
