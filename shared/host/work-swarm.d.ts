/**
 * The network of a browser tab (openBrowserTab's `network`): the connection itself, for an app that shows computers,
 * sharing and earning. An app that only asks uses the client API instead (@reploid/core/inference). This interface is
 * the whole surface: tests/unit/browser-tab-network.test.js fails when work-swarm.js offers a member it does not name,
 * or this file names one work-swarm.js does not offer.
 */
type Signal = { readonly signal?: AbortSignal };
type ModelPin = { readonly id: string; readonly identity?: string; readonly [field: string]: unknown };
type PeerStates = readonly { readonly id: string; readonly name: string }[];

export interface BrowserTabPartitions {
  getModels(): readonly ModelPin[];
  requesterIdentity(): unknown | null;
  subscribe(listener: (models: readonly ModelPin[]) => void): () => void;
  generate(request: object, controls: object): Promise<unknown>;
}

export interface BrowserTabNetwork {
  // Connection
  getState(): Record<string, unknown>;
  connect(options?: { automatic?: boolean; roomId?: string | null }): Promise<void>;
  disconnect(options?: { automatic?: boolean }): unknown;
  needsBootstrapRecovery(): boolean;
  autoConnectEnabled(): boolean;
  getNetworkId(): string;
  getInviteUrl(): string;
  getWebNetwork(): unknown;
  getIntroductions(): unknown | null;
  allowIntroductions(allowed: boolean, options?: { persist?: boolean }): void;
  getOwnerPairingChannel(): object | null;
  exportReadiness(): object | null;
  close(): Promise<void>;
  // Computers
  verifyPeerIdentity(peerId: string, signal?: AbortSignal): Promise<unknown>;
  discoverProvider(modelIdentity: string, options?: Signal & { adapterIdentities?: readonly string[] }): Promise<unknown>;
  hasProvider(modelId: string, selection?: object): boolean;
  hasNamedProvider(modelId: string, selection?: object): Promise<boolean>;
  getTrainingPeers(): PeerStates;
  // Asking
  generate(messages: readonly object[], controls: object): Promise<unknown>;
  readonly partitions: BrowserTabPartitions;
  createPartitionNetwork(options: object): unknown;
  // Answering and sharing, as the person chose
  share(modelId: string, approved: boolean, adapters?: readonly unknown[], options?: object): Promise<unknown>;
  stop(options?: { preserveChoice?: boolean }): Promise<unknown>;
  pauseContribution(): Promise<unknown>;
  allowEarning(enabled: boolean): unknown;
  allowCachedCompute(enabled: boolean): unknown;
  allowCachedFiles(enabled: boolean): unknown;
  shareCachedModels(models: readonly ModelPin[]): Promise<unknown>;
  getFileState(): Record<string, unknown>;
  shareFiles(model: ModelPin, approved: boolean, controls?: object, options?: { automatic?: boolean }): Promise<unknown>;
  stopFiles(options?: { persist?: boolean }): Promise<unknown>;
  retainModelMetadata(model: ModelPin): Promise<boolean>;
  acquirePeerAdapter(file: { readonly hash: string; readonly hashAlgorithm: 'sha256'; readonly role: 'adapter'; readonly sizeBytes: number },
    controls?: Signal): Promise<{ bytes: Uint8Array; sourcePeerId: string }>;
  recommendWeightSupply(options: { storageCapBytes: number; deviceLimits?: object }): Promise<unknown>;
  approveWeightSupply(options: { offerId: string; storageCapBytes: number; modelIdentities?: readonly string[] }): Promise<unknown>;
  refreshWeightSupply(): Promise<unknown>;
  pauseWeightSupply(): Promise<unknown>;
  resumeWeightSupply(): Promise<unknown>;
  // Improvement candidates offered between computers
  allowCandidateOffers(allowed: boolean): unknown;
  sendCandidate(candidateId: string, recipient: string): Promise<unknown>;
  retryCandidate(transferId: string): Promise<unknown>;
  previewCandidate(transferId: string): Promise<unknown>;
  dismissCandidate(transferId: string): Promise<unknown>;
}

export const READINESS_RECORDS_KEY: string;
export const REQUESTER_INSTANCE_ID: string;
export function createWorkSwarm(options: { storage: Storage | null; [option: string]: unknown }): BrowserTabNetwork;
