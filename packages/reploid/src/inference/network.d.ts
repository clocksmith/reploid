import type { ResolvedConfig } from '../config/index.js';
import type { Inference } from './index.js';

export interface NetworkRoom { config: ResolvedConfig; roomId: string; token?: string | null }
export interface NetworkInference {
  readonly inference: Inference;
  /** Joins the network once. Every call of `inference` that needs the network joins it first. */
  connect(): Promise<void>;
  close(): Promise<void>;
}
/** The client API of a page that only asks other computers and never answers for them. */
export function openNetworkInference(options: {
  /** Asked at each connection; throws when this page may not connect. */
  room(): NetworkRoom | Promise<NetworkRoom>;
  /** Starts this page's instance id on the network. */
  name?: string;
  createMesh?: typeof import('../mesh/peer-generation.js').createPeerGenerationMesh;
  createTransport?: typeof import('../transport/room.js').createSwarmTransport;
}): NetworkInference;
