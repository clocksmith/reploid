/**
 * When each file of a stored model was last changed, saved once all of them matched their hashes. The next visit can then
 * read the model before it hashes 35 GB again. Every opening takes the record away, and only a complete check writes a
 * new one, so a visit that ends early, crashes or finds damage leaves the next one to check before it reads.
 */
const keyOf = identity => 'reploid:checked-files:' + identity;

export const checkedFiles = {
  /** The saved times in the order of the model's files, or null. Browsers that refuse storage always check first. */
  take(identity) {
    try {
      const saved = globalThis.localStorage.getItem(keyOf(identity));
      globalThis.localStorage.removeItem(keyOf(identity));
      const times = JSON.parse(saved);
      return Array.isArray(times) ? times : null;
    } catch { return null; }
  },
  save(identity, times) { try { globalThis.localStorage.setItem(keyOf(identity), JSON.stringify(times)); } catch {} }
};
