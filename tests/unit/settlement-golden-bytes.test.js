// @vitest-environment node
// The bytes of every settlement record and wire frame, from fixed keys and a fixed clock (tests/helpers/settlement-golden.js):
// terms, acceptances, charge bindings, closes, faults, stops, acknowledgments, execution receipts, terminals, the
// coordinator's statement, and both directions of the mesh-operation and generation exchanges, live and recovered. A
// refactor that changes one byte, member order, refusal code or refusal text fails here. A deliberate format change
// edits the fixture in its own commit.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { goldenText, produceSettlementGolden } from '../helpers/settlement-golden.js';

it('signs, refuses and sends exactly the recorded bytes', async () => {
  const expected = readFileSync(new URL('../fixtures/settlement-golden.json', import.meta.url), 'utf8').split('\n');
  const actual = goldenText(await produceSettlementGolden()).split('\n');
  // Line by line first: a difference names its scenario instead of printing the whole file.
  actual.forEach((line, index) => expect(line, `line ${index + 1}`).toBe(expected[index]));
  expect(actual).toHaveLength(expected.length);
}, 60000);
