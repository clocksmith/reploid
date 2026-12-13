interface Entry<T> {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly help: string;
  readonly owner: string;
  readonly scope: 'browser' | 'network' | 'recipient' | 'computer' | 'conversation' | 'answer';
  readonly persistence: 'browser-profile' | 'thread-record' | 'memory';
  readonly location: string;
  readonly migration: string;
  readonly defaultValue: T;
}
type Stored<T> = Entry<T> & { readonly storageKey: string };
type Appearance = 'system' | 'light' | 'dark';
type AnswerPreference = 'balanced' | 'faster' | 'more-reliable';
export const WEB_SETTINGS: {
  readonly appearance: Stored<Appearance> & { readonly options: readonly Appearance[] };
  readonly technicalDetails: Stored<boolean>;
  readonly answerPreference: Stored<AnswerPreference> & { readonly options: readonly { readonly id: AnswerPreference; readonly label: string }[] };
  readonly networkAnswers: Stored<boolean>;
  readonly publicNetwork: Stored<boolean>;
  readonly answerRequests: Stored<boolean>;
  readonly shareModelFiles: Stored<boolean>;
  readonly automaticDownloads: Stored<boolean> & { readonly maximum: number };
  readonly helpPeersConnect: Stored<boolean>;
  readonly answerChoice: Stored<Record<string, unknown> | null>;
  readonly threadPrivacy: Entry<Record<string, unknown> | null>;
  readonly contextEnabled: Entry<boolean>;
  readonly contextWords: Entry<number> & { readonly options: readonly number[] };
  readonly webSearch: Stored<boolean>;
  readonly searchServer: Stored<string>;
  readonly searchTool: Stored<string>;
  readonly spendingLimit: Stored<number | null>;
  readonly computerName: Stored<string> & { readonly maximumLength: number };
  readonly blockedComputer: Stored<boolean>;
};
type Value<K extends keyof typeof WEB_SETTINGS> = (typeof WEB_SETTINGS)[K]['defaultValue'];
export function resolveWebSetting<K extends keyof typeof WEB_SETTINGS>(id: K, explicit?: unknown, availability?: { available?: boolean; reason?: string | null }):
  { requested: Value<K>; effective: Value<K> | null; reason: string | null };
export function isSearchUrl(value: string): boolean;
export function isStoredAnswerChoice(value: unknown): boolean;
export function readBrowserToggle(storage: Pick<Storage, 'getItem'> | null | undefined, setting: Stored<boolean>): boolean;
export function answerPreferenceAvailable(input: { canSet: boolean; remoteAnswersEnabled: boolean }): boolean;
export function webSearchAvailable(input: { url: string; builtInAvailable: boolean }): boolean;
