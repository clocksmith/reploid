import type { DeviceQueueState } from './device-lane.js';
import type { AdapterCatalogModel, ModelAdapterSelection } from './model-adapter.js';
export interface ResidentModel extends AdapterCatalogModel { id: string; [key: string]: unknown }
export interface ResidentIdentity { modelIdentity: string; [key: string]: unknown }
export interface ResidentResult {
  completion?: { generatedTokenCount?: number }; timing?: { generatedTokenCount?: number }; [key: string]: unknown;
}
export interface ResidentGenerationControl {
  privacyBinding?: import('../chat/execution-policy.js').ExecutionBinding; privacy?: import('../chat/execution-policy.js').ExecutionPolicy; signal: AbortSignal; adapters?: ModelAdapterSelection[]; maxOutputTokens?: number; contextOwner?: string; contextId?: string;
  /** Canonical generation settings of the request, for the provider to apply. */
  settings?: import('../mesh/generation-settings.js').GenerationSettings;
  /** Called once with the provider's prompt token count, before its first token, when the provider tokenizes the prompt first. */
  onUsage?: (usage: { inputTokens: number }) => unknown;
  /** Called with typed generation phases observed by the runtime ('preparing', 'thinking', 'writing'). */
  onPhase?: (phase: 'preparing' | 'thinking' | 'writing') => unknown;
  /** Called with model thinking text as it becomes stable, separate from answer deltas. */
  onThinking?: (text: string) => unknown;
}
export interface ResidentProviderPort {
  getIdentity(): ResidentIdentity; getActiveAdapterIdentity?(): string | null; getHardware(): unknown; getContextCacheStats?(): unknown; isReady(): boolean;
  reset(): Promise<void>; prepareAdapters(adapters: ModelAdapterSelection[]): Promise<string[]>;
  generate(messages: unknown[], onUpdate: (addition: string) => unknown, control: ResidentGenerationControl): Promise<ResidentResult>;
  /** Mesh operations the session runs (mesh/operation-envelope.js); absent means generation only. */
  supportedOperations?(): import('../mesh/operation-envelope.js').MeshOperationName[];
  executeOperation?(request: ResidentOperationRequest): Promise<Record<string, unknown>>;
  close(): void;
}
export interface ResidentOperationRequest {
  operation: Exclude<import('../mesh/operation-envelope.js').MeshOperationName, 'generate'>;
  payload: Record<string, unknown>; signal: AbortSignal;
}
export interface ResidentExecutionState {
  phase: string; error: string | null; progress: unknown; completed: number;
  production: { outputTokens: number; missingTokenCounts: number }; modelId: string; modelIdentity: string | null;
  adapterIdentities: string[]; activeAdapterIdentity?: string | null; hardware: unknown; deviceQueue: DeviceQueueState; contextCache: unknown; ready: boolean;
}
export interface ResidentExecutionOptions {
  service: { close(scope: string): unknown }; model: ResidentModel; generation: Record<string, unknown>; maxOutcomeCharacters: number;
  scope?: string; onChange?: (state: ResidentExecutionState) => void;
  onComplete?: (receipt: { modelId: string; modelIdentity: string; outputTokens: number | null }) => void;
  resolveAdapter?: (selection: ModelAdapterSelection, options: { signal: AbortSignal }) => Promise<unknown>;
  resolveSource?: (model: ResidentModel, options: { signal: AbortSignal; onProgress(progress: unknown): void }) => Promise<unknown>;
  source?: unknown; loadOptions?: Record<string, unknown>;
  openProvider(options: { model: ResidentModel; service: ResidentExecutionOptions['service']; scope: string; signal: AbortSignal;
    generation: Record<string, unknown>; maxOutcomeCharacters: number; resolveAdapter?: ResidentExecutionOptions['resolveAdapter'];
    source?: unknown; loadOptions?: Record<string, unknown>; onProgress(progress: unknown): void }): Promise<ResidentProviderPort>;
  /** Host owns storage policy. Release only after scoped runtime cleanup succeeds. */
  acquireStorage(options: { signal: AbortSignal }): Promise<() => void | Promise<void>>;
}
export interface ResidentExecution {
  getState(): ResidentExecutionState; prepare(controls?: { signal?: AbortSignal }): Promise<ResidentExecutionState>;
  generate(messages: unknown[], onUpdate: (addition: string) => unknown, control: ResidentGenerationControl): Promise<ResidentResult>;
  supportedOperations(): import('../mesh/operation-envelope.js').MeshOperationName[];
  /** One non-generation mesh operation, serialized with generation on the same device. */
  executeOperation(request: ResidentOperationRequest): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
export function createResidentExecution(options: ResidentExecutionOptions): ResidentExecution;
