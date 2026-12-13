import { expect, it } from 'vitest';
import { formatByteSize } from '../../apps/poolday/host/decisions/byte-size.js';
import { storedModelLabel } from '../../apps/poolday/host/decisions/settings.js';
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

it('shows the same file size in Chat and Storage', () => {
  const model = { id: 'small', identity: 'hash', name: 'Small model' };
  const sizeBytes = 1024 ** 2 + 1;
  expect(localFitText(model, { sizeBytes, freeBytes: 1024 ** 2 })).toContain('Download: ≈1 MiB · 1 MiB browser storage available');
  expect(storedModelLabel({ ...model, sizeBytes })).toBe('Small model · ≈1 MiB');
});
