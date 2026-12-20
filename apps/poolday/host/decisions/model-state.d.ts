/** A model's availability as the catalog and the network report it. */
export type ModelAvailability = 'ready' | 'busy' | 'cached' | 'loading' | 'preparing' | 'unavailable';
type ModelLike = {
  readonly id?: string;
  readonly identity?: string;
  readonly adapters?: ReadonlyArray<{ readonly identity?: string }>;
  readonly selectionId?: string;
  readonly partition?: unknown;
  readonly fleet?: unknown;
  readonly localReady?: boolean;
  readonly localCached?: boolean;
  readonly availability?: string;
  readonly networkAvailability?: string;
};

export function modelKey(model: ModelLike | null | undefined): string | undefined;
export function modelDownloadKey(model: ModelLike): string;
export function automaticSharingModel<T extends { readonly id: string; readonly identity?: string }>(
  catalog: ReadonlyArray<T>, downloaded: ReadonlyArray<{ readonly id?: string; readonly identity?: string }>): T | null;
export const SERVING_STATUSES: ReadonlyArray<'ready' | 'busy'>;
export const USABLE_STATUSES: ReadonlyArray<'ready' | 'busy' | 'cached'>;
export const PREPARING_STATUSES: ReadonlyArray<'loading' | 'preparing'>;
export function servingStatus(status: string | null | undefined): boolean;
export function usableStatus(status: string | null | undefined): boolean;
export function preparingStatus(status: string | null | undefined): boolean;
export function selectableStatus(status: string | null | undefined): boolean;
export function storedHere(model: ModelLike | null | undefined): boolean;
/** A computer the page can reach would take a request for this model now: one it sees, or the Node server that serves it. */
export function reachableNow(model: ModelLike | null | undefined): boolean;
export function servesPublicAnswers(model: ModelLike): boolean;
export function sharedModelChoice(model: ModelLike): boolean;

/** A short recovery hint for device binding limits; other errors are not rewritten. */
export function localBindingLimitMessage(error: unknown, modelName?: string): string | null;
/** The featured model families (shared/config/work-profile.json `featuredChatModelFamilies`): model id prefixes. */
export const FEATURED_CHAT_MODEL_FAMILIES: ReadonlyArray<string>;
/** A model's place among the featured families, or -1 when it is not featured. */
export function featuredChatModelRank(model: ModelLike | null | undefined): number;
export function isFeaturedChatModel(model: ModelLike | null | undefined): boolean;
