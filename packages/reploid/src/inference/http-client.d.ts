import type { Inference } from './index.js';
export declare const INFERENCE_HTTP_PATH: '/v1/reploid/inference';
export interface InferenceClientOptions {
  /** The Node server's address, for example `https://127.0.0.1:8787`. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer …`. */
  token?: string | null;
  fetch?: typeof globalThis.fetch;
  /** Waits before each attempt to rejoin after a lost connection; when they are used up, the run's events and result end with an error. */
  retryMs?: readonly number[];
}
/** The inference API of a Node server over HTTP. `context` is a host's own value and is never sent. */
export declare function createInferenceClient(options: InferenceClientOptions): Inference;
