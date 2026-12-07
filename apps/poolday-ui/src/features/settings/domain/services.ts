/**
 * What the composition root supplies to Settings. The host (apps/poolday/host) stores preferences, holds downloads,
 * runs the credits account and enforces permissions; these ports read its records and ask it to act. Every visible
 * line is the host's own wording, projected in infrastructure.
 */

/** A subscription to a value the host owns. `getState` returns the same object until the next notification. */
export type Store<T> = {
  readonly getState: () => T;
  readonly subscribe: (listener: () => void) => () => void;
};

/** This browser's appearance, owned by the shell and passed in by the composition root. */
export type Appearance = 'system' | 'light' | 'dark';
export type AppearancePort = {
  readonly choices: ReadonlyArray<Appearance>;
  readonly getChoice: () => Appearance;
  readonly setChoice: (choice: Appearance) => void;
  readonly subscribe: (listener: () => void) => () => void;
};

/** "When several computers can answer": the options, why they are off, and the fix that opens Network answers. */
export type RoutePreferenceView = {
  readonly supported: boolean;
  readonly reason: string;
  readonly fix: { readonly label: string } | null;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string; readonly checked: boolean; readonly disabled: boolean }>;
};

export type FileMode = 'cached-only' | 'bounded-acquisition' | 'full-model';
export type FileSharingSelection = { readonly modelId: string | null; readonly mode: FileMode; readonly allowance: string | null };
export type FileDownload = { readonly modelId: string; readonly modelIdentity: string; readonly downloadKey: string; readonly name: string; readonly mode: FileMode; readonly downloadBytes: number; readonly limitLabel: string };
export type FileSharingView = {
  readonly enabled: boolean;
  readonly toggleDisabled: boolean;
  readonly status: string;
  readonly progress: string;
  readonly models: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly modelId: string | null;
  readonly modelDisabled: boolean;
  readonly modes: ReadonlyArray<{ readonly value: FileMode; readonly title: string; readonly status: string; readonly disabled: boolean }>;
  readonly mode: FileMode;
  readonly allowanceShown: boolean;
  readonly downloadIssue: string;
  readonly download: FileDownload | null;
  readonly allowance: string;
  readonly allowanceDisabled: boolean;
  readonly allowanceMax: number;
  readonly suggestedAllowance: number | null;
  readonly limits: string;
};

/** The Settings snapshot drawn from the chat session's state on each notification. */
export type SettingsSnapshot = {
  readonly defaultFileMode: FileMode;
  readonly routePreference: RoutePreferenceView;
  /** The catalog's downloaded models, where this page has no storage port. */
  readonly storageSummary: string;
  readonly automaticDownloads: boolean | null;
  /** Network answers, where the session offers them. */
  readonly remoteAnswers: { readonly enabled: boolean; readonly status: string } | null;
  /** The file-sharing switch and options for the staged selection, where the session offers file sharing. */
  readonly fileSharing: (selection: FileSharingSelection) => FileSharingView | null;
};

export type StoredDownload = { readonly id: string; readonly name: string; readonly label: string };

/** Measured downloads in this browser's storage, and their guarded removal. */
export type StoragePort = {
  readonly list: () => Promise<ReadonlyArray<StoredDownload>>;
  readonly remove: (id: string) => Promise<void>;
};

/** What an import would add, checked before anything changes; `apply` performs exactly that and reports it. */
export type ImportPlan = { readonly summary: string; readonly empty: boolean; readonly apply: () => string };

/** Export and import of this browser's conversations, computer names and blocks. */
export type LocalDataPort = {
  /** Saves the export file and reports what it holds. */
  readonly exportFile: () => string;
  readonly plan: (file: File) => Promise<ImportPlan>;
};

export type CreditAccountView = {
  readonly ready: boolean;
  readonly balance: string;
  readonly topUps: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly checkout: string | null;
  readonly spendingLimit: number | null;
  readonly quote: string;
  readonly journal: ReadonlyArray<{ readonly id: string; readonly type: string; readonly text: string }>;
  readonly status: string;
};

export type SignInView = {
  readonly formShown: boolean;
  readonly signedIn: boolean;
  readonly sendDisabled: boolean;
  readonly summary: string;
  readonly message: string;
};

/** The credits account the page's server publishes, and its sign-in (email link, or a local test name). */
export type CreditAccountPort = {
  readonly local: boolean;
  readonly account: Store<CreditAccountView>;
  readonly signIn: Store<SignInView>;
  /** The local test sign-in's signed-in line. */
  readonly localSignedIn: Store<string>;
  readonly requestLink: (email: string) => Promise<unknown>;
  readonly useSubject: (name: string) => Promise<unknown>;
  readonly signOut: () => Promise<unknown>;
  readonly accountSignOut: () => Promise<unknown>;
  readonly setSpendingLimit: (value: string) => void;
  readonly topUp: (id: string) => Promise<unknown>;
};

export type WebSearchView = {
  readonly requested: boolean;
  readonly effective: boolean | null;
  readonly recipientKey: string;
  readonly credentialId: string;
  readonly enabled: boolean;
  readonly disabled: boolean;
  readonly reason: string;
  readonly fix: string | null;
  readonly disclosure: string;
  readonly url: string;
  readonly tool: string;
  readonly tokenPlaceholder: string;
  readonly status: string;
};

export type WebSearchPort = Store<WebSearchView> & {
  readonly setEnabled: (enabled: boolean, recipient: string) => void;
  readonly configure: (settings: { readonly url: string; readonly tool: string; readonly token?: string }, recipient: string) => void;
  readonly check: (recipient: string) => void;
};

/** Search through the browser extension: its switch, the disclosure shown with it and why it cannot be turned on. */
export type BrowserSearchView = {
  readonly title: string;
  readonly help: string;
  readonly disclosure: string;
  readonly reason: string;
  readonly requested: boolean;
  readonly enabled: boolean;
  readonly disabled: boolean;
};
export type BrowserSearchPort = Store<BrowserSearchView> & { readonly setEnabled: (enabled: boolean) => void };

/** A route outside the workspace: Models, Changes, Examples and Experiments. */
export type AppShortcut = { readonly id: 'models' | 'improve' | 'examples' | 'experiments'; readonly href: string };

/** Displayed by the shell, supplied by each setting's product contract through the host. */
export type SettingCopy = { readonly label: string; readonly help: string };
export type SettingsChoices = Readonly<Record<
  'appearance' | 'answerPreference' | 'networkAnswers' | 'webSearch' | 'searchServer' | 'searchTool' | 'spendingLimit' |
  'shareModelFiles' | 'automaticDownloads' | 'downloadModel' | 'filesToShare' | 'downloadAllowance', SettingCopy
>>;

/** The deployed build, as the release published it at /build.json. */
export type BuildRecord = {
  /** The full commit SHA of the deployed source. */
  readonly commit: string;
  /** When it was published, as an ISO timestamp. */
  readonly deployedAt: string;
};

export type SettingsServices = {
  readonly choices: SettingsChoices;
  /** Detaches every store from the host; the screens call it when they go away. */
  readonly dispose: () => void;
  readonly snapshot: Store<SettingsSnapshot>;
  readonly setRoutePreference: (value: string) => void;
  readonly setRemoteAnswersEnabled: (enabled: boolean) => Promise<unknown>;
  readonly setFileSharing: (enabled: boolean) => Promise<unknown>;
  readonly setAutomaticDownloads: (enabled: boolean) => Promise<unknown>;
  readonly downloadFiles: (approval: FileDownload) => Promise<unknown>;
  readonly storage: StoragePort | null;
  readonly localData: LocalDataPort | null;
  /** Resolves to the credits account, or null when this page's server publishes none. */
  readonly creditAccount: Promise<CreditAccountPort | null>;
  readonly webSearch: WebSearchPort | null;
  /** Present only when this page attaches a search extension. */
  readonly browserSearch?: BrowserSearchPort | null;
  readonly apps: ReadonlyArray<AppShortcut>;
  /** Changes awaiting review, counted from the host's change list. */
  readonly changesAwaiting: Store<number>;
  /** Loads the deployed build once, or null where none is published (a local server). Settings asks only
   * when Advanced is opened, so an ordinary visit makes no request for it. */
  readonly build?: () => Promise<BuildRecord | null>;
};
