/** What the public rendezvous server and every browser and native client agree on. */
export const PUBLIC_MESH_POLICY: Readonly<{
  schema: 'reploid.public-mesh/v1'; publicRoomId: string; maxConnections: number; neighborTarget: number;
  sampleLimit: number; onDemandReserve: number; refreshMs: number; rotationMs: number;
}>;
/** Two successors and predecessors, two rotating long links, then nearer-first ring members up to the sample limit. */
export function publicNeighborSample(self: string, members: Iterable<string>, now?: number): string[];
