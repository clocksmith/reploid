import type { Configuration, Profile } from '../config/index.js';
import type { Inference } from './index.js';

export interface NetworkRoom { signalingUrl: string; roomId: string; token?: string | null }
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
  /** The app's configuration profile, such as its connection servers. It cannot make the page answer for others. */
  profile?: Profile | null;
  /** Request limits, such as how long to wait for an answer. */
  mesh?: Partial<Configuration['mesh']>;
}): NetworkInference;
