import type { Configuration, DeepReadonly, Json } from '../config/index.js';
export interface ToolCall { name: string; args?: Record<string, Json>; id?: string | null; after?: string[]; error?: unknown }
export interface ToolAuthorization { action: 'tool.execute'; name: string; args: Record<string, Json>; instanceId?: string }
export interface ToolExecutionControl { signal: AbortSignal; activityId?: string; attempt?: number }
export interface ToolRequest {
  retry?: { maxRetries: number; delayMs: number };
  call: ToolCall; policy: DeepReadonly<Configuration>; instanceId?: string;
  listToolNames?: () => string[];
  authorize?: (request: ToolAuthorization) => boolean | Promise<boolean>;
  execute(name: string, args: Record<string, Json>, control: ToolExecutionControl): unknown | Promise<unknown>;
}
export interface ProviderResponse { content?: string; raw?: string; toolCalls?: ToolCall[] }
export type ExecutionEventType = 'attempt.started' | 'attempt.settled' | 'attempt.cancelled'
  | 'provider.started' | 'provider.completed' | 'provider.failed' | 'provider.cancelled'
  | 'tool.started' | 'tool.completed' | 'tool.failed' | 'tool.denied' | 'tool.cancelled'
  | 'response.interpreted' | 'retry.scheduled' | 'retry.ready';
export interface ExecutionEvent { sequence: number; type: ExecutionEventType; [key: string]: Json }
export type ToolActivityPhase = 'requested' | 'running' | 'retrying' | 'returned' | 'denied' | 'failed' | 'cancelled' | 'skipped';
/** Local observation only. Never used to authorize, retry, or construct model messages. */
export interface ToolActivityEvent {
  activityId: string; sequence: number; phase: ToolActivityPhase; name: string;
  callId: string | null; attempt: number; duration: number | null;
  args: string | null; output: string | null;
}
/** A tool one host registered (tool-exchange.js). `authorize` must return exactly true to allow one call. */
export interface ToolDefinition<A extends Record<string, Json> = Record<string, Json>, V = unknown> {
  name: string; description?: string; parameters: Record<string, Json>;
  authorize(args: A, request: ToolAuthorization): boolean | Promise<boolean>;
  execute(args: A, control: ToolExecutionControl): V | Promise<V>;
  render?(value: V): string;
}
export interface ToolSchema { name: string; description: string; parameters: Record<string, Json> }
export interface ToolRegistry {
  names(): string[]; has(name: string): boolean; get(name: string): Required<ToolDefinition> | null; schemas(): ToolSchema[];
  policy: { tools: { allowed: readonly string[]; allowDynamic: false } };
}
export type ToolChoice = 'auto' | 'required' | { name: string };
/** One call → authorize → execute → return result. `content` is what the model reads. */
export interface ToolExchange {
  activityId: string; id: string | null; name: string; args: Record<string, Json>; status: 'completed' | 'denied' | 'failed';
  duration: number; content: string; value?: unknown; error?: string;
}
export interface ToolMessage { role: string; content: string; toolCalls?: ToolCall[]; name?: string; tool_call_id?: string }
export interface ToolTurnsRequest {
  registry: ToolRegistry; messages: ToolMessage[];
  generate(input: { messages: ToolMessage[]; tools: ToolSchema[]; choice: ToolChoice | 'none'; turn: number }): Promise<ProviderResponse>;
  parse?(text: string): ToolCall[];
  choice?: ToolChoice; maxToolTurns?: number; instanceId?: string;
  resolveCalls?(input: { calls: ToolCall[]; content: string; choice: ToolChoice | 'none'; turn: number }): ToolCall[] | Promise<ToolCall[]>;
  onExchange?(exchange: ToolExchange): void | Promise<void>;
  callId?(turn: number, index: number): string;
}
export interface ToolTurnsResult { content: string; response: ProviderResponse; messages: ToolMessage[]; exchanges: ToolExchange[]; turns: number }
