// @vitest-environment node
/** A client of the plain inference entry never downloads the unreviewed encryption backends. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = path.resolve(import.meta.dirname, '../../packages/reploid/src');
function closure(entry) {
  const seen = new Set(), queue = [path.join(source, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js')) continue;
    for (const [, specifier] of fs.readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) queue.push(path.resolve(path.dirname(file), specifier));
  }
  return [...seen].map(file => path.relative(source, file).split(path.sep).join('/'));
}
const backends = ['inference/protected.js', 'inference/secret-shared.js', 'mesh/protected-generation.js'];

describe('the inference entries', () => {
  it.each(['inference/index.js', 'execution/index.js', 'mesh/peer-generation.js'])('%s loads no encryption backend', entry => {
    expect(closure(entry).filter(file => backends.includes(file))).toEqual([]);
  });
  it('finds the backend behind its own entry', () => {
    expect(closure('inference/protected.js')).toEqual(expect.arrayContaining(['mesh/protected-generation.js']));
  });
});
