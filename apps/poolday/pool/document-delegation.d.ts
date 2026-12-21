import type { DocumentSearchState, DocumentModels, DocumentSearchResult, DocumentCorpus } from './document-search.js';
import type { LocalPackExecutor } from '../../../shared/pool/local-pack-executor.js';
import type { PackPeerLimits, PackProviderAdvertBody, SignedPackPeerMessage } from '../../../shared/pool/peer-pack-job.js';
import type { WorkRequirements } from '../../../shared/pool/peer-capabilities.js';
import type { JsonValue } from '../../../shared/pool/pack-operation-adapters.js';
import type { PackPeerModel } from '../../../shared/pool/peer-pack-job.js';
import type { PackPeerJobResult } from './peer-pack-requester.js';
import type { runPeerOperationJob } from '../../../shared/pool/peer-room.js';
export interface DocumentOperationNetwork {
  describe(options: { model: PackPeerModel }): Promise<{ readonly adverts: readonly SignedPackPeerMessage<PackProviderAdvertBody>[]; readonly resources: WorkRequirements['resources']; readonly limits: PackPeerLimits }>;
  run(options: Pick<Parameters<typeof runPeerOperationJob>[0], 'request' | 'providerAdverts' | 'signal'>): Promise<PackPeerJobResult>;
}
export interface DocumentDelegationPreview {
  readonly taskClass: DocumentTaskClass;
  readonly id: string; readonly text: string; readonly providerId: string; readonly modelId: string;
  readonly bytes: number; readonly expiresAt: number;
}
export interface DocumentAssistantState extends DocumentSearchState {
  delegation: { available: boolean; taskClass: DocumentTaskClass; preview: DocumentDelegationPreview | null; phase: string };
}
export type DocumentTaskClass = 'local-only' | 'derived-remote' | 'public-remote';
export interface DelegatedDocumentResult extends DocumentSearchResult {
  execution: 'local-and-approved-peer'; remoteExecution: PackPeerJobResult; disclosure: DocumentDelegationPreview;
}
export function createDocumentAssistant(options: { executor: LocalPackExecutor; network?: DocumentOperationNetwork | null;
  onChange?: (state: DocumentAssistantState) => void; policy?: object; jobPolicy?: object; registry?: object }): {
    getState(): DocumentAssistantState;
    setTaskClass(value: DocumentTaskClass): void;
    configure(settings: DocumentModels): void;
    setDocuments(documents: readonly { name: string; text: string }[]): Promise<DocumentCorpus>;
    search(options: { query: string; topK?: number; rerank?: boolean; generateAnswer?: boolean }): Promise<DocumentSearchResult>;
    connectNetwork(network: DocumentOperationNetwork): void;
    prepareDelegation(input: { task: string }): Promise<DocumentDelegationPreview>;
    approveDelegation(input: { previewId: string; text: string; publicInput: boolean }): Promise<DelegatedDocumentResult>;
    withdrawDelegation(): void;
    cancel(): void;
    clear(): void;
    close(): Promise<void>;
  };
