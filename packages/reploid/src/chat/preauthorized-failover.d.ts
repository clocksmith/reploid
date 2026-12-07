export const PREAUTHORIZED_FALLBACK_SCHEMA = 'reploid.preauthorized-fallback-plan/v1';

export interface PreauthorizedFallbackPlan {
  readonly schema: typeof PREAUTHORIZED_FALLBACK_SCHEMA;
  readonly peers: readonly string[];
  readonly maxCredits: number;
  readonly modelIdentity: string;
  readonly scope: string;
}

export interface FailoverMessage {
  role: string;
  content: string;
  name?: string;
}

export interface PeerExecutionContext {
  peerId: string;
  attemptIndex: number;
  messages: FailoverMessage[];
  prefix: string;
  continuation: boolean;
  maxCredits: number;
  modelIdentity: string;
  scope: string;
  onDelta(chunk: string): void;
  signal?: AbortSignal;
}

export interface PeerExecutionOutcome {
  text?: string;
  content?: string;
  charge?: number;
  outputTokens?: number;
  receipt?: unknown;
}

export interface FailoverAttemptRecord {
  readonly peerId: string;
  readonly attemptIndex: number;
  readonly status: 'completed' | 'failed';
  readonly charge: number;
  readonly prefixLength: number;
  readonly replacementPrefillMs?: number | null;
  readonly error?: string;
}

export interface FailoverEvent {
  readonly fromPeerId: string;
  readonly toPeerId: string;
  readonly attemptIndex: number;
  readonly prefixLength: number;
  readonly reason: string;
}

export interface PreauthorizedFailoverResult {
  readonly text: string;
  readonly completedByPeerId: string;
  readonly attempts: readonly FailoverAttemptRecord[];
  readonly failovers: readonly FailoverEvent[];
  readonly totalCharge: number;
  readonly chargeCount: number;
  readonly replacementPrefillMs: number | null;
  readonly receipt: unknown;
}

export function createPreauthorizedFallbackPlan(options: {
  peers: readonly string[];
  maxCredits: number;
  modelIdentity: string;
  scope?: string;
}): PreauthorizedFallbackPlan;

export function executeWithPreauthorizedFailover(options: {
  plan: PreauthorizedFallbackPlan;
  messages: FailoverMessage[];
  executeOnPeer: (context: PeerExecutionContext) => Promise<PeerExecutionOutcome | string>;
  onDelta?: (chunk: string, meta: { peerId: string; attemptIndex: number; continuation: boolean }) => void;
  onFailover?: (event: FailoverEvent) => void;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<PreauthorizedFailoverResult>;
