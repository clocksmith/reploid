import type { ExecutionEventType, ToolActivityEvent, ToolCall, ToolRequest } from './engine-contracts.js';
import type { Json } from '../config/index.js';
export type ToolExecutionOutcome = (
  { status: 'completed'; value: unknown } | { status: 'denied' | 'failed'; error: unknown }
) & { duration: number; activityId: string };
export function createToolExecution(ports: {
  signal(): AbortSignal;
  invoke<T>(operation: () => T | Promise<T>): Promise<T>;
  delay(ms: number): Promise<void>;
  record(type: ExecutionEventType, data?: Record<string, Json>): void;
  onToolActivity?: (event: ToolActivityEvent) => void;
  aborted(): boolean;
}): { tool(request: ToolRequest): Promise<ToolExecutionOutcome>; skip(call: ToolCall, reason: string): void };
