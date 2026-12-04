import type { Scope } from '@reploid/poolday-dom';
import type { ResolvedTheme } from '../features/shell/domain/appearance';
import type { ProductRoute } from '../features/shell/domain/routes';
import type { AppearanceStore } from '../features/shell/infrastructure/appearance';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';

/** What the page supplies to the product: how to open its host, and this browser's appearance. */
export type AppServices = {
  readonly open: (options: { readonly signal: AbortSignal }) => Promise<OpenedProduct>;
  readonly appearance: AppearanceStore;
  /**
   * The host was opened by the caller and `open` hands back that same one every time.
   */
  readonly adopted?: boolean;
  /** The route this page shows: the conversation workspace or one specialist page. */
  readonly route: ProductRoute;
  /** A conversation already staged (a fixture's chosen model); a page starts from its stored choice. */
  readonly viewState?: object;
};

/** Subscribes to theme changes on `scope` and returns the current resolved theme. */
export function subscribeAppearance(
  scope: Scope,
  store: AppearanceStore,
  onTheme: (theme: ResolvedTheme) => void,
): ResolvedTheme {
  scope.subscribe(store.subscribe, () => onTheme(store.getTheme()));
  return store.getTheme();
}

/** Creates a disposable resource and registers its disposal on `scope`. */
export function own<T extends { readonly dispose: () => void }>(scope: Scope, create: () => T): T {
  const owned = create();
  scope.onCleanup(() => owned.dispose());
  return owned;
}
