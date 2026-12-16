export declare const MODEL_REQUESTS_DRAFT_KEY: string;
export declare const MODEL_VOTES_DRAFT_KEY: string;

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

export type ModelsController = {
  readonly getSnapshot: () => ModelDirectorySnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
  readonly syncSlug: (slug: string | null) => void;
  readonly selectModel: (slug: string | null) => void;
  readonly askModel: (modelId: string, adapterId?: string | null) => Promise<void>;
  readonly shareModel: (modelId: string) => void;
  readonly toggleVote: (voteKey: string) => void;
  readonly submitRequest: (draft: ModelRequestDraftInput) => { readonly ok: boolean; readonly error?: string };
  readonly removeRequest: (repoKey: string) => void;
};

export function parseHuggingFaceModelUrl(raw: string): { readonly url: string; readonly repo: string; readonly repoKey: string };
export function projectModelDirectory(
  chatState: Record<string, unknown>,
  options?: {
    readonly selectedId?: string | null;
    readonly requests?: ReadonlyArray<Record<string, unknown>>;
    readonly votes?: ReadonlyArray<string>;
  },
): Omit<ModelDirectorySnapshot, 'formError' | 'chatError'>;
export function createModelsController(
  host: { readonly chat?: { readonly getState?: () => Record<string, unknown>; readonly subscribe?: (listener: () => void) => () => void; readonly select?: (threadId: null) => void | Promise<void> } },
  options?: {
    readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
    readonly initialSlug?: string | null;
    readonly onNavigateModel?: (slug: string | null) => void;
    readonly onOpenChat?: () => void;
    readonly onOpenComputers?: () => void;
  },
): ModelsController;
