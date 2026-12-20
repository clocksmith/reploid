// Byte counts stay numeric through review and authorization. This is display only.
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function formatByteSize(bytes, { exact = false } = {}) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return 'Unknown';
  for (let i = units.length - 1; i > 0; i--) {
    const scale = 1024 ** i;
    if (bytes < scale) continue;
    // A power-of-two fraction fits in two decimal places exactly if it is in quarters.
    const rounded = bytes % (scale / 4) !== 0;
    if (exact && rounded) continue;
    return (rounded ? '≈' : '') + number.format(bytes / scale) + ' ' + units[i];
  }
  return number.format(bytes) + ' B';
}
