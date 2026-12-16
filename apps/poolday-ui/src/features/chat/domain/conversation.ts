/**
 * The conversation workspace as the screens see it: one snapshot of drafts, the "Answer on" choice, "Who can read
 * it", the queued Send, the reviewed download, threads and the transcript. The host's conversation controller
 * (apps/poolday/host/decisions/conversation-controller.js) produces it with the host's decisions; the screens render
 * it and call the commands below. Nothing here executes, admits or settles work.
 */
export type Availability = 'ready' | 'busy' | 'waiting' | 'unavailable';
export type GenerationPhase = 'preparing' | 'thinking' | 'writing';
export type NextAction = 'join' | 'cancel-download' | 'cancel-queued' | 'review-shared' | 'network-opt-in' | 'download-local' | 'retry';
/** The next actions that get a conversation answered again; after a failed turn that turn carries them. */
export type RecoveryAction = Extract<NextAction, 'review-shared' | 'network-opt-in' | 'download-local' | 'retry'>;
export type FocusTarget = 'composer' | 'answer-on' | 'sheet' | 'sheet-commit' | 'privacy' | 'download' | 'threads';
/** A destination the composer offers when the chosen one cannot answer. */
export type RouteAlternativeKey = 'device' | 'desktop' | 'contributors';
/** What the sheet's primary button does; empty when nothing on the sheet can fix the outcome. */
export type OutcomeAction = 'commit' | 'download' | 'use-contributors' | 'use-device' | 'use-available';
/** How data is processed (`execution.protection`). */
export type Protection = 'plaintext' | 'secret-sharing' | 'homomorphic' | 'attested';
/** Where it runs (`execution.route`), or let it choose. */
export type PrivacyRoute = 'local' | 'remote' | 'split' | 'split-local-edges' | 'auto';
export type PrivacyPreset = 'standard' | 'own-devices';

/** What Send does on one press: send now, hold for up to 30 s while computers are found, ask where to run, or nothing. */
export type SendMode = 'dispatch' | 'queue' | 'choose' | 'none';
/**
 * The one resolved Ask route the composer's placeholder, chip, disclosure, status, next action and Send read: where the
 * request goes (`desktop` is this computer's paired desktop, `invited` a host invite's computer), the name shown for it,
 * whether it is restricted to your own desktop, and whether it can go now.
 */
export type AskRoute = {
  readonly destination: 'device' | 'desktop' | 'invited' | 'contributors' | 'named';
  readonly computer: string;
  readonly restricted: boolean;
  readonly status: 'ready' | 'waiting' | 'queued' | 'blocked' | 'unavailable';
  readonly send: SendMode;
};

export type ComposerView = {
  readonly draft: string;
  readonly files: ReadonlyArray<{ readonly name: string; readonly size: number }>;
  readonly attachmentsPending: boolean;
  readonly attachmentHelp: boolean;
  readonly attachmentHelpText: string;
  readonly answerOnLabel: string;
  /** Distinct ready models for an empty conversation, null while discovery or another notice takes precedence. */
  readonly readyModelCount: number | null;
  readonly placeholder: string;
  readonly send: { readonly visible: boolean; readonly disabled: boolean; readonly mode: SendMode };
  readonly route: AskRoute;
  readonly stop: { readonly visible: boolean };
  readonly chip: {
    readonly visible: boolean;
    readonly caption: boolean;
    readonly findingFirst: boolean;
    readonly source: string;
    readonly name: string;
    /** The computer that will answer (or answered last), when exactly one is known; empty otherwise. */
    readonly computer?: string;
    readonly availability: Availability;
    readonly label: string;
    readonly activity: 'ready' | 'idle';
    readonly executionSource: string;
    /** The selection the composer would send with now. */
    readonly selectionId: string | null;
  };
  /** `exposure`: the prompt stays on this computer, or another computer can read it; the pill's icon follows it. */
  readonly privacy: { readonly label: string; readonly caption: string; readonly exposure: 'device' | 'readers'; readonly disabled: boolean };
  readonly status: { readonly text: string };
  readonly acquisition: { readonly text: string; readonly progress: { readonly value: number | null; readonly max: number | null } | null };
  readonly nextAction: NextAction | null;
  /** An optional recovery in Answer on, separate from the next action: the reviewed download to this computer. */
  readonly optionalAction: 'download-local' | null;
  /** "Ask another computer" for the draft while the conversation's pinned computer cannot take it (askAnotherComputer). */
  readonly alternative?: { readonly label: string } | null;
  readonly nextLabels: { readonly join: string; readonly reviewShared: string; readonly downloadLocal: string; readonly retry: string; readonly retryPending: boolean };
  readonly disclosure: string;
  readonly consent?: {
    readonly executor: string;
    readonly disclosure: string;
    readonly ceiling: string;
    readonly disconnect: string;
  } | null;
  readonly routeAlternatives: ReadonlyArray<{ readonly key: RouteAlternativeKey; readonly title: string; readonly reads: string }>;
  readonly executionSettingsReset: boolean;
  readonly startingPrompt: { readonly text: string; readonly texts: readonly string[]; readonly inert: boolean } | null;
  readonly error: string;
  readonly answerLimit: string;
  /** How much of the model's context Send would use now; null until counted. 'exact' was counted on this computer. */
  readonly context: {
    readonly text: string;
    readonly detail: string;
    readonly state: 'ok' | 'near' | 'over' | 'unknown';
    readonly basis: 'exact' | 'estimate' | 'unavailable';
    readonly percent: number | null;
    readonly replyTokens: number | null;
    readonly pending: boolean;
    readonly carryForward: boolean;
  } | null;
};

export type ModelRow = {
  readonly key: string;
  readonly value: string;
  readonly family?: string; readonly usageTier?: string | undefined;
  readonly readyNow?: boolean;
  /** One of the featured model families (shared/config/work-profile.json); listed first. */
  readonly featured?: boolean;
  readonly adapterOptions?: ReadonlyArray<{ readonly value: string; readonly title: string; readonly status: string }>;
  readonly title: string;
  readonly status: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly providers: { readonly count: number; readonly label: string } | null;
};

export type ModelSection = {
  readonly id: string;
  readonly label: string;
  readonly folded: boolean;
  readonly open: boolean;
  readonly empty: string;
  readonly rows: ReadonlyArray<ModelRow>;
};

export type ComputerChoice = 'local' | 'desktop' | 'network';

export type SheetView =
  | { readonly open: false }
  | {
      readonly open: true;
      readonly title: string;
      readonly computers: ReadonlyArray<{ readonly choice: ComputerChoice; readonly title: string; readonly status: string; readonly outputTokens?: { readonly consumed: string; readonly provided: string }; readonly checked: boolean; readonly disabled: boolean }>;
      readonly disclosure: string;
  readonly consent?: {
    readonly executor: string;
    readonly disclosure: string;
    readonly ceiling: string;
    readonly disconnect: string;
  } | null;
      readonly threadNote: boolean;
      /** A changed route, keyboard preview or explicit recovery still needs a named action. */
      readonly reviewChoice: boolean;
      readonly sections: ReadonlyArray<ModelSection>;
      readonly selectedKey: string | null;
      readonly outcome: { readonly issue: string; readonly action: OutcomeAction | ''; readonly label: string; readonly disabled: boolean };
      readonly facts: string;
      readonly localFit: string;
      readonly routes: ReadonlyArray<{ readonly selectionId: string; readonly type: string; readonly status: string }>;
      readonly adapterGuide: string;
      readonly adapter: { readonly title: string; readonly purpose: string; readonly evidence: string; readonly evidenceStatus: string; readonly availability: string; readonly identities: string } | null;
      readonly detailsOpen: boolean;
    };

export type PrivacyOption<T extends string = string> = { readonly value: T; readonly title: string; readonly status: string; readonly disabled: boolean };

/** "Who can read it?": the protection, where it runs and whether only your computers may run it, staged until Apply. */
export type PrivacyView = {
  readonly open: boolean;
  readonly editable: boolean;
  readonly error: string;
  /** Who can read the next message under the choice shown. */
  readonly answer: string;
  readonly applying: boolean;
  readonly protection: Protection | null;
  readonly route: PrivacyRoute | null;
  readonly ownDevices: boolean;
  readonly protections: ReadonlyArray<PrivacyOption<Protection>>;
  readonly routes: ReadonlyArray<PrivacyOption<PrivacyRoute>>;
  readonly deviceOnlyOption: PrivacyOption<'device-only'>;
  readonly ownDevicesOption: PrivacyOption<'own-devices'>;
  readonly canPairDesktop: boolean;
  /** How many computers can read a plaintext split, or the requester-edges line; empty otherwise. */
  readonly splitNote: string;
  readonly splitModelChoice?: boolean;
  readonly preset: PrivacyPreset;
  readonly note: string;
  readonly notes: Readonly<Record<PrivacyPreset, string>>;
};

export type DownloadView = {
  readonly open: boolean;
  readonly modelId: string | null;
  readonly choose: boolean;
  readonly title: string;
  readonly models: ReadonlyArray<{ readonly value: string; readonly title: string; readonly family?: string; readonly usageTier?: string | undefined;
    readonly adapterOptions?: ReadonlyArray<{ readonly value: string; readonly title: string }> }>;
  readonly explanation: string;
  readonly sharing: ReadonlyArray<{ readonly value: string; readonly title: string; readonly status: string; readonly disabled: boolean }>;
  readonly sharingValues: ReadonlyArray<string>;
  readonly size: string;
  readonly ready: boolean;
  readonly retry: boolean;
  readonly fit: string;
  readonly confirm: string;
};

export type ThreadRowView = {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly current: boolean;
  readonly monogram: string;
  readonly working: boolean;
  readonly unread: boolean;
  readonly attention: boolean;
  readonly time: string;
  readonly timestamp: number | null;
  /** The share of the model's advertised context the last answer used, when recorded. */
  readonly context: { readonly percent: number; readonly text: string } | null;
};

export type Measurement = { readonly metric: string; readonly icon: 'privacy' | 'exposed' | 'help' | 'activity' | 'tokens' | 'clock'; readonly text: string; readonly title: string | null };

export type MessageView = {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly attemptId: string | null;
  readonly content: string;
  readonly question: string | null;
  readonly documents: ReadonlyArray<{ readonly name: string; readonly passages: ReadonlyArray<{ readonly id: string; readonly anchor: string; readonly text: string }> }> | null;
  readonly markdownTargets: ReadonlyArray<readonly [string, string]>;
  readonly authorStatus: string;
  readonly systemText: string;
  readonly systemOnly: boolean;
  /** The system line is a plain sentence (an interrupted reply), shown without the "System" label. */
  readonly systemPlain?: boolean;
  readonly measurements: ReadonlyArray<Measurement> | null;
  readonly activity: {
    readonly active: boolean;
    readonly stopDisabled: boolean;
    readonly phase?: GenerationPhase | null;
    readonly summary: string;
    readonly label: string;
    readonly title: string;
    readonly icon: 'search' | 'device' | 'peers' | 'activity' | null;
    readonly count: number | null;
    readonly readable: string;
    readonly activeText: string;
    readonly history?: ReadonlyArray<{ readonly text: string; readonly elapsedMs: number }>;
    readonly durationMs?: number | null;
    /** A settled answer's receipt and measurements, listed inside Activity. */
    readonly details?: ReadonlyArray<string>;
  } | null;
  readonly toolActivity?: { readonly id: string; readonly summary: string; readonly reused: boolean } | null;
  /** The model's thinking for this answer, when it sent any; never part of `content`. */
  readonly thinking?: { readonly text: string; readonly streaming: boolean; readonly since: number | null; readonly durationMs: number | null } | null;
  readonly previousAttempts: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<{ readonly number: number; readonly title: string; readonly url: string; readonly anchor: string }>;
  readonly retry: { readonly attemptId: string; readonly disabled: boolean; readonly longAnswer?: true } | null;
  /**
   * On the turn whose Retry cannot run now: why the conversation cannot be answered (`note`) and the way on
   * (`action`, with its label; "network-opt-in" uses the screen's own label). The composer then repeats neither.
   */
  readonly recovery?: { readonly note: string; readonly action: { readonly kind: RecoveryAction; readonly label: string; readonly pending: boolean } | null;
    /** An explicit retry on another computer, offered only when the one this reply was sent to is offline. */
    readonly alternative?: { readonly attemptId: string; readonly label: string } | null;
    /** Opens a different model's options without sending anything. */
    readonly reviewModelLabel?: string } | null;
  readonly copy: boolean;
  readonly creditSummary?: string | null;
  readonly error: string | null;
};

export type ConversationSnapshot = {
  readonly selectedId: string | null;
  readonly threadClosed: boolean;
  readonly busy: boolean;
  readonly hasMessages: boolean;
  readonly composer: ComposerView;
  readonly sheet: SheetView;
  readonly privacy: PrivacyView;
  readonly rename: { readonly open: boolean; readonly id: string | null; readonly value: string };
  readonly download: DownloadView | null;
  readonly remotePermission: {
    readonly key: string;
    readonly title: string;
    readonly what: string;
    readonly recipient: string;
    readonly executorName?: string;
    readonly costCap?: string;
    readonly disconnectNote?: string;
    readonly failoverNote?: string;
  } | null;
  readonly threads: { readonly archived: boolean; readonly items: ReadonlyArray<ThreadRowView>; readonly empty: string };
  readonly messages: ReadonlyArray<MessageView>;
  readonly canExport: boolean;
  /** The context prompt a new thread starts with, when the person changed it before sending. */
  readonly draftContext: { readonly enabled: boolean; readonly maxWords: number } | null;
  readonly carryForward:
    | { readonly open: false }
    | { readonly open: true; readonly canApply: boolean; readonly draft: string; readonly items: ReadonlyArray<{ readonly id: string; readonly role: string; readonly text: string; readonly checked: boolean }> };
  readonly focus: { readonly target: FocusTarget | null; readonly seq: number };
};

/** The commands the screens call; each changes staged state or asks the host session. */
export type ConversationCommands = {
  readonly setDraft: (text: string) => void;
  readonly useStartingPrompt: (text: string) => void;
  readonly attach: (files: ReadonlyArray<File>) => void;
  readonly showAttachmentHelp: () => void;
  readonly removeFile: (index: number) => void;
  readonly send: () => void;
  /** Sends the draft to another computer than the conversation's offline one, approved for that computer first. */
  readonly askAnotherComputer: () => void;
  readonly stop: () => void;
  readonly cancelQueuedSend: () => void;
  readonly retryConnection: () => void;
  readonly openCarryForward: () => void;
  readonly setCarrySelection: (ids: ReadonlyArray<string>) => void;
  readonly closeCarryForward: () => void;
  readonly applyCarryForward: (reviewedText?: string) => void;
  readonly cancelDownload: () => void;
  readonly downloadLocal: () => void;
  readonly reviewSharedModel: () => void;
  readonly reviewNetworkExecution: () => void;
  readonly takeRouteAlternative: (key: RouteAlternativeKey) => void;
  readonly joinHost: () => void;
  readonly openSheet: () => void;
  readonly chatWithModel: (selectionId: string) => void;
  readonly closeSheet: () => void;
  readonly setSheetDetails: (open: boolean) => void;
  readonly pickComputer: (choice: ComputerChoice) => void;
  readonly pickModel: (key: string, input?: { readonly browsing: boolean }) => void;
  readonly commitSheet: () => void;
  readonly runSheetAction: () => void;
  readonly modelProviders: (key: string) => { readonly providerIds: ReadonlyArray<string>; readonly label: string } | null;
  readonly openPrivacy: () => void;
  readonly pickProtection: (value: Protection) => void;
  readonly pickRoute: (value: PrivacyRoute) => void;
  readonly setDeviceOnly: (on: boolean) => void;
  readonly setOwnDevices: (on: boolean) => void;
  readonly closePrivacy: () => void;
  readonly applyPrivacy: () => void;
  readonly selectDownloadModel: (modelId: string) => void;
  readonly setDownloadSharing: (values: ReadonlyArray<string>) => void;
  readonly retryDownloadCheck: () => void;
  readonly closeDownload: () => void;
  readonly confirmDownload: () => void;
  readonly newThread: () => void;
  readonly askPairedDesktop: () => void;
  readonly selectThread: (id: string) => void;
  readonly showArchived: (archived: boolean) => void;
  readonly archiveThread: (id: string) => void;
  readonly openRename: (id: string) => void;
  readonly setRenameValue: (value: string) => void;
  readonly closeRename: () => void;
  readonly saveRename: () => void;
  readonly retryAttempt: (attemptId: string, options?: { readonly longAnswer?: boolean; readonly anyComputer?: boolean }) => void;
  readonly copyMessage: (messageId: string) => Promise<void>;
  readonly copyText: (text: string) => Promise<void>;
  readonly copyError: (attemptId: string) => Promise<void>;
  readonly exportConversation: () => string;
  readonly allowRemote: (key: string) => void;
  readonly declineRemote: (key: string) => void;
  readonly clearError: () => void;
  readonly startSharing: (modelId: string | null) => void;
  readonly setDraftContext: (selection: { readonly enabled: boolean; readonly maxWords: number }) => void;
};

export type ConversationPort = ConversationCommands & {
  readonly getSnapshot: () => ConversationSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
};
