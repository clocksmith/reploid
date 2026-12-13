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
