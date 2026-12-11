import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Owner decision 2026-12-11 (apps/poolday-ui/INTENT.md, "Who it is for"): visible copy calls the
 * machine that answers a "computer". This reads the copy files a first-time asker meets and fails
 * on any other word for it.
 */
const FILES = [
  'apps/poolday-ui/src/l10n/conversation.ts',
  'apps/poolday-ui/src/l10n/computers.ts',
  'apps/poolday-ui/src/l10n/settings.ts',
  'apps/poolday-ui/src/l10n/models.ts',
  'apps/poolday-ui/src/l10n/details.ts',
  'apps/poolday/config/web-settings.js',
  'apps/poolday/host/decisions/prompt-disclosure.js',
];

const OTHER_WORDS = /\b(devices?|peers?|providers?|participants?|hosts?)\b/i;

/**
 * Operator copy that still sits in the Computers pane: it names the native Reploid host program,
 * not the answering computer. It leaves this list when it moves to the operator area.
 */
const OPERATOR_COPY = new Set([
  'Start its host with the command it prints, then choose Use for answers.',
  'Connect the Reploid host on your computers',
  'The host shows its address and a pairing secret when it starts. Chats can then use your enrolled computers and service credits. Keys stay on the host; this tab remembers the connection.',
  'Host address',
  'Connect host',
  'This host does not report a statement. Update the native host.',
]);

const STRING = /'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`|"((?:[^"\\\n]|\\.)*)"/g;

/** A literal is copy when it reads as words: it has a space or starts with a capital. */
const isCopy = (text: string): boolean => /\s/.test(text) || /^[A-Z]/.test(text);

/** Comments are prose about the code, not copy, and their apostrophes would pair up as literals. */
const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function otherWords(source: string): string[] {
  const found: string[] = [];
  for (const match of withoutComments(source).matchAll(STRING)) {
    const text = match[1] ?? match[2] ?? match[3] ?? '';
    if (isCopy(text) && OTHER_WORDS.test(text) && !OPERATOR_COPY.has(text)) found.push(text);
  }
  return found;
}

describe('visitor copy names the answering machine a computer', () => {
  for (const file of FILES) {
    it(file, () => {
      expect(otherWords(readFileSync(resolve(process.cwd(), file), 'utf8'))).toEqual([]);
    });
  }

  it('catches the old wording', () => {
    expect(otherWords("export const t = { a: 'Reset to this device.', b: 'Host can read', c: 'Help peers connect' };"))
      .toEqual(['Reset to this device.', 'Host can read', 'Help peers connect']);
  });

  it('keeps every operator exception in use', () => {
    const computers = readFileSync(resolve(process.cwd(), 'apps/poolday-ui/src/l10n/computers.ts'), 'utf8');
    for (const line of OPERATOR_COPY) expect(computers).toContain(line);
  });
});
