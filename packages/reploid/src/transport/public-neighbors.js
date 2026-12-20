/**
 * `@reploid/core/public-mesh`: what the public rendezvous server and every browser and native client agree on.
 * No WebRTC: the signaling server and its Worker import it without the transport entry.
 */
import limits from './public-mesh-policy.json' with { type: 'json' };

/** The public room, connection budget, neighbor sample size and refresh periods; a copy, so no reader changes the library's. */
export const PUBLIC_MESH_POLICY = Object.freeze({ ...limits });

/** Bootstrap samples two successors and predecessors, two rotating long links, then nearer-first ring members up to the sample limit.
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
  // Near ring neighbours and two rotating long links first, then further ring neighbours until the sample is full.
  const offsets = [1, -1, 2, -2, chord, -chord];
  for (let step = 3; step <= Math.ceil(count / 2); step += 1) offsets.push(step, -step);
  for (const offset of offsets) {
    const id = ring[(center + offset + count) % count];
    if (id !== self) sample.add(id);
    if (sample.size === limits.sampleLimit) break;
  }
  return [...sample];
}
