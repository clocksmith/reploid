export type ModelAvailabilityStatus = 'Ready' | 'Downloaded' | 'Preparing' | 'Queued' | 'Unavailable';
export type ModelTone = 'neutral' | 'ready' | 'pending' | 'unavailable' | 'error';

export type ModelAdapterSummary = {
  readonly id: string;
  readonly name: string;
  readonly identity: string;
  readonly purpose: string;
  readonly evaluationLabel: string;
  readonly hasReceipt: boolean;
};

export type ModelPageEntry = {
  readonly id: string;
  readonly name: string;
  readonly family: string;
  readonly identity: string;
  readonly quantization: string;
  readonly size: string;
  readonly runtime: string;
  readonly executionModes: string;
  readonly declaredContext: string;
  readonly availability: ModelAvailabilityStatus;
  readonly tone: ModelTone;
  readonly providerCount: number;
  readonly providers: ReadonlyArray<string>;
  readonly providerLabel: string;
  readonly localCached: boolean;
  readonly expectedLatency: string;
  readonly qualityEvidence: string;
  readonly disclosure: string;
  readonly adapters: ReadonlyArray<ModelAdapterSummary>;
  readonly voteKey: string;
  readonly voted: boolean;
  readonly href: string;
};

export type ModelRequestWillingness = 'serve' | 'pay' | 'either' | 'free-only';

export type ModelRequestDraftInput = {
  readonly url: string;
  readonly task: string;
  readonly alternative: string;
  readonly acceptableWait: string;
  readonly willingness: ModelRequestWillingness;
};

export type ModelRequestRecord = ModelRequestDraftInput & {
  readonly repo: string;
  readonly repoKey: string;
  readonly createdAt: string;
  readonly voteKey: string;
  readonly voted: boolean;
  readonly sharedDemand: false;
};

export type ModelDirectorySnapshot = {
  readonly models: ReadonlyArray<ModelPageEntry>;
  readonly selected: ModelPageEntry | null;
  readonly notFoundId: string | null;
  readonly requests: ReadonlyArray<ModelRequestRecord>;
  readonly formError: string;
  readonly chatError: string;
};

export type ModelsServices = {
  readonly technicalDetails?: { readonly getState: () => boolean; readonly subscribe: (listener: () => void) => () => void; };
  /** False when this page asks a Node server (`?server=`): sharing a model needs the network. Absent: true. */
  readonly peerNetwork?: boolean;
  readonly getSnapshot: () => ModelDirectorySnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
  readonly selectModel: (slug: string | null) => void;
  readonly askModel: (modelId: string, adapterId?: string | null) => void;
  readonly shareModel: (modelId: string) => void;
  readonly copyLink: (modelId: string) => Promise<boolean>;
  readonly toggleVote: (voteKey: string) => void;
  readonly submitRequest: (draft: ModelRequestDraftInput) => { readonly ok: boolean; readonly error?: string };
  readonly removeRequest: (repoKey: string) => void;
  readonly hrefForModel: (slug: string | null) => string;
};
