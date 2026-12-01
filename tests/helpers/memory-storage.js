/**
 * Web Storage in memory: values are strings, a missing key reads null, and an empty string stays an empty string.
 * Pass a Map to share its contents between two storages, or an object of initial entries. `values` is the Map.
 */
export function memoryStorage(initial = {}) {
  const values = initial instanceof Map ? initial : new Map(Object.entries(initial));
  return {
    values,
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(String(key)) ?? null,
    setItem: (key, value) => { values.set(String(key), String(value)); },
    removeItem: key => { values.delete(String(key)); },
    clear: () => { values.clear(); }
  };
}
