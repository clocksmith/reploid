import { expect, it } from 'vitest';
import { formatByteSize } from '../../apps/poolday/host/decisions/byte-size.js';
import { projectFileSharing, storedModelLabel } from '../../apps/poolday/host/decisions/settings.js';
import { localFitText } from '../../apps/poolday/ui/pool-home/conversation-model-picker.js';

it.each([
  [0, '0 B'], [37, '37 B'], [1024, '1 KiB'], [1024 ** 2, '1 MiB'],
  [1.25 * 1024 ** 3, '1.25 GiB'], [1024 ** 2 + 1, '≈1 MiB'],
])('displays %s bytes as %s', (bytes, expected) => {
  expect(formatByteSize(bytes)).toBe(expected);
});

it('shows exact non-round limits and distinguishes unknown sizes from empty files', () => {
  expect(formatByteSize(1025 * 1024 ** 2, { exact: true })).toBe('1,025 MiB');
  expect(formatByteSize(1025, { exact: true })).toBe('1,025 B');
  expect(formatByteSize(null)).toBe('Unknown');
});

it('reviews the same file size across Chat and Storage without using a rounded value as authorization', () => {
  const model = { id: 'small', identity: 'hash', name: 'Small model' };
  const sizeBytes = 1024 ** 2 + 1;
  const oneMiB = 1024 ** 2;
  const files = { enabled: true, seedingBytes: { small: sizeBytes },
    limits: { storedBytes: 2 * oneMiB, supplyBytes: oneMiB, maxDownloadBytes: 2 * oneMiB } };
  const selection = { modelId: model.id, mode: 'full-model', allowance: '1' };
  const view = storedBytes => projectFileSharing({ models: [model], network: { files: {
    ...files, limits: { ...files.limits, storedBytes }
  } } }, selection);
  expect(localFitText(model, { sizeBytes, freeBytes: oneMiB })).toContain('Download: ≈1 MiB · 1 MiB browser storage available');
  expect(storedModelLabel({ ...model, sizeBytes })).toBe('Small model · ≈1 MiB');
  const reviewed = view(2 * oneMiB);
  expect(reviewed.limits).toContain('Full model: ≈1 MiB');
  expect(reviewed.suggestedAllowance).toBe(2);
  expect(reviewed.download).toMatchObject({ downloadBytes: oneMiB, limitLabel: '1 MiB' });
  expect(view(oneMiB)).toMatchObject({ download: null, downloadIssue: expect.stringContaining('exceeds the storage limit') });
});
