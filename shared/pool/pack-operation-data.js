/** A frozen, bounded JSON copy of operation data. No runtime or storage import. */
const requireValue = (value, message) => { if (!value) throw new Error(`Pack operation: ${message}`); };

export function snapshotPackOperationData(value, depth = 0) {
  requireValue(depth <= 64, 'observation depth exceeded');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') { requireValue(Number.isFinite(value), 'non-finite observation'); return value; }
  requireValue(value && typeof value === 'object', 'JSON observation required');
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) value = Array.from(value);
  requireValue(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null, 'unsupported observation object');
  return Object.freeze(Array.isArray(value)
    ? Array.from(value, (item) => snapshotPackOperationData(item, depth + 1))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotPackOperationData(item, depth + 1)])));
}
