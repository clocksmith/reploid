/**
 * Reploid runs in exactly two forms: a browser tab and a Node server (INTENT.md, owner 2026-12-18).
 * The front-door documents say so in the same words and name nothing else as a form; the glossary
 * maps the code's older names onto the two.
 * apps/mobile is outside this check (owner, 2026-12-18: "ignore the mobile app for now").
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const RULE = 'Reploid runs in exactly two forms: a browser tab and a Node server';
const FRONT_DOOR = ['README.md', 'INTENT.md', 'GOALS.md', 'CATSCAN.md', 'AGENTS.md'];
const OLD_NAMES = [
  /\bnative (?:host|participant|contributor|process)(?:es|s)?\b/gi,
  /\bbrowser(?: and | or |\/)native\b/gi,
  /\bbrowser, CLI\b/gi,
];

const read = file => readFileSync(file, 'utf8').replace(/\s+/g, ' ');

/** Old ways of naming the forms that a text still uses. */
export function oldNames(text) {
  return OLD_NAMES.flatMap(pattern => text.match(pattern) || []);
}

/** First-column names of the table under the glossary's "The two forms" heading. */
export function formRows(glossary) {
  const start = glossary.indexOf('### The two forms');
  if (start < 0) throw new Error('The glossary has no "The two forms" section');
  const table = glossary.slice(glossary.indexOf('| Form |', start));
  return table.slice(0, table.indexOf('\n\n')).split('\n').slice(2).map(row => row.split('|')[1].trim());
}

describe('the two forms of Reploid', () => {
  const glossary = readFileSync('docs/glossary.md', 'utf8');

  it('is stated in INTENT.md with the owner date, and in the README in the same words', () => {
    expect(read('INTENT.md')).toContain(`${RULE} (owner, 2026-12-18`);
    expect(read('README.md')).toContain(RULE);
  });

  it('lists exactly a browser tab and a Node server in the glossary', () => {
    expect(formRows(glossary)).toEqual(['Browser tab', 'Node server']);
  });

  it('maps the names the code uses onto the two forms', () => {
    const rows = glossary.split('\n');
    expect(rows.find(row => row.startsWith('| Browser tab |'))).toContain('browser host');
    const node = rows.find(row => row.startsWith('| Node server |'));
    for (const name of ['native host', 'native participant']) expect(node).toContain(name);
  });

  it.each(FRONT_DOOR)('%s names both forms and none of the old names', file => {
    const text = read(file);
    expect(text).toMatch(/browser tab/i);
    expect(text).toMatch(/Node server/);
    expect(oldNames(text)).toEqual([]);
  });

  it('reports the old three-way sentence, an old name, and a third row', () => {
    expect(oldNames('split across peers, from a browser, CLI or HTTP API.')).toEqual(['browser, CLI']);
    expect(oldNames('Browser and native hosts participate')).toEqual(['native hosts', 'Browser and native']);
    const third = glossary.replace('| Node server |', '| Worker | A hosted service. | none | none |\n| Node server |');
    expect(formRows(third)).toEqual(['Browser tab', 'Worker', 'Node server']);
  });
});
