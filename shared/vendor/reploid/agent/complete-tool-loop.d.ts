import type {
  FailoverEvent,
  FailoverMessage,
  PeerExecutionContext,
  PeerExecutionOutcome,
  PreauthorizedFailoverResult,
  PreauthorizedFallbackPlan,
} from '../chat/preauthorized-failover.js';

export interface CompleteToolCall {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export type CompleteToolHandler = (
  args: Record<string, unknown>,
  context: { round: number; signal?: AbortSignal }
) => unknown | Promise<unknown>;

export interface ExecutedToolCall {
  readonly round: number;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly result: unknown;
  readonly executionCount: number;
}

export interface ToolAssistedTurnResult {
  readonly finalText: string;
  readonly toolCalls: readonly ExecutedToolCall[];
  readonly turns: readonly PreauthorizedFailoverResult[];
  readonly totalCharge: number;
  readonly chargeCount: number;
  readonly failovers: readonly FailoverEvent[];
}

export function extractCompleteToolCall(
  text: string,
  allowedTools?: Iterable<string> | null
): CompleteToolCall | null;

export function runToolAssistedTurn(options: {
  plan: PreauthorizedFallbackPlan;
  messages: FailoverMessage[];
  tools: Record<string, CompleteToolHandler>;
  executeOnPeer: (context: PeerExecutionContext) => Promise<PeerExecutionOutcome | string>;
  onDelta?: (chunk: string, meta: { peerId: string; attemptIndex: number; continuation: boolean }) => void;
  onFailover?: (event: FailoverEvent) => void;
  onToolExecution?: (execution: ExecutedToolCall) => void;
  maxToolRounds?: number;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<ToolAssistedTurnResult>;
