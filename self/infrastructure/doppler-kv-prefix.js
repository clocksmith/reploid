// Pinned Doppler prefill results own a cloned KV cache. The recurrent snapshot
// uses CPU arrays. Explicitly supplied external snapshots stay caller-owned.
const references = new WeakMap();

export function retainKVPrefix(snapshot, owned = false) {
  if (!snapshot?.cache || (!owned && !references.has(snapshot))) return null;
  references.set(snapshot, (references.get(snapshot) || 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const remaining = references.get(snapshot) - 1;
    if (remaining) references.set(snapshot, remaining);
    else {
      references.delete(snapshot);
      snapshot.cache.destroy();
    }
  };
}
