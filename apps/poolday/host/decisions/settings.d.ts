/**
 * The Settings decisions' contract. The React workspace keeps its own copy of these records in
 * apps/poolday-ui/src/features/settings/domain/services.ts and checks it against this declaration in
 * features/settings/infrastructure/hostSettings.ts.
 */
type State = Record<string, unknown>;

import { WEB_SETTINGS } from '../../config/web-settings.js';
export { WEB_SETTINGS };
export const bundledEngine: { readonly version: string; readonly integrity: string };
export const WEB_APPEARANCE: typeof WEB_SETTINGS.appearance;
export type RoutePreference = 'balanced' | 'faster' | 'more-reliable';
export const ROUTE_PREFERENCES: ReadonlyArray<{ readonly id: RoutePreference; readonly label: string }>;
export const DEFAULT_ROUTE_PREFERENCE: RoutePreference;

export type RoutePreferenceView = {
  readonly supported: boolean;
  readonly reason: string;
  readonly fix: { readonly label: string } | null;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string; readonly checked: boolean; readonly disabled: boolean }>;
};

export type WebSearchView = {
  readonly requested: boolean;
  readonly effective: boolean | null;
  readonly recipientKey: string;
  readonly credentialId: string;
  readonly builtInProvider: string;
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
export type WebSearchState = { readonly enabled: boolean; readonly url: string; readonly tool: string; readonly hasToken: boolean; readonly needsToken?: boolean; readonly storageUnavailable?: boolean; readonly defaulted?: boolean; readonly requested?: boolean; readonly credentialId?: string; readonly builtInProvider?: string; readonly recipient?: string; readonly status: { readonly message?: string } };
export type BrowserSearchState = { readonly attached: boolean; readonly granted: boolean; readonly serviceMatches: boolean; readonly service: { readonly host: string }; readonly storageUnavailable?: boolean; readonly requested: boolean; readonly enabled: boolean };
export type BrowserSearchView = {
  readonly title: string;
  readonly help: string;
  readonly disclosure: string;
  readonly reason: string;
  readonly requested: boolean;
  readonly enabled: boolean;
  readonly disabled: boolean;
};
export type SearchStatus = { readonly available: () => boolean; readonly fromContributors?: boolean; readonly state: () => { readonly message?: string; readonly provider?: string } };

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

export function projectRoutePreference(state: State, session: { readonly getRoutePreference?: () => string | null; readonly setRoutePreference?: (value: string) => void } | null | undefined): RoutePreferenceView;
export function routePreferenceChoices(options?: { readonly remoteAnswersEnabled?: boolean; readonly canSet?: boolean; readonly value?: string }): RoutePreferenceView;
export function webSearchAvailability(options?: { readonly url?: string; readonly builtInAvailable?: boolean }): { readonly disabled: boolean; readonly reason: string; readonly fix: { readonly label: string; readonly action: string } | null };
export function webSearchDisclosure(state: WebSearchState, search: SearchStatus | null | undefined): string;
export function storedModelLabel(row: { readonly name: string; readonly sizeBytes: number }): string;
export function storageSummary(state: State): string;
export function fileSharingStatus(network?: object): string;
export function remoteAnswersText(state: State): string;
export function changesAwaitingReview(candidates: ReadonlyArray<{ readonly status?: string }> | null | undefined): number;
export function projectBrowserSearch(state: BrowserSearchState, webSearch?: { readonly url?: string } | null): BrowserSearchView;
export function projectWebSearch(state: WebSearchState, search: SearchStatus | null | undefined): WebSearchView;
export function projectCreditAccount(state: State): CreditAccountView;
export function projectSignIn(state: State): SignInView;
export function localSignInText(state: State): string;
