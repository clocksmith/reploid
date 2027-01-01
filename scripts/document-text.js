import { decode } from './documents.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, readSync, openSync, closeSync } from 'node:fs';
import path from 'node:path';

const DOCUMENT = /^(?:deco\.catscan|reploid\.(?:document|intent|blueprint|blueprint-contract|prompt|report))\/v1$/;

/** Render structured records for existing prose checks and read-only exports. */
export function documentText(input) {
  if (typeof input === 'string' && input.startsWith('{"type":"document","version":1,')) {
    return decode(input).toString('utf8');
  }
  if (typeof input === 'string' && !input.trimStart().startsWith('{')) return input;
  const record = typeof input === 'string' ? JSON.parse(input) : input;
  if (!DOCUMENT.test(record?.schema)) return input;
  const parts = ['# ' + record.title, record.intro];
  for (const { heading, level, body } of record.sections) {
    parts.push('#'.repeat(level) + ' ' + heading, body);
  }
  return parts.filter(Boolean).join('\n\n') + '\n';
}

/** Include records being migrated in the worktree, excluding tracked deletions and build output. */
export function documentPaths(root = process.cwd()) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard',
    '--', '*.md', '*.json', '*.doc.jsonl', ':(exclude,glob)**/vendor/**'], { cwd: root, encoding: 'utf8' }).split('\0');
  const buffer = Buffer.alloc(128);
  return files.filter(file => {
    if (!file) return false;
    const source = path.join(root, file);
    if (!existsSync(source)) return false;
    if (file.endsWith('.md') || file.endsWith('.doc.jsonl')) return true;
    const fd = openSync(source, 'r');
    try {
      const count = readSync(fd, buffer, 0, buffer.length, 0);
      const schema = buffer.toString('utf8', 0, count).match(/^\{\s*"schema":\s*"([^"]+)"/)?.[1];
      return DOCUMENT.test(schema);
    } finally {
      closeSync(fd);
    }
  });
}
