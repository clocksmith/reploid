import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PARTITION_FAILURE_MESSAGES, partitionFailure } from '../../packages/reploid/src/execution/index.js';

const declared = () => {
  const text = readFileSync('packages/reploid/src/contracts/partition.d.ts', 'utf8');
  const union = text.match(/export type PartitionFailureCode =([^;]+);/)[1];
  return [...union.matchAll(/'([A-Z_]+)'/g)].map(match => match[1]).sort();
};

it('declares every partition failure code the messages file holds, and no other', () => {
  const messages = JSON.parse(readFileSync('packages/reploid/src/transport/partition-errors.json', 'utf8'));
  expect(declared()).toEqual(Object.keys(messages).sort());
  expect(PARTITION_FAILURE_MESSAGES).toEqual(messages);
  expect(Object.isFrozen(PARTITION_FAILURE_MESSAGES)).toBe(true);
  for (const [code, message] of Object.entries(messages)) expect(partitionFailure(code)).toMatchObject({ code, message });
});
