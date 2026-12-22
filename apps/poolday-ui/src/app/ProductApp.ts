import { setAttr, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { Button, createPooldayRoot, createWorkspace, errorMessage, Notice, Spinner, Stack } from '@reploid/poolday-ui';
import { destinationOf, type Destination } from '../features/shell/domain/navigation';
import type { OpenedProduct } from '../features/shell/infrastructure/productHost';
import { hrefFor, readLocation } from '../features/shell/infrastructure/workspaceLocation';
import { strings } from '../l10n/strings';
import { HandedOver } from './HandedOver';
import { ProductWorkspace } from './ProductWorkspace';
import { RoutePage } from './RoutePage';
import { subscribeAppearance, type AppServices } from './services';
import { createWorkspaceNavigation, subscribeCompactWorkspace } from './WorkspaceNavigation';

/**
 * The frame with its destinations, shown while the host opens, so the page has its shape at once. It only reads the
 * address: a pairing link in it is the workspace's to handle. A destination pressed meanwhile is where it opens.
 */
function openingView(scope: Scope, route: AppServices['route'], choose: (view: Destination) => void): HTMLDivElement {
  const hrefOf = (view: Destination) => hrefFor({ view, threads: false });
  const props = (current: Destination | undefined) => ({ hrefOf, press, current });
  const press = (view: Destination): void => {
    if (route !== 'workspace') { window.location.assign(hrefOf(view)); return; }
    choose(view);
    nav.update(props(view));
  };
  const nav = createWorkspaceNavigation(scope, props(route === 'workspace' ? destinationOf(readLocation().view) : undefined));
  const opening = Stack({
    gap: 'lg',
    data: { 'data-app-opening': 'opening' },
    children: [Spinner({ label: strings.app.opening }), Notice({ tone: 'error', children: null })],
  });
  const frame = (phone: boolean) => ({ scroll: true, ...nav.parts(phone), children: opening });
  const workspace = createWorkspace(scope, frame(subscribeCompactWorkspace(scope, (phone) => workspace.update(frame(phone)))));
  return workspace.element;
}

function failedView(cause: unknown, onRetry: () => void): HTMLDivElement {
  return Stack({
    gap: 'lg',
    data: { 'data-app-opening': 'failed' },
    children: Notice({
      tone: 'error',
      action: Button({ variant: 'quiet', label: strings.common.retry, onPress: onRetry }),
      children: `${strings.app.failed} ${errorMessage(cause)}`,
    }),
  });
}

function openRouteView(product: OpenedProduct, services: AppServices, startAt: Destination | null, childScope: Scope): DomChild {
  return services.route === 'workspace'
    ? ProductWorkspace({ product, services, startAt }, childScope)
    : RoutePage({ route: services.route, product }, childScope);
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
  let startAt: Destination | null = null;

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
    if (!moved) show((childScope) => openRouteView(product, services, startAt, childScope));
  };

  const startOpen = (): void => {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    show((childScope) => openingView(childScope, services.route, (view) => { startAt = view; }));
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
