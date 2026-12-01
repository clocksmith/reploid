// @vitest-environment node
// What a whole-model provider advertises, byte for byte in member order, and what a requester keeps of an advertisement
// it receives, for a table of states (tests/helpers/advertisement-golden.js).
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { produceAdvertisementGolden } from '../helpers/advertisement-golden.js';

it('advertises and keeps exactly the recorded members', async () => {
  const expected = readFileSync(new URL('../fixtures/advertisement-golden.json', import.meta.url), 'utf8').split('\n');
  const actual = (await produceAdvertisementGolden()).split('\n');
  actual.forEach((line, index) => expect(line, `line ${index + 1}`).toBe(expected[index]));
  expect(actual).toHaveLength(expected.length);
});
