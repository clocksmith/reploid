// @vitest-environment node
// docs/style-guide.json (no em dashes) and deploy/catscan.json (secrets are never committed).
import { documentPaths } from '../../scripts/document-text.js';
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const names = (output) => output.split('\0').filter(Boolean);

// Formats that are always private. Google browser keys (AIza...) are public by design and allowed.
const SECRET = [
  String.raw`-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\s*(?:\\n)?\s*[A-Za-z0-9+/]{40}`,
  String.raw`\bgh[pousr]_[A-Za-z0-9]{36}\b`, String.raw`\bgithub_pat_\w{60}`, String.raw`\bsk-ant-[\w-]{40}`,
  String.raw`\bsk-(?:proj-)?[\w-]{40}`, String.raw`\bAKIA[0-9A-Z]{16}\b`, String.raw`\bxox[abprs]-[\w-]{20}`,
  String.raw`\b[sr]k_live_\w{20}`, String.raw`\bnpm_[A-Za-z0-9]{36}\b`, String.raw`\bhf_[A-Za-z0-9]{34}\b`,
].join('|');

/** Names of tracked files that match, never the matching text. */
function filesWithSecrets() {
  try {
    return names(git('grep', '-lzIP', '-e', SECRET, '--', '.', ':(exclude,glob)**/vendor/**'));
  } catch (error) {
    if (error.status === 1) return [];
    throw new Error('git grep could not search the repository');
  }
}

describe('written rules', () => {
  it('no document has an em dash', () => {
    const files = documentPaths(root);
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((file) => readFileSync(path.join(root, file), 'utf8').includes('\u2014'))).toEqual([]);
  });

  it('no tracked file holds a private key or service token', () => {
    expect(new RegExp(SECRET).test(`token: ghp_${'a1'.repeat(18)}`)).toBe(true);
    expect(new RegExp(SECRET).test(`apiKey: 'AIza${'a'.repeat(35)}'`)).toBe(false);
    expect(filesWithSecrets()).toEqual([]);
  });
});
