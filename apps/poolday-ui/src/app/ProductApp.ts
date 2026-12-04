import { setAttr, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { Button, createPooldayRoot, Notice, Spinner, Stack } from '@reploid/poolday-ui';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { strings } from '../l10n/strings';
import { HandedOver } from './HandedOver';
import { ProductWorkspace } from './ProductWorkspace';
import { RoutePage } from './RoutePage';
import { subscribeAppearance, type AppServices } from './services';

function openingView(): HTMLDivElement {
  return Stack({
    gap: 'lg',
    data: { 'data-app-opening': 'opening' },
    children: [Spinner({ label: strings.app.opening }), Notice({ tone: 'error', children: null })],
  });
}

function failedView(cause: unknown, onRetry: () => void): HTMLDivElement {
  const message = cause instanceof Error ? cause.message : String(cause);
  return Stack({
    gap: 'lg',
    data: { 'data-app-opening': 'failed' },
    children: Notice({
      tone: 'error',
      action: Button({ variant: 'quiet', label: strings.common.retry, onPress: onRetry }),
      children: `${strings.app.failed} ${message}`,
    }),
  });
}

function openRouteView(product: OpenedProduct, services: AppServices, childScope: Scope): DomChild {
  return services.route === 'workspace'
    ? ProductWorkspace({ product, services }, childScope)
    : RoutePage({ route: services.route, product, services }, childScope);
}

function bindHandover(
  scope: Scope,
  product: OpenedProduct,
  onMoved: () => void,
): boolean {
  if (product.handover.getState()?.state === 'moved') {
    onMoved();
    return true;
  }
  const offHandover = scope.subscribe(product.handover.subscribe, () => {
    if (product.handover.getState()?.state === 'moved') {
      offHandover();
      onMoved();
    }
  });
  return false;
}

/**
 * Composition root of the Poolday product: opens the host for this page (or adopts one a
 * test supplies), gives each feature its services, and closes the host when the page goes away.
 * The first visit, loading and failure states live here; the workspace takes over once open.
 */
export function ProductApp({ services }: { readonly services: AppServices }, scope: Scope): HTMLDivElement {
  const root = createPooldayRoot(scope, {
    theme: 'dark',
    data: { 'data-react-shell': true },
    children: null,
  });
  setAttr(
    root.element,
    'data-pool-theme',
    subscribeAppearance(scope, services.appearance, (theme) => setAttr(root.element, 'data-pool-theme', theme)),
  );

  let contentScope: Scope | null = null;
  let activeController: AbortController | null = null;
  let openedProduct: OpenedProduct | null = null;
  let isHandedOver = false;

  const show = (build: (childScope: Scope) => DomChild): void => {
    contentScope?.dispose();
    if (scope.disposed) return;
    contentScope = scope.child();
    setChildren(root.element, build(contentScope));
  };

  scope.onCleanup(() => {
    activeController?.abort();
    activeController = null;
    const toClose = openedProduct;
    openedProduct = null;
    if (toClose) void toClose.close();
  });
  scope.listen(window, 'pagehide', (event: Event) => {
    if (!(event as PageTransitionEvent).persisted) void openedProduct?.close();
  });

  const bindOpenProduct = (product: OpenedProduct): void => {
    openedProduct = product;
    const moved = bindHandover(scope, product, () => {
      if (isHandedOver || scope.disposed) return;
      isHandedOver = true;
      void product.close({ keepHandover: true });
      show((childScope) => HandedOver({ handover: product.handover }, childScope));
    });
    if (!moved) show((childScope) => openRouteView(product, services, childScope));
  };

  const startOpen = (): void => {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    show(() => openingView());
    services.open({ signal: controller.signal }).then(
      (product) => {
        if (controller.signal.aborted || scope.disposed) {
          // A host this mount opened is closed with it. An adopted host is the caller's and the next mount's.
          if (!services.adopted) void product.close();
          return;
        }
        bindOpenProduct(product);
      },
      (cause: unknown) => {
        if (!controller.signal.aborted && !scope.disposed) show(() => failedView(cause, startOpen));
      },
    );
  };

  startOpen();
  return root.element;
}
