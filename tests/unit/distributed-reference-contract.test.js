// @vitest-environment node
import { it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import contract from '../fixtures/distributed-reference-contract.json' with { type: 'json' };

it('preserves the frozen historical distributed-reference fixture integrity and 55 token steps', () => {
  const bytes = gunzipSync(readFileSync(new URL('../fixtures/' + contract.historical.file, import.meta.url)));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(contract.historical.sha256);
  const original = JSON.parse(bytes);
  expect(contract.tolerance).toBe(0.001);
  let count = 0;
  for (const output of original.expected) {
    for (const step of output.steps) {
      expect(Buffer.from(step.logits, 'base64').length).toBeGreaterThan(0);
      count++;
    }
  }
  expect(count).toBe(55);
});

it('keeps captured-output corrections inactive and retired while binding the approved independent target', () => {
  expect(contract.file).toBe(contract.historical.file);
  expect(contract.sha256).toBe(contract.historical.sha256);
  expect(contract.candidate.status).toBe('inactive-runtime-capture-not-an-independent-reference');
  expect(contract.candidate.retiredBlob).toBe(true);
  expect(existsSync(new URL('../fixtures/' + contract.candidate.file, import.meta.url))).toBe(false);
  expect(contract.candidate.sha256).not.toBe(contract.sha256);
  expect(contract.independent.approved).toBe(true);
  expect(contract.independent.kind).toBe('independent-f64');
  expect(contract.independent.proposal.sha256).toBe('138a76cff303746fe73e5307659c0aaca5a6b2c953ac44a8798c58f6ac297210');
  expect(contract.independent.index.sha256).toBe('2c95ecd599b5007b15872c7f3b1ddc5934f5319f983375a996dab536e1021979');
});
