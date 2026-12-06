import { mount } from '@reploid/poolday-dom';
import { ProductApp } from './app/ProductApp';
import type { AppServices } from './app/services';
import { createAppearanceStore } from './features/shell/infrastructure/appearance';
import { adoptHost, openPageHost } from './features/shell/infrastructure/productHost';
import { routeForPath } from './features/shell/domain/routes';

// One product per page: mounting again (a fixture replacing the page's host) closes the previous one first.
let unmountCurrent: (() => void) | null = null;

function mountProduct(root: HTMLElement, services: AppServices): () => void {
  unmountCurrent?.();
  // The page root carries the Poolday tokens and page material, as the vanilla shell sets it.
  document.documentElement.classList.add('pool-page');
  const handle = mount(root, (scope) => ProductApp({ services }, scope));
  let disposed = false;
  const unmount = () => {
    if (disposed) return;
    disposed = true;
    if (unmountCurrent === unmount) unmountCurrent = null;
    handle.unmount();
    services.appearance.dispose();
  };
  unmountCurrent = unmount;
  return unmount;
}

/**
 * The Poolday product, with the vanilla shell's entry contract: mount into the page's root and
 * return a disposer. It opens this page's host.
 */
export function initPoolHome(root: HTMLElement, { signal }: { readonly signal?: AbortSignal } = {}): () => void {
  signal?.throwIfAborted();
  return mountProduct(root, {
    open: openPageHost,
    appearance: createAppearanceStore(),
    route: routeForPath(window.location.pathname),
  });
}

/**
 * Mounts the product on a host the caller already opened: a fixture's host in the browser journeys,
 * or an embedding page's. The host keeps the shape apps/poolday/host/product-session.js returns;
 * parts it lacks are shown as unavailable.
 */
export function mountPoolday(
  root: HTMLElement,
  { host, earning = Promise.resolve(null), viewState }: { readonly host: object; readonly earning?: Promise<unknown>; readonly viewState?: object },
): () => void {
  const opened = adoptHost(host as Parameters<typeof adoptHost>[0], earning);
  return mountProduct(root, {
    open: async () => opened,
    adopted: true,
    appearance: createAppearanceStore(),
    route: routeForPath(window.location.pathname),
    ...(viewState ? { viewState } : {}),
  });
}

export default { initPoolHome, mountPoolday };
