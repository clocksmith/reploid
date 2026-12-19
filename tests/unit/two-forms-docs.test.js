/**
 * Reploid runs in exactly two forms: a browser tab and a Node server (INTENT.md, owner 2026-12-18).
 * INTENT.md and the README state it in the same words, the glossary lists exactly those two and
 * maps the code's `native` names onto them, and no living document uses an older name for a form.
 * Outside this check: apps/mobile (owner, 2026-12-18: "ignore the mobile app for now"), dated
 * records (reports/, docs/evidence/), test fixtures and vendored copies.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const RULE = 'Reploid runs in exactly two forms: a browser tab and a Node server';
const FRONT_DOOR = ['README.md', 'INTENT.md', 'GOALS.md', 'CATSCAN.md', 'AGENTS.md'];
const OUTSIDE = /^(?:apps\/mobile|reports|docs\/evidence|tests|shared\/vendor)\//;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist']);
const OLD_NAMES = [
  /\bnative\s+(?:hosts?|participants?|contributors?|process(?:es)?|workers?|requesters?|suppliers?)\b/gi,
  /\bbrowser(?:\s+and\s+|\s+or\s+|\/|,\s+)native\b/gi,
  /\bbrowser,\s+CLI\b/gi,
  /\bbrowser\s+(?:hosts?|applications?|participants?)\b/gi,
  /\bNode\s+hosts?\b/g,
];

/** Old ways of naming the forms that a text still uses, across line wraps. */
export function oldNames(text) {
  return OLD_NAMES.flatMap(pattern => text.match(pattern) || []).map(name => name.replace(/\s+/g, ' '));
}

/** First-column names of the table under the glossary's "The two forms" heading. */
export function formRows(glossary) {
  const start = glossary.indexOf('### The two forms');
  if (start < 0) throw new Error('The glossary has no "The two forms" section');
  const table = glossary.slice(glossary.indexOf('| Form |', start));
  return table.slice(0, table.indexOf('\n\n')).split('\n').slice(2).map(row => row.split('|')[1].trim());
}

/** Tracked-style walk: every Markdown file that describes the product as it is now. */
export function livingDocuments(directory = '.', prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) || OUTSIDE.test(`${path}/`) ? [] : livingDocuments(`${directory}/${entry.name}`, `${path}/`);
    }
    return entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
  });
}

const flat = file => readFileSync(file, 'utf8').replace(/\s+/g, ' ');
/** The glossary's two form rows are the one place that lists the older names. */
const withoutMapping = text => text.split('\n').filter(row => !/^\| (?:Browser tab|Node server) \|/.test(row)).join('\n');

describe('the two forms of Reploid', () => {
  const glossary = readFileSync('docs/glossary.md', 'utf8');

  it('is stated in INTENT.md with the owner date, and in the README in the same words', () => {
    expect(flat('INTENT.md')).toContain(`${RULE} (owner, 2026-12-18`);
    expect(flat('README.md')).toContain(RULE);
  });

  it('lists exactly a browser tab and a Node server in the glossary', () => {
    expect(formRows(glossary)).toEqual(['Browser tab', 'Node server']);
  });

  it('maps the names the code uses onto the two forms', () => {
    const rows = glossary.split('\n');
    expect(rows.find(row => row.startsWith('| Browser tab |'))).toContain('browser host');
    const node = rows.find(row => row.startsWith('| Node server |'));
    for (const name of ['native host', 'native participant']) expect(node).toContain(name);
    expect(glossary).toContain('`native` means the Node server');
  });

  it.each(FRONT_DOOR)('%s names both forms', file => {
    expect(flat(file)).toMatch(/browser tab/i);
    expect(flat(file)).toMatch(/Node server/);
  });

  it('finds no older name for a form in any living document', () => {
    const documents = livingDocuments();
    expect(documents.length).toBeGreaterThan(300);
    const found = documents.flatMap(file => oldNames(withoutMapping(readFileSync(file, 'utf8'))).map(name => `${file}: ${name}`));
    expect(found).toEqual([]);
  });

  it('gives the site the same description as the README', () => {
    const sentence = "in a browser tab or through a Node server's CLI and OpenAI- and Anthropic-compatible HTTP API";
    expect(flat('README.md')).toContain(sentence);
    expect(readFileSync('apps/poolday/index.html', 'utf8').split(sentence).length - 1).toBe(4);
    expect(oldNames(readFileSync('apps/poolday/index.html', 'utf8'))).toEqual([]);
  });

  it('reports the old three-way sentence, an old name across a line wrap, and a third row', () => {
    expect(oldNames('split across peers, from a browser, CLI or HTTP API.')).toEqual(['browser, CLI']);
    expect(oldNames('Browser and native\nhosts participate')).toEqual(['native hosts', 'Browser and native']);
    expect(oldNames('Native Node runner; native provider binaries; `native` host')).toEqual([]);
    const third = glossary.replace('| Node server |', '| Worker | A hosted service. | none | none |\n| Node server |');
    expect(formRows(third)).toEqual(['Browser tab', 'Worker', 'Node server']);
  });
});
