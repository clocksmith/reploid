import limits from './public-mesh-policy.json' with { type: 'json' };

/** Bootstrap samples two successors and predecessors, two rotating long links, and spares.
 * Only the rendezvous server needs its own admitted membership to compute this list.
 * A client given an older server's full roster uses the same bounded selection. */
export function publicNeighborSample(self, members, now = Date.now()) {
  const ring = [...new Set(members)].filter(id => id !== self);
  if (ring.length <= limits.neighborTarget) return ring;
  ring.push(self);
  ring.sort();
  const count = ring.length, center = ring.indexOf(self);
  const chord = 3 + Math.floor(now / limits.rotationMs) % (Math.floor(count / 2) - 2);
  const sample = new Set();
  for (const offset of [1, -1, 2, -2, chord, -chord, 3, -3, 4, -4]) {
    const id = ring[(center + offset + count) % count];
    if (id !== self) sample.add(id);
    if (sample.size === limits.sampleLimit) break;
  }
  return [...sample];
}
