import type { ReploidDopplerRuntimeService } from '../infrastructure/doppler-runtime-service.js';
import type { JsonValue, PackOperationRegistry } from './pack-operation-adapters.js';
import type { PackOperationEvent, PackOperationResult } from './pack-operation.js';
import type { PackPeerIdentity, PackPeerJobBody, SignedPackPeerMessage, createPackPeerJob } from './peer-pack-job.js';
import type { CurrentPackJobPolicy } from './peer-pack-job-policy.js';
export interface PackPeerBus {
  send(message: SignedPackPeerMessage<unknown>): Promise<void>;
  subscribe(listener: (message: SignedPackPeerMessage<unknown>) => void): () => void;
  /** A bus that carries several requesters names the one whose connection ended in `requesterId`; without it, its only one did. */
  onDisconnect?(listener: (reason?: string, detail?: { readonly requesterId?: string }) => void): () => void;
}
export interface PackPeerRunCallbacks {
  readonly signal?: AbortSignal | null;
  readonly onPartial?: ((event: PackOperationEvent) => void | Promise<void>) | null;
  /** Each verified signed update, in order, before the attempt goes on. */
  readonly onUpdate?: ((update: { index: number; hash: string; status: string }) => void | Promise<void>) | null;
}
export type PackPeerRunInput = Omit<Parameters<typeof createPackPeerJob>[0], 'identity' | 'registry' | 'policy'>
  & PackPeerRunCallbacks & { readonly reference: JsonValue };
export interface PackPeerJobResult {
  readonly job: SignedPackPeerMessage<PackPeerJobBody>;
  readonly execution: PackOperationResult;
  readonly assessment: Readonly<Record<string, JsonValue>>;
  readonly acceptance: SignedPackPeerMessage;
  readonly updates: readonly SignedPackPeerMessage[];
  readonly accounting: { readonly deliveries: number; readonly sentBytes: number; readonly receivedBytes: number };
}
export interface PackPeerRequester {
  run(input: PackPeerRunInput): Promise<PackPeerJobResult>;
  runPrepared(input: PackPeerRunCallbacks & { job: SignedPackPeerMessage<PackPeerJobBody>; reference: JsonValue }): Promise<PackPeerJobResult>;
  cancel(): void;
  /** Stops listening to the current attempt without withdrawing it. */
  detach(): void;
  /** Sends only the signed cancellation of a job this requester signed, and resolves with the provider's signed ending. */
  withdraw(input: PackPeerRunCallbacks & { job: SignedPackPeerMessage<PackPeerJobBody>; reference?: JsonValue | null;
    /** The hashes of the signed updates this host already kept for the job, in order. */
    updates?: readonly string[] })
    : Promise<{ readonly status: 'cancelled'; readonly job: SignedPackPeerMessage<PackPeerJobBody>; readonly update: SignedPackPeerMessage;
      readonly updates: readonly SignedPackPeerMessage[] } | (PackPeerJobResult & { readonly status: 'completed' })>;
  getState(): { closed: boolean; active: boolean; deliveries: number };
  close(): void;
}
export interface PackPeerRequesterOptions {
  runtimeService?: ReploidDopplerRuntimeService;
  readonly identity: PackPeerIdentity;
  readonly bus: PackPeerBus;
  readonly models: readonly Readonly<Record<string, JsonValue>>[];
  readonly registry?: PackOperationRegistry;
  readonly policy?: CurrentPackJobPolicy;
  readonly maxDeliveries?: number;
  readonly retryMs?: number;
  readonly onError?: (error: Error) => void;
}
export function createPackPeerRequester(options: PackPeerRequesterOptions): PackPeerRequester;
