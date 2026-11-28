type Entry<T> = {
  readonly scope: 'browser' | 'network' | 'conversation' | 'draft';
  readonly surfaces: readonly string[];
  readonly defaultValue: T;
};
type Stored<T> = Entry<T> & { readonly storageKey: string };
type Appearance = 'system' | 'light' | 'dark';
type AnswerPreference = 'balanced' | 'faster' | 'more-reliable';
type FileMode = 'cached-only' | 'bounded-acquisition' | 'full-model';
export const WEB_SETTINGS: {
  readonly appearance: Stored<Appearance> & { readonly options: readonly Appearance[] };
  readonly answerPreference: Stored<AnswerPreference> & { readonly options: readonly { readonly id: AnswerPreference; readonly label: string }[] };
  readonly networkAnswers: Stored<boolean>;
  readonly webSearch: Stored<boolean>;
  readonly publicNetwork: Stored<boolean>;
  readonly answerRequests: Stored<boolean>;
  readonly shareModelFiles: Stored<boolean>;
  readonly helpPeersConnect: Stored<boolean>;
  readonly filesToShare: Entry<FileMode> & { readonly options: readonly { readonly value: FileMode; readonly allowsDownload: boolean }[] };
  readonly contextEnabled: Entry<boolean>;
  readonly contextWords: Entry<number> & { readonly options: readonly number[] };
};
export function readBrowserToggle(storage: Pick<Storage, 'getItem'> | null | undefined, setting: Stored<boolean>): boolean;
export function fileModeAllowsDownload(mode: FileMode): boolean;
export function answerPreferenceAvailable(input: { canSet: boolean; remoteAnswersEnabled: boolean }): boolean;
export function webSearchAvailable(input: { url: string; builtInAvailable: boolean }): boolean;
export function fileSharingSelectionEditable(input: { sharing: boolean }): boolean;
