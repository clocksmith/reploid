import type { PartitionRoute } from '../contracts/partition.js';
import type { PartitionActivity } from '../contracts/partition-activity.js';
import type { PartitionGenerationRequest, PartitionTokenUsage } from '../mesh/partitions/partition-generation-request.js';
export { openCanonicalWorkspaceHistory } from './workspace-history.js';
import type { CanonicalWorkspaceHistory } from './workspace-history.js';
import type { CanonicalPublicationPort } from '../mesh/partitions/partition-canonical-execution.js';
import type { EntryPublicationRecord } from '../mesh/partitions/partition-entry-publication.js';
import type { OrderedPublicationPort } from '../contracts/partition-publication.js';
export { createConversationPublication } from './workspace-publication.js';
export { REMOTE_PERMISSION_SCHEMA, PERMISSION_KINDS, REMOTE_DISCLOSURES, remoteDisclosureKind, remotePermissionNeed, remotePermissionCovers,
  createRemotePermission, validateRemotePermission, validPermissionWording } from './remote-permission.js';
export { SEARCH_PERMISSION_KIND, SEARCH_RECIPIENTS_CHANGED, searchPermissionWording, createSearchPermission,
  validateSearchPermission } from './search-permission.js';
export { ANSWER_PROVENANCE_SCHEMA, SUPPLY_CLASSES, HOSTED_EXECUTION_REFUSED, UNRECOGNIZED_EXECUTION_REFUSED, supplyOf,
  classifyExecutionSupply, executionRefusal, retrievalSupply, attemptExecutionSupply, answerProvenance } from './supply-provenance.js';
export type { SupplyClass, SupplyLabel, ExecutionPlacement, SupplyParticipant, ExecutionSupply, RetrievalSupply, AnswerProvenance,
  HostedExecutionRecord } from './supply-provenance.js';
import type { AnswerProvenance } from './supply-provenance.js';
import type { RemotePermission, RemotePermissionNeed } from './remote-permission.js';
import type { SearchPermission } from './search-permission.js';
import type { RetrievalPorts, RetrievalRecord, RetrievalRequest, RetrievalRequestInput } from '../retrieval/index.js';
export type { RemotePermission, RemotePermissionNeed, PermissionWording, PermissionKind } from './remote-permission.js';
export type { SearchPermission } from './search-permission.js';
export type { TransactionalChatStore, PublicationReceipt } from './workspace-publication.js';
export interface ChatModel {
  id: string;
  name: string;
  identity: string;
  adapters?: Array<{ identity: string; [key: string]: unknown }>;
  [key: string]: unknown;
}
export interface ChatPolicy {
  maxThreads: number;
  maxThreadGrants: number;
  maxMessagesPerThread: number;
  maxMessageCharacters: number;
  maxResponseCharacters: number;
  maxConcurrentAttempts: number;
  attemptTimeoutMs: number;
  /** Deltas per history checkpoint; omitted older policies use the JSON default. Terminal paths always flush. */
  streamCheckpointDeltas?: number;
  maxQueuedRequests: number;
  maxRecordedAttempts: number;
  maxRequestsPerParticipant: number;
  maxOutputTokens: number;
  participantTokenBudget: number;
  budgetWindowMs: number;
}
export interface ChatMessage {
  /** Live whole-model preview beyond its latest durable history checkpoint. Never persisted as a marker. */
  durability?: 'checkpoint-pending';
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: string;
  attemptId?: string;
}
import type { ExecutionPolicy, ExecutionBinding } from './execution-policy.js';
export type { ExecutionPolicy, ExecutionBinding, ExecutionRoute, ExecutionRequirements, ExecutionErrorCode, ExecutionMetadata, ExecutionBackend, Protection, RouteKind, ExecutionRouteValue, Participants } from './execution-policy.js';
export interface ChatRequest {
  privacy?: ExecutionPolicy;
  /** Only an explicit retry after output exhaustion may opt in to a longer whole-model answer. */
  longAnswer?: true;
  generationRequest?:PartitionGenerationRequest;
  model: ChatModel;
  messages: Array<{ role: string; content: string }>;
  permissions: Record<string, unknown>;
  members: string[];
  /** The requester's opt-in to retrieval for this request. Executors never receive it; they receive the sources in messages. */
  retrieval?: RetrievalRequest & { route?: string; mode?: 'auto' | 'first' };
  /** Present only on a route whose host declared a tool-call transport (`toolCalling`): the tools offered on this model
   * turn and the choice asked of the model. Messages may then carry assistant `toolCalls` and `tool` results. */
  tools?: import('../agent/engine-contracts.js').ToolSchema[];
  toolChoice?: import('../agent/engine-contracts.js').ToolChoice | 'none';
}
/** The attempt's record of its tool call. `origin`: the model named the tool on its own turn, or the person's request
 * stood as the call (the route carries no tool turn, or the model's turn carried no usable call). `proposedQuery` is
 * recorded when a model proposes a query differing from the pinned one (which authorization refuses). */
export interface ChatToolCall {
  schema: 'reploid.chat-tool-call/v1'; name: string; choice: 'required' | 'auto'; origin: 'model' | 'request'; transport: string | null;
  proposedQuery: string | null; query: string; status: 'pending' | 'completed' | 'denied' | 'failed' | 'cancelled' | 'interrupted';
  /** Execution engine event types in order: bounded operational history, not verified evidence. */
  events: string[]; activity?: import('../agent/engine-contracts.js').ToolActivityEvent; execution?: { placement: string | null; peerId: string | null };
}
export interface ChatEnvelope { threadId: string; attemptId: string }
export interface ChatApproval extends ChatEnvelope {
  id: string; peerId: string; expiresAt: number; recipientIdentity?: string | null; reusable?: boolean;
  /** Optional bounded execution window beginning when first-use permission is granted. */
  executionTimeoutMs?: number;
  /** Set by the workspace when no stored remote permission covers this disclosure; nothing is sent meanwhile. */
  permissionNeed?: RemotePermissionNeed;
  [key: string]: unknown;
}
export interface ChatThreadGrant {
  policyId?: string; routeId?: string;
  id: string; meshId: string; threadId: string; recipientIdentity: string;
  modelId: string; modelIdentity: string; adapterIdentities: string[];
  sharingScope: string; disclosure: 'public' | 'partition-activations' | 'partition-activations-and-tokens' | 'ordered-partition-activations-and-tokens';
  planId?: string; participantA?: string; route?: PartitionRoute; requesterIdentity?: string; createdAt: number; revokedAt: number | null;
}
export interface ChatResult extends ChatEnvelope {
  modelId: string; modelIdentity: string; adapterIdentities: string[];
  content: string; usage?:PartitionTokenUsage; execution?: Record<string, unknown>;
  /** Calls read from a model turn that offered tools; ignored on any other turn. */
  toolCalls?: import('../agent/engine-contracts.js').ToolCall[];
  /** A tool turn that tried to call a tool in a form the transport could not read. */
  unusableToolCall?: boolean;
}
export type ChatActivityEvent = { kind: 'queued' | 'loading' | 'executing' | 'reconnecting' | 'preparing' | 'thinking' | 'writing' | 'completed' | 'failed' | 'cancelled' | 'interrupted'; elapsedMs: number };
export interface ChatAttempt {
  activityHistory?: ChatActivityEvent[];
  auxiliaryBindings?: import('./execution-policy.js').AuxiliaryBinding[]; privacyBinding?: ExecutionBinding;
  /** Text is authoritative only in requester-owned publication records (canonical or ordinary ordered). */
  publicationMode?: 'canonical' | 'whole-model';
  id: string;
  threadId: string;
  userMessageId: string;
  responseId: string;
  retryOf: string | null;
  status: string;
  createdAt: number;
  finishedAt: number | null;
  error: string | null;
  approval: ChatApproval | null;
  /** kind 'permission' cites the stored remote permission (permissionId). recipients are the verified executors this
   * attempt was dispatched to, in order: route stages, the split pair, or the one recipient. */
  authorization: { policyId?: string; routeId?: string; kind: 'once' | 'thread-grant' | 'permission'; grantId: string | null; permissionId?: string; peerId: string; recipientIdentity?: string | null;
    source?: 'send' | 'approval' | 'permission'; recipients?: string[]; expiresAt?: number; modelId?: string; modelIdentity?: string; adapterIdentities?: string[];
    participantA?: string; planId?: string; route?: PartitionRoute; requesterIdentity?: string; sharingScope?: string; disclosure?: string } | null;
  execution: Record<string, unknown> | null;
  request: ChatRequest;
  systemContext?: ChatSystemContext | null;
  /** Present when this attempt recovered synthesis from an earlier attempt's validated retrieval record without searching again. */
  recovery?: { schema: 'reploid.search-synthesis-recovery/v1'; kind: 'synthesis-from-sources'; sourceAttemptId: string; sourceContextDigest: string };
  /** Present when the request opted into retrieval: query, sources with provenance, failure and citation verification.
   * The sources were disclosed with the request's messages under `authorization`. */
  retrieval?: RetrievalRecord;
  /** Present with `retrieval`: the web_search call this answer's search ran as. */
  toolCall?: ChatToolCall;
  /** The per-answer search permission this attempt was sent under; its passages reached only the listed recipients. */
  searchPermission?: SearchPermission;
  /** Terminal attempts: execution supply (this attempt and its retry lineage) and retrieval supply, from execution and route records. */
  provenance?: AnswerProvenance;
}
export declare function canRetryLongAnswer(attempt?: Pick<ChatAttempt, 'status' | 'request' | 'execution' | 'error'>): boolean;
export declare function canRecoverSynthesis(attempt?: Pick<ChatAttempt, 'status' | 'retrieval' | 'toolCall' | 'execution' | 'responseId'> | null, messages?: ReadonlyArray<{ readonly id?: string; readonly content?: string }> | null): boolean;
export type { RetryableAttemptStatus, OutputLimitStopReason, IncompleteLimitStopReason } from './retry-policy.js';
export { RETRYABLE_ATTEMPT_STATUSES, OUTPUT_LIMIT_STOP_REASONS, INCOMPLETE_LIMIT_STOP_REASONS, isRetryableAttemptStatus,
  isOutputLimitStopReason, isIncompleteLimitStopReason, canRetryAttempt, attemptDisclosedRecipients,
  priorRetryDisclosureRecipients, retryChangesOperator } from './retry-policy.js';
export interface ChatThread {
  automaticModel?: boolean;
  id: string; model: ChatModel; purpose: string; title?: string; members: string[];
  privacy: ExecutionPolicy; executionSettingsReset?: true; permissions: Record<string, unknown>; grants: ChatThreadGrant[]; messages: ChatMessage[];
  attempts: ChatAttempt[]; closed: boolean; createdAt: number;
  systemContext?: ChatSystemContext | null;
  /** The computer every send of this conversation goes to, as the host's `computerPin` port decided it from the
   * attempts' evidence: this computer, one verified remote recipient, or none (cleared by a change of computer). */
  computerPin?: ChatComputerPin;
}
export interface ChatComputerPin { kind: 'local' | 'remote' | 'none'; recipient?: string; attemptId: string | null }
export interface ChatSystemContext { content: string; metadata: Record<string, unknown> }
export interface ChatState {
  schema: 'reploid.chat-workspace/v1'; meshId: string; participantId: string;
  threads: ChatThread[]; selectedId: string | null; runningIds: string[]; storageError: string | null;
  ephemeralExecutions?: Array<ChatEnvelope & {status:string;approval:ChatApproval|null;execution:Record<string,unknown>|null;activityHistory?:ChatActivityEvent[]}>;
  limits: { maxThreads: number; maxMessageCharacters: number };
}
export interface ChatControls {
  onActivity?(activity:ChatEnvelope & PartitionActivity):void|Promise<void>;
  onUsage?(usage:ChatEnvelope & PartitionTokenUsage):void|Promise<void>;
  onPhase?(envelope: ChatEnvelope & { phase: 'preparing' | 'thinking' | 'writing' }): void;
  publication?:CanonicalPublicationPort & OrderedPublicationPort;publisherEpoch?:string;onPublished?:(record:EntryPublicationRecord)=>Promise<void>;
  signal: AbortSignal;
  onDelta(envelope: ChatEnvelope & { text: string; sequence: number }): void;
  onState(envelope: ChatEnvelope & { status: string; execution?: Record<string, unknown> }): void;
  requestApproval(preview: ChatApproval): Promise<boolean>;
  authorizationExpiresAt?(): number | null;
  /** Set during synthesis recovery to pin placement before preparing or dispatching a new synthesis turn. */
  expectedPlacement?: string;
}
/** Live host authorization for this Send/Retry only. Never persisted or reused. */
export interface ChatSendOptions {
  select?: boolean;
  /** Receives the request as dispatched, retrieved sources included, with its retrieval record. */
  authorizeDisclosure?: ((input: { request: Omit<ChatRequest, 'retrieval'> & ChatEnvelope & { retrieval?: RetrievalRecord };
    preview: ChatApproval }) => boolean) | null;
  /** Opts this request into retrieval-backed answering; requires the workspace `retrieval` ports. `route` names one of `retrieval.routes`. */
  retrieval?: (RetrievalRequestInput & { route?: string; mode?: 'auto' | 'first' }) | null;
  /** Required by a search-answer route, for this answer only; refused anywhere else. */
  searchPermission?: SearchPermission | null;
  /** The verified recipients the conversation was sent to before. A send whose route names others is approved for
   * them individually: no standing permission carries it to another computer. */
  priorRecipients?: readonly string[] | null;
  /** The current offer of the conversation's own split (same model, adapters, plan, stages and layout), when the route it
   * was saved with is gone. This attempt and the conversation continue on it; earlier attempts keep theirs, and no
   * stored permission or grant covers it: it is approved for this attempt individually. Another split is refused. */
  partitionRoute?: ChatModel | null;
}
/** One retrieval route. A search-answer route needs a per-answer search permission and sends only the question and passages. */
export type ChatRetrievalRoute = RetrievalPorts & { permission?: 'search-answer'; provider: RetrievalPorts['provider'] & { searchProvider?: string } };
export interface ChatWorkspaceOptions {
  onListenerError?(error: unknown): unknown;
  meshId: string; participantId: string;
  /** Host-authenticated peer identity that execution binds into ordered requester disclosure; null until
   * authenticated. Defaults to participantId for hosts whose history participant is that peer. */
  requesterIdentity?: () => string | null;
  /** Standing remote contributor permissions. A null result at Send requires an individual review for that attempt. */
  remotePermissions?: (() => readonly RemotePermission[] | null) | null;
  prepareRemotePermission?: ((need: RemotePermissionNeed) => void) | null;
  /** The network (room) a remote request is sent on; permissions cover only the network they were granted on. Defaults to meshId. */
  networkId?: () => string;
  /** Search provider, optional passage extractor and support checker, or named routes of them. Without them, retrieval requests are refused. */
  retrieval?: RetrievalPorts | { routes: Record<string, ChatRetrievalRoute> } | null;
  /** The tool-call transport `execute` carries for this request's route ('text', 'native', ...), or null. With one, a
   * retrieval request asks the model first: `execute` receives `tools` and `toolChoice` on a turn with its own
   * attemptId (`<attempt>.tool`), may return `toolCalls`, and then receives the result as a `tool` message. A model
   * whose id starts with `inkling-2-` is told to reply with the word SEARCH, which the transport reads as that call. Without
   * one the person's request is the call and the sources travel in the question. Published answers carry no tool turn. */
  toolCalling?: ((request: ChatRequest) => string | null) | null;
  /** The host's own decision on each tool call, made when the call arrives. Only exactly `true` allows it. */
  authorizeTool?: ((call: { action: 'tool.execute'; name: string; args: Record<string, unknown>; threadId: string; attemptId: string;
    route: string; origin: 'model' | 'request'; searchPermission: SearchPermission | null; mode?: 'auto' | 'first' }) => boolean | Promise<boolean>) | null;
  store: { load(): unknown; save(state: unknown): void };
  execute(request: ChatRequest & ChatEnvelope & { meshId: string; participantId: string }, controls: ChatControls): Promise<ChatResult>;
  /** The conversation's computer pin after a change, decided from its attempts; null or undefined keeps the stored one. */
  computerPin?: ((thread: ChatThread) => ChatComputerPin | null | undefined) | null;
  policy?: ChatPolicy; now?: () => number; id?: () => string;
}
export interface ChatAttemptCompletion extends Promise<ChatAttempt> { readonly admitted?:Promise<void>; }
export interface ChatWorkspace {
  supportsAutomaticSearch(request: Pick<ChatRequest, 'model' | 'permissions' | 'privacy'>): boolean;
 authorizePublication(scope:{conversationId:string;writerEpoch:string;action:string;attempt: {attemptId:string;requesterId:string;
  schema?:string;threadId?:string;route?:PartitionRoute;stages?:readonly {participantId:string}[]} | null}):boolean;
  getState(): ChatState;
  subscribe(listener: (state: ChatState) => void): () => void;
  /** `getState`, frozen. A transactional history's conversations are shared with its saved records, not copied, so the cost does not grow with the history. Read only. */
  view(): Readonly<ChatState>;
  /** `subscribe` for observers that only read: each change delivers `view()`. */
  observe(listener: (state: Readonly<ChatState>) => void): () => void;
  /** Adds conversations from an export file; ids already present are skipped. Ordinary history only; grants are not restored. */
  importThreads(threads: unknown[], options?: { dryRun?: boolean }): { added: string[]; skipped: string[] };
  createThread(options: { model: ChatModel; automaticModel?: boolean; purpose?: string; members?: string[]; permissions?: Record<string, unknown>; privacy?: ExecutionPolicy | null; systemContext?: ChatSystemContext | null }): string;
  resolveAutomaticModel(threadId: string, model: ChatModel, systemContext: ChatSystemContext | null, options?: { keepAutomatic?: boolean }): void | Promise<void>;
  setExecutionLocation(threadId: string, location: 'auto' | 'local' | 'network'): void;
  setExecutionPrivacy(threadId: string, privacy: ExecutionPolicy): void | Promise<void>;
  setSystemContext(threadId: string, value: ChatSystemContext | null): void;
  select(threadId: string | null): void | Promise<void>;
  renameThread(threadId: string, title: string): void;
  closeThread(threadId: string): void;
  reopenThread(threadId: string): void;
  send(threadId: string, content: string, options?: ChatSendOptions): ChatAttemptCompletion;
  /** Retrieves again under the same limits, or recovers synthesis on the original validated source record when an
   * interrupted/failed attempt already completed search and emitted a visible partial answer on a verified recipient.
   * A changed query, changed route, `freshSearch: true`, and every search-answer retry require a fresh searchPermission. */
  retry(threadId: string, attemptId: string, options?: Pick<ChatSendOptions, 'authorizeDisclosure' | 'searchPermission' | 'partitionRoute'> & { retrievalQuery?: string | null; retrievalRoute?: string | null; freshSearch?: boolean; longAnswer?: boolean }): ChatAttemptCompletion;
  /** Decline cancels this attempt. With remotePermissions, a one-time approval must cover this exact verified preview. */
  approve(threadId: string, attemptId: string, previewId: string, accepted: boolean, options?: { remember?: boolean; once?: RemotePermission }): void;
  /** Continues waiting attempts a stored permission now covers; returns how many. */
  resumePermitted(): number;
  revokeGrant(threadId: string, grantId: string): void;
  cancel(threadId: string): Promise<unknown>;
  close(): Promise<void>;
}
export type TransactionalChatWorkspace = Omit<ChatWorkspace,'createThread'|'setExecutionLocation'|'setSystemContext'|'renameThread'|'closeThread'|'reopenThread'|'approve'|'revokeGrant'|'resumePermitted'> & {
 createThread(input:Parameters<ChatWorkspace['createThread']>[0]):Promise<string>;
 setExecutionLocation(...input:Parameters<ChatWorkspace['setExecutionLocation']>):Promise<void>;
 setSystemContext(...input:Parameters<ChatWorkspace['setSystemContext']>):Promise<void>;
 renameThread(...input:Parameters<ChatWorkspace['renameThread']>):Promise<void>;
 closeThread(...input:Parameters<ChatWorkspace['closeThread']>):Promise<void>;
 reopenThread(...input:Parameters<ChatWorkspace['reopenThread']>):Promise<void>;
 approve(...input:Parameters<ChatWorkspace['approve']>):void|Promise<void>;
 revokeGrant(...input:Parameters<ChatWorkspace['revokeGrant']>):void|Promise<void>;
 resumePermitted():Promise<number>;
};
export function createChatWorkspace(options:Omit<ChatWorkspaceOptions,'store'> & {store:CanonicalWorkspaceHistory}):TransactionalChatWorkspace;
export function createChatWorkspace(options:ChatWorkspaceOptions):ChatWorkspace;
export interface ScheduledChatRequest extends ChatRequest, ChatEnvelope {
  participantId: string; maxOutputTokens: number;
  model: ChatModel & { identity: string };
}
export interface ResidentChatSession {
  prepare?(controls: { signal: AbortSignal }): void | Promise<void>;
  reset(): void | Promise<void>;
  setAdapters(adapters: NonNullable<ChatModel['adapters']>, options: { signal?: AbortSignal }): void | Promise<void>;
  run(request: ScheduledChatRequest, controls: { signal: AbortSignal; onDelta(delta: string): void; onPhase?(phase: 'preparing' | 'thinking' | 'writing'): void }): Promise<unknown>;
  close(): void | Promise<void>;
}
export const CHAT_SCHEDULER_POLICY: Readonly<ChatPolicy>;
export function createChatScheduler(options: {
  open(model: ChatModel, controls: { signal: AbortSignal }): Promise<ResidentChatSession>;
  observe(observation: Record<string, unknown>): void | Promise<void>;
  policy?: ChatPolicy; now?: () => number;
}): {
  getState(): { queued: number; activeAttemptId: string | null; residentIdentity: string | null; closed: boolean;
    /** Retained device ownership; no replacement is admitted until cleanup succeeds. */
    cleanup: { status: 'pending' | 'failed'; modelIdentity: string | null; error: string | null } | null };
  schedule(request: ScheduledChatRequest, controls: {
    signal: AbortSignal; onDelta?(delta: string): void; onState?(status: string): void; onPhase?(phase: 'preparing' | 'thinking' | 'writing'): void;
  }): Promise<unknown>;
  prepare(model: ChatModel): Promise<void>;
  /** Retire only an idle owned resident; retain the scheduler for later requests. */
  unload(): Promise<void>;
  close(): Promise<void>;
};

export { EXECUTION_POLICY_SCHEMA, EXECUTION_BINDING_SCHEMA, createExecutionPolicy, validateExecutionPolicy, requestExecutionPolicy, assertAvailableExecutionPolicy, plaintextExecutionRoute, edgesExecutionRoute, tokenContextStages, EDGES_BACKEND, PROTECTIONS, ROUTE_KINDS, EXECUTION_ROUTES, PROTECTION_ROUTES, AUTO_ROUTES, requesterEdges, ATTESTED_UNAVAILABLE_REASON, validateExecutionRoute, bindExecutionRoute, sameExecutionBinding, EXECUTION_ERROR_CODES, executionError, EXECUTION_METADATA, EXECUTION_BACKENDS, executionBackend, compileExecutionRequirements, compileSecretSharedExecutionRequirements, SECRET_SHARED_PROTOCOL, SECRET_SHARED_COLLUSION, executionRequirementsFor, narrowsExecutionPolicy } from './execution-policy.js';

export { validateExecutionOffers, eligibleExecutionOffers } from './execution-offers.js';
export { SEND_INTENT_SCHEMA, SEND_INTENT_TTL_MS, SEND_INTENT_REFUSALS, sendIntentArtifact, validateSendIntent, createSendIntent,
  sendIntentPermits, sendIntentRefusal } from './send-intent.js';
export type { SendIntent, SendIntentArtifact, SendIntentSelection, SendIntentRefusal } from './send-intent.js';
export { PREAUTHORIZED_FALLBACK_SCHEMA, createPreauthorizedFallbackPlan, executeWithPreauthorizedFailover } from './preauthorized-failover.js';
export type { PreauthorizedFallbackPlan, FailoverMessage, PeerExecutionContext, PeerExecutionOutcome, FailoverAttemptRecord,
  FailoverEvent, PreauthorizedFailoverResult } from './preauthorized-failover.js';
