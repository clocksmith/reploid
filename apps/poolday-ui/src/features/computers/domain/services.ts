/**
 * The Computers pane: the view records the host's decisions project (apps/poolday/host/decisions/computers.js)
 * and the commands the screens may call. The host owns pairing, accounts, discovery and contribution; these
 * records are its snapshot, never a stronger claim.
 */
export type Tone = 'ready' | 'pending' | 'unavailable' | 'error';
export type Fact = readonly [term: string, value: string];

/** Computers narrowed to those serving one model, from the Answer on sheet. */
export type ComputersFilter = { readonly providerIds: ReadonlyArray<string>; readonly label: string; readonly selectionId?: string };

export type FleetPairingView = {
  readonly state: string;
  readonly code: string;
  readonly command: string;
  readonly computer: string;
  readonly fingerprint: string;
  readonly status: string;
  readonly canConfirm: boolean;
  readonly confirmed: boolean;
};

export type ScopedReadView<T> = {
  readonly data: T | null;
  readonly error: string;
  readonly loading: boolean;
};

export type FleetAccountView =
  | { readonly available: false; readonly loading?: boolean }
  | {
      readonly available: true;
      readonly busy: boolean;
      readonly signedIn: boolean;
      readonly hasAccount: boolean;
      readonly verified?: boolean;
      readonly accountId?: string;
      readonly keyId?: string;
      readonly keyFingerprint?: string;
      readonly status: string;
      /** Available credits, and Held while something is held. Empty without an account. */
      readonly balance: ReadonlyArray<readonly [term: string, value: string]>;
      /** A new account needs an invite code. */
      readonly inviteRequired: boolean;
      /** Balance and starter credit, for Details. Empty without starter credit. */
      readonly balanceDetails: ReadonlyArray<readonly [term: string, value: string]>;
      readonly computers: ReadonlyArray<{ readonly id: string; readonly name: string; readonly status: string; readonly online?: boolean; readonly hasGrant?: boolean; readonly removable: boolean }>;
      /** Earn with this browser: whether the switch can be used, whether it is on, and one line while it is on. */
      readonly earning: { readonly available: boolean; readonly enabled: boolean; readonly status: string };
      readonly activityKey: string;
      readonly activity?: ScopedReadView<ReadonlyArray<CreditActivity>>;
      readonly error: string;
      readonly pairing: FleetPairingView | null;
    };

export type PrivateComputersView =
  | { readonly available: false }
  | {
      readonly available: true;
      readonly connected: boolean;
      readonly hasRequester: boolean;
      readonly requesterId?: string;
      readonly pending?: boolean;
      readonly status: string;
      readonly error: string;
      readonly activityKey: string;
      readonly account?: ScopedReadView<PrivateAccount>;
      readonly computers: ReadonlyArray<{ readonly id: string; readonly name: string; readonly status: string; readonly tone: Tone; readonly facts: ReadonlyArray<Fact> }>;
    };

export type PeerView = {
  readonly id: string;
  readonly rosterId?: string;
  readonly name: string;
  readonly status: string;
  readonly tone: Tone;
  readonly phase: string;
  readonly state: string;
  readonly model: string;
  /** A ready whole-model selection on this connection, as admitted by the chat catalog. */
  readonly chatSelectionId?: string | null;
  readonly hardware: string | null;
  readonly detail: string;
  readonly progress: { readonly value: number; readonly max: number } | null;
  readonly quiet: boolean;
  readonly folded?: boolean;
  readonly blocked: boolean;
  /** This page has an open connection a request could be sent on. */
  readonly reachable: boolean;
  /** For the selected model: 'eligible', the reason a request is not sent to this computer, or '' with no whole model selected. */
  readonly eligibility: string;
  /** Reachability and, in a list filtered to one model, readiness for that model. */
  readonly selection: ReadonlyArray<Fact>;
  readonly outputTokens?: { readonly consumed: string; readonly provided: string };
  /** What it offers, with readiness for each: compute, model files, both, or Nothing. */
  readonly offers: string;
  readonly sharingFiles: boolean;
  /** The verified signing identity, when there is one: names and blocks attach to it. */
  readonly identity: string;
  /** Every connection of this computer, the one that names it first (a computer may join as requester and contributor). */
  readonly members: ReadonlyArray<{ readonly id: string; readonly identity: string }>;
  readonly localName: string;
  readonly blockNote: string;
  readonly connection: ReadonlyArray<Fact>;
  readonly usage: ReadonlyArray<Fact>;
  readonly ids: ReadonlyArray<Fact>;
};

export type DeviceView = {
  /** What this computer answers with now and, separately, whose files it shares. */
  readonly summary: string;
  /** The models stored on this computer: an asset, not an offer. */
  readonly downloaded: string;
  readonly hasDownload: boolean;
  readonly localUnavailable: boolean;
  readonly active: boolean;
  readonly hasUsage: boolean;
  /** Why this browser cannot answer locally or why its stored model failed to load. */
  readonly unavailable: string;
  /** The defaults and how to opt out. */
  readonly disclosure: string;
  readonly localComputer: string;
  readonly supplied: string;
  readonly consumed: string;
  readonly usageScope: string;
  readonly usageError: string;
  readonly sharingSummary: string;
  readonly computeOn: boolean;
  readonly computeLabel: string;
  readonly graphics: string;
  readonly showChatLink: boolean;
  readonly computeDisabled: boolean;
  /** The file-sharing switch: the same state Settings shows. */
  readonly filesOn: boolean;
  readonly filesLabel: string;
  readonly filesDisabled: boolean;
  readonly automaticDownloads: boolean | null;
  /** What this computer offers, as the roster states it for other computers. */
  readonly offers: string;
  /** Something is on, so Pause all has an effect. */
  readonly pauseAll: boolean;
  readonly retryStop: boolean;
  readonly retryStopDisabled: boolean;
  readonly progress: string;
  readonly introductions: boolean;
  readonly limits: string;
};

export type ShareableModel = {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly disabled: boolean;
  readonly label: string;
};

export type ProductionView = {
  readonly attention: boolean;
  readonly error: string;
  readonly local: ReadonlyArray<string>;
  readonly work: string;
  readonly metrics: ReadonlyArray<Fact>;
  readonly progress: { readonly message: string; readonly value: number | null; readonly max: number | null } | null;
  readonly settlement: boolean;
  readonly setup: boolean;
  readonly changeModel: boolean;
  readonly models: ReadonlyArray<ShareableModel>;
  /** How the shared model is chosen: the automatic rule, a pick for this page, and what "Suggested" means. */
  readonly selectionNotes: ReadonlyArray<string>;
  readonly empty: string;
  readonly emptyTitle: string;
  readonly selection: string | null;
  readonly history: {
    readonly count: string;
    readonly status: string;
    readonly records: ReadonlyArray<{ readonly id: string; readonly model: string; readonly at: string; readonly tokens: string }>;
  };
};

export type DiagnosticView =
  | { readonly available: false }
  | {
      readonly available: true;
      readonly busy: boolean;
      readonly measuring: boolean;
      readonly canSave: boolean;
      readonly baselineStored: boolean;
      readonly error: string;
      readonly baseline: string;
      readonly hardware: string;
      readonly result: string;
    };

/** A storage cap the person may choose on Approve; `disabled` when it is smaller than the offer's download. */
export type StorageCapOption = { readonly bytes: number; readonly label: string; readonly disabled: boolean };

/**
 * Weight supply (the host's network.weightSupply, shared/host/weight-supply-host.js getState), shown only
 * behind the reploid.dev.weight-supply flag until the owner writes its copy. Null when the flag is off or before a
 * connection.
 */
export type WeightSupplyView = {
  /** The unapproved offer: what approving would download, or null. */
  readonly offer: { readonly offerId: string; readonly downloadBytes: number; readonly download: string; readonly pieces: number; readonly expiresAt: number } | null;
  /** The reason code when the last recommendation offered nothing, or null. */
  readonly noOffer: string | null;
  /** A recommendation was computed (an offer or a reason). */
  readonly recommended: boolean;
  readonly approval: { readonly storageCapBytes: number; readonly cap: string; readonly expiresAt: number } | null;
  readonly paused: boolean;
  readonly capOptions: ReadonlyArray<StorageCapOption>;
  /** The largest cap option: the upper bound sent when asking for a recommendation. */
  readonly queryCapBytes: number;
  readonly verifiedBytes: number;
  readonly verified: string;
  readonly served: string;
  /** Served-transfer records (reploid.weight-transfer/1): each piece this computer sent, to which consumer connection. */
  readonly transfers: ReadonlyArray<{ readonly id: string; readonly pieceId: string; readonly deliveredBytes: number; readonly delivered: string; readonly consumer: string }>;
  readonly servedTransfers: number;
  readonly acquisition: { readonly queuedPieces: number; readonly acquiringPieces: number; readonly failedPieces: number; readonly pending: string };
  readonly busy: boolean;
  readonly error: string;
};

export type ComputersView = {
  /**
   * The public network's switch. While `state` is "connected" the label states readiness ("Ready on 2 computers",
   * "No computers ready", "Finding computers…") and `statesReadiness` is true; the transport's state is in `state`.
   */
  readonly connection: { readonly on: boolean; readonly label: string; readonly detail: string; readonly privateScope: boolean;
    readonly state: 'connecting' | 'awaiting-introduction' | 'retrying' | 'connected' | 'interrupted' | 'disconnected'; readonly statesReadiness: boolean };
  readonly filterLabel: string;
  readonly readiness: string;
  /** The line the pane shows under the switch: `readiness` without what the switch's label already states. */
  readonly readinessDetail: string;
  readonly peers: ReadonlyArray<PeerView>;
  readonly localPeer?: PeerView;
  readonly empty: string;
  readonly quiet: { readonly show: string; readonly hide: string } | null;
  /** The pane's network line: a discovery or action error, the relay notice, or empty. */
  readonly message: string;
  readonly fleet: FleetAccountView;
  readonly privateComputers: PrivateComputersView;
  readonly ownerPairing: { readonly status: string; readonly paired: boolean; readonly busy: boolean; readonly error: string; readonly online?: boolean; readonly hostLabel?: string | null } | null;
  readonly circleInvites: boolean;
  readonly device: DeviceView;
  readonly production: ProductionView;
  readonly diagnostic: DiagnosticView;
  readonly specialized: boolean;
  readonly weightSupply: WeightSupplyView | null;
};

export type CreditActivity = { readonly key: string; readonly text: string; readonly at: string | null };

export type PrivateAccount = {
  /** The paying account's tiles, or null when the host did not report it. */
  readonly balance: ReadonlyArray<readonly [term: string, value: string]> | null;
  readonly balanceDetails: ReadonlyArray<readonly [term: string, value: string]>;
  readonly activity: ReadonlyArray<CreditActivity> | null;
  /** Every other enrolled account and its balance. */
  readonly others: ReadonlyArray<readonly [name: string, balance: string]>;
  readonly hasStatement: boolean;
};

export type GuestInvite = {
  readonly id: string;
  readonly state: string;
  readonly summary: string;
  readonly usage: string;
  readonly queued: string;
  readonly active: boolean;
};

export type InviteLimits = { readonly hours: number; readonly maxRequests: number; readonly maxOutputTokens: number };

export type PairingTarget = { readonly hostParticipantId: string; readonly code: string; readonly hostLabel?: string; readonly roomId?: string };

export type OperationModel = { readonly id: string; readonly label: string };
export type OperationView = { readonly phase: 'idle' | 'starting' | 'sharing' | 'stopping'; readonly status: string };

/** What the composition root supplies to the Computers screens. Every command resolves or rejects with the host's error. */
export type ComputersServices = {
  readonly technicalDetails?: { readonly getState: () => boolean; readonly subscribe: (listener: () => void) => () => void; };
  /** False when this page asks a Node server (`?server=`): it has no network to connect to or contribute through. Absent: true. */
  readonly peerNetwork?: boolean;
  /** Detaches from the host and stops the work these services started; the screens call it when they go away. */
  readonly dispose: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  /** One view per host notification; the same object until the next one, for a given filter. */
  readonly getView: () => ComputersView;
  readonly choices: Readonly<Record<'publicNetwork' | 'answerRequests' | 'shareModelFiles' | 'automaticDownloads' | 'helpPeersConnect' | 'blockedComputer', { readonly label: string; readonly help: string }>> & {
    readonly computerName: { readonly label: string; readonly help: string; readonly maximumLength: number };
  };
  readonly setFilter: (filter: ComputersFilter | null) => void;
  /** The selection the composer would send with; each public-network computer is judged against it. */
  readonly setSelectedModel: (selection: string | null) => void;
  readonly network: {
    readonly toggleConnection: () => Promise<unknown>;
    readonly copyInvite: () => Promise<void>;
    readonly setIntroductions: (on: boolean) => Promise<unknown>;
  };
  readonly device: {
    readonly checkGraphics?: () => Promise<unknown> | undefined;
    readonly setCompute: (on: boolean) => Promise<unknown>;
    /** Model files from this computer's cache, the same switch as Settings' Share model files. */
    readonly setFiles: (on: boolean) => Promise<unknown>;
    /** Automatically download a compatible model when no computer can answer. */
    readonly setAutomaticDownloads: (on: boolean) => Promise<unknown>;
    /** Turns both off. */
    readonly pauseAll: () => Promise<unknown>;
    readonly retryStop: () => Promise<unknown>;
    /** Cancels a download or stops a model being prepared for sharing. */
    readonly cancelPreparation: () => Promise<unknown>;
  };
  readonly fleet: {
    /** The account shows: read it, and keep it current until it no longer does. Nothing asks the account service before. */
    readonly setShown?: (shown: boolean) => void;
    readonly createAccount: (invite?: string) => Promise<unknown>;
    readonly previewKey: (raw: string) => Promise<{ readonly keyId: string; readonly fingerprint: string }>;
    readonly previewKeyFile: (file: File) => Promise<{ readonly raw: string; readonly keyId: string; readonly fingerprint: string }>;
    readonly exportKey: () => Promise<void>;
    readonly importKey: (raw: string, options?: { readonly expectedCurrentKeyId?: string | null; readonly allowOverwriteUnknown?: boolean }) => Promise<unknown>;
    readonly importKeyFile: (file: File, options?: { readonly expectedCurrentKeyId?: string | null; readonly allowOverwriteUnknown?: boolean }) => Promise<unknown>;
    readonly startPairing: () => Promise<unknown>;
    readonly confirmPairing: () => Promise<unknown>;
    readonly useThisComputer: () => Promise<unknown>;
    /** Enrolls this browser as a computer on the account the first time, then turns its credited answering on or off. */
    readonly earnWithThisBrowser: (enabled: boolean) => Promise<unknown>;
    readonly cancelPairing: () => Promise<unknown>;
    readonly closePairing: () => void;
    readonly revoke: (id: string) => Promise<unknown>;
    readonly activity: () => Promise<ReadonlyArray<CreditActivity>>;
    readonly setActivityOpen: (open: boolean) => void;
    readonly saveStatement: () => Promise<void>;
  };
  readonly owner: {
    readonly parseLink: (value: string) => PairingTarget | null;
    readonly pair: (target: PairingTarget, options?: { readonly signal?: AbortSignal }) => Promise<{ readonly hostLabel: string }>;
    readonly unpair: () => void;
    readonly transportPath: () => string | null;
    readonly connectionDetails: () => { readonly path: string | null; readonly introductions: string | null; readonly relayUnavailable: boolean };
    readonly testConnection: (path: DiagnosticPath, onProgress: (progress: DiagnosticProgress) => void) => Promise<DiagnosticResult>;
    readonly retryRelay: () => Promise<void>;
    /** The pairing link this page was opened with, if any. */
    readonly linkTarget: () => PairingTarget | null;
    readonly forgetLink: () => void;
  };
  readonly privateComputers: {
    readonly connect: (address: string, secret: string) => Promise<unknown>;
    readonly disconnect: () => Promise<unknown>;
    readonly account: () => Promise<PrivateAccount>;
    readonly setAccountOpen: (open: boolean) => void;
    readonly saveStatement: () => Promise<void>;
  };
  readonly invites: {
    readonly list: () => Promise<ReadonlyArray<GuestInvite>>;
    readonly issue: (limits: InviteLimits) => Promise<{ readonly id: string; readonly link: string }>;
    readonly revoke: (id: string) => Promise<string>;
    readonly copy: (link: string) => Promise<void>;
  };
  readonly preferences: {
    readonly rename: (peerId: string, name: string, identity: string) => Promise<unknown>;
    readonly setBlocked: (peerId: string, blocked: boolean, identity: string) => Promise<unknown>;
    readonly measure: () => Promise<unknown>;
    readonly cancel: () => void;
    readonly saveBaseline: () => Promise<unknown>;
    readonly clearBaseline: () => Promise<unknown>;
  };
  /** Weight supply's five session commands. Opening never connects; every command needs a connection. */
  readonly weightSupply: {
    /**
     * Asks for one recommendation (with the largest cap option as the upper bound) unless one is in flight, an
     * approval exists or an unexpired offer is shown. Refresh passes `force` to ask again.
     */
    readonly recommend: (options?: { readonly force?: boolean }) => Promise<unknown>;
    /** Approves the shown offer with the cap the person chose; the only place a cap is set. */
    readonly approve: (offerId: string, storageCapBytes: number) => Promise<unknown>;
    /** Under an approval: replace or add pieces within the cap. Without one: a new recommendation. */
    readonly refresh: () => Promise<unknown>;
    /** Pauses weight supply's serving and fetching; Answer requests is not touched. */
    readonly pause: () => Promise<unknown>;
    readonly resume: () => Promise<unknown>;
  };
  readonly operations: {
    readonly models: () => ReadonlyArray<OperationModel>;
    readonly limits: () => string;
    readonly getState: () => OperationView;
    readonly subscribe: (listener: () => void) => () => void;
    /** Offers the choice with the person's approval of it as given; the host refuses an unapproved offer. */
    readonly start: (selection: ({ readonly modelId: string } | { readonly file: File }) & { readonly approved: boolean }) => Promise<unknown>;
    readonly stop: () => Promise<unknown>;
  };
};
export type DiagnosticPath = 'direct' | 'relayed';
export type DiagnosticProgress = { readonly requestId: string; readonly stage: 'sent' | 'received'; readonly requestedPath: DiagnosticPath };
export type DiagnosticResult = {
  readonly requestId: string;
  readonly elapsedMs: number;
  readonly requestedPath: DiagnosticPath;
  readonly path: DiagnosticPath | null;
  readonly pathBefore: DiagnosticPath | null;
  readonly pathAfter: DiagnosticPath | null;
  readonly passed: boolean;
};
