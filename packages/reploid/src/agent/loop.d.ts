import type { Json } from '../config/index.js';
import type {
  ExecutionEvent, ProviderResponse, ToolActivityEvent, ToolCall, ToolDefinition, ToolExchange, ToolMessage, ToolRegistry, ToolRequest
} from './engine-contracts.js';

export type { ExecutionEvent, ProviderResponse, ToolActivityEvent, ToolCall, ToolDefinition, ToolExchange, ToolMessage, ToolRegistry, ToolRequest };

export const TURN_NEXT: 'next';
export const TURN_STOP: 'stop';
export const TURN_RETURN: 'return';

/** Execution authority for one host: it alone invokes providers and tools, schedules retries and records events. */
export interface ExecutionEngine {
  invoke<T>(operation: () => T | Promise<T>): Promise<T>;
  delay(delayMs: number): Promise<void>;
  provider<T>(operation: () => T | Promise<T>): Promise<T>;
  generate<M, R>(options: {
    candidates: readonly M[]; request: (model: M) => Promise<R>;
    onFailure?: (error: unknown, model: M, index: number, retrying: boolean) => void;
    onSuccess?: (model: M, index: number) => void;
  }): Promise<{ response: R; model: M }>;
  tool(request: ToolRequest): Promise<unknown>;
  skipTool(call: ToolCall, reason?: unknown): void;
  batch<C, R>(options: {
    groups: { mode: string; calls: C[] }[]; execute: (call: C) => Promise<R>;
    failed?: (result: R) => boolean; stopOnFailure?: boolean; skipped?: (call: C, failedCall: C) => R;
    next?: (result: R) => C[]; maxFollowups?: number;
    before?: (group: { mode: string; calls: C[] }, index: number) => void;
    after?: (results: R[], group: { mode: string; calls: C[] }) => void;
  }): Promise<R[]>;
  interpret(response: ProviderResponse, parse: (text: string) => ToolCall[]): { content: string; calls: ToolCall[] };
  start<T>(operation: (signal: AbortSignal) => Promise<T>, control?: { timeoutMs?: number; onTimeout?: () => void }): Promise<T>;
  turns(strategy: { canContinue: () => boolean; turn: () => Promise<string | void> }): Promise<unknown>;
  scheduleRetry(delayMs: number, resume: () => void): void;
  cancelRetry(): void;
  readonly retryPending: boolean;
  cancel(reason?: Error): void;
  settle(): Promise<void>;
  checkpoint<T extends Json>(state: T): T;
  getEvents(): ExecutionEvent[];
  close(): Promise<void>;
}

export function createExecutionEngine(options?: {
  onEvent?: (event: ExecutionEvent) => void;
  onToolActivity?: (event: ToolActivityEvent) => void;
}): ExecutionEngine;

/** The tools one host registered; `authorize` must return exactly true to allow one call. */
export function createToolRegistry(definitions: ReadonlyArray<ToolDefinition>): ToolRegistry;
export function normalizeToolCall(value: unknown, fallbackId?: string): ToolCall;
/** One call through authorize and execute; the exchange's `content` is what the model reads. */
export function exchangeTool(engine: ExecutionEngine, registry: ToolRegistry, call: ToolCall,
  options?: { instanceId?: string; retry?: { maxRetries: number; delayMs: number } }): Promise<ToolExchange>;
export function toolResultMessage(exchange: ToolExchange): ToolMessage;

export function isRetryableToolError(error: unknown): boolean;
export const TRANSIENT_PROVIDER_STATUSES: ReadonlySet<number>;
export function getProviderErrorStatus(input: unknown): number | null;
export function getProviderRetryAfterMs(input: unknown, now?: number): number | null;
