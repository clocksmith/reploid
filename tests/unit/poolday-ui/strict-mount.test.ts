// @vitest-environment happy-dom
// Imperative product mount, remount, and unmount lifecycle: an adopted host stays open across mount
// and remount cancellation, closes when the product unmounts, and each product keeps one conversation view state
// while its Scope disposes its open controller.
import { createScope } from '@reploid/poolday-dom';
import { cleanup, waitFor } from '@reploid/poolday-dom/testing';
import { afterEach, expect, it, vi } from 'vitest';

const controllers = vi.hoisted(() => ({
  ports: [] as { readonly viewState: object; readonly dispose: ReturnType<typeof vi.fn> }[],
}));

vi.mock('../../../apps/poolday-ui/src/app/ProductWorkspace', async () => {
  const { el } = await import('@reploid/poolday-dom');
  return { ProductWorkspace: () => el('span', { attrs: { 'data-workspace-open': '' } }) };
});
vi.mock('../../../apps/poolday/host/decisions/conversation-controller.js', () => ({
  createConversationController: (_session: object, options: { viewState: object }) => {
    const port = { ...options, dispose: vi.fn() };
    controllers.ports.push(port);
    return port;
  },
}));

import { ProductApp } from '../../../apps/poolday-ui/src/app/ProductApp';
import { mountPoolday } from '../../../apps/poolday-ui/src/main-app';
import { createConversation } from '../../../apps/poolday-ui/src/features/chat/infrastructure/conversation';
import { openConversation } from '../../../apps/poolday-ui/src/features/chat/presentation/conversationContext';
import { createAppearanceStore } from '../../../apps/poolday-ui/src/features/shell/infrastructure/appearance';
import type { OpenedProduct } from '../../../apps/poolday-ui/src/features/shell/infrastructure/productHost';

afterEach(() => {
  cleanup();
  controllers.ports.length = 0;
});

function deferredProduct(close: ReturnType<typeof vi.fn>): OpenedProduct {
  return {
    close,
    handover: {
      getState: () => null,
      subscribe: () => () => undefined,
      request: vi.fn(),
    },
  } as unknown as OpenedProduct;
}

it('keeps an adopted host open while mounted and closes it once when unmounted', async () => {
  const host = { close: vi.fn(async () => undefined) };
  const root = document.body.appendChild(document.createElement('div'));
  const unmount = mountPoolday(root, { host });
  await waitFor(() => expect(root.querySelector('[data-workspace-open]')).not.toBeNull());
  expect(host.close).not.toHaveBeenCalled();
  unmount();
  await waitFor(() => expect(host.close).toHaveBeenCalledTimes(1));
  root.remove();
});

it('unmounts the previous product before remounting and closes each host once on teardown', async () => {
  const firstHost = { close: vi.fn(async () => undefined) };
  const secondHost = { close: vi.fn(async () => undefined) };
  const root = document.body.appendChild(document.createElement('div'));

  const firstUnmount = mountPoolday(root, { host: firstHost });
  await waitFor(() => expect(root.querySelector('[data-workspace-open]')).not.toBeNull());
  expect(firstHost.close).not.toHaveBeenCalled();

  const secondUnmount = mountPoolday(root, { host: secondHost });
  await waitFor(() => expect(firstHost.close).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(root.querySelector('[data-workspace-open]')).not.toBeNull());
  expect(secondHost.close).not.toHaveBeenCalled();

  firstUnmount();
  expect(secondHost.close).not.toHaveBeenCalled();
  expect(root.querySelector('[data-workspace-open]')).not.toBeNull();
  secondUnmount();
  await waitFor(() => expect(secondHost.close).toHaveBeenCalledTimes(1));
  expect(firstHost.close).toHaveBeenCalledTimes(1);
  root.remove();
});

it('does not let an already-unmounted disposer clear a replacement screen', async () => {
  const firstHost = { close: vi.fn(async () => undefined) };
  const secondHost = { close: vi.fn(async () => undefined) };
  const root = document.body.appendChild(document.createElement('div'));

  const firstUnmount = mountPoolday(root, { host: firstHost });
  await waitFor(() => expect(root.querySelector('[data-workspace-open]')).not.toBeNull());
  const firstNode = root.querySelector('[data-workspace-open]');

  const secondUnmount = mountPoolday(root, { host: secondHost });
  await waitFor(() => expect(firstHost.close).toHaveBeenCalledTimes(1));
  const secondNode = root.querySelector('[data-workspace-open]');
  expect(secondNode).not.toBeNull();
  expect(secondNode).not.toBe(firstNode);

  firstUnmount();
  expect(root.querySelector('[data-workspace-open]')).toBe(secondNode);
  expect(secondHost.close).not.toHaveBeenCalled();

  secondUnmount();
  await waitFor(() => expect(secondHost.close).toHaveBeenCalledTimes(1));
  root.remove();
});

it('keeps an adopted host open when its Scope disposes before open settles, while closing an owned host', async () => {
  const appearance = createAppearanceStore(null);

  let resolveAdopted!: (product: OpenedProduct) => void;
  const adoptedClose = vi.fn(async () => undefined);
  const adoptedScope = createScope();
  ProductApp(
    {
      services: {
        open: () => new Promise<OpenedProduct>((resolve) => { resolveAdopted = resolve; }),
        adopted: true,
        appearance,
        route: 'workspace',
      },
    },
    adoptedScope,
  );
  adoptedScope.dispose();
  resolveAdopted(deferredProduct(adoptedClose));
  await Promise.resolve();
  expect(adoptedClose).not.toHaveBeenCalled();

  let resolveOwned!: (product: OpenedProduct) => void;
  const ownedClose = vi.fn(async () => undefined);
  const ownedScope = createScope();
  ProductApp(
    {
      services: {
        open: () => new Promise<OpenedProduct>((resolve) => { resolveOwned = resolve; }),
        adopted: false,
        appearance,
        route: 'workspace',
      },
    },
    ownedScope,
  );
  ownedScope.dispose();
  resolveOwned(deferredProduct(ownedClose));
  await waitFor(() => expect(ownedClose).toHaveBeenCalledTimes(1));
  appearance.dispose();
});

it('gives one product one conversation view state, another product its own, and disposes via Scope', () => {
  const product = { host: { chat: {} } };
  const scope = createScope();
  const opened = openConversation(scope, () => createConversation(product));
  createConversation(product);
  createConversation({ host: { chat: {} } });
  const supplied = {};
  createConversation(product, supplied);

  const [first, second, other, fixture] = controllers.ports.map((port) => port.viewState);
  expect(second).toBe(first);
  expect(other).not.toBe(first);
  expect(fixture).toBe(supplied);

  expect(controllers.ports[0]?.dispose).not.toHaveBeenCalled();
  scope.dispose();
  expect(opened.dispose).toHaveBeenCalledTimes(1);
});
