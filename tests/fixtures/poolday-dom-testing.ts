import { fireEvent, getQueriesForElement, screen, waitFor, within } from '@testing-library/dom';
import { createScope, fragment, setChildren, type Child, type Scope } from '../../packages/poolday-dom/src/index.mjs';
import { cleanup as cleanupDom } from '../../packages/poolday-dom/src/testing.mjs';

export { screen, within, fireEvent, waitFor };

export type ViewFactory = ((scope: Scope) => Child) | Child;

const mountedCleanups = new Set<() => void>();

export async function act(fn?: () => unknown | Promise<unknown>): Promise<void> {
  if (fn) await fn();
  await Promise.resolve();
}

export function cleanup(): void {
  for (const dispose of [...mountedCleanups]) dispose();
  mountedCleanups.clear();
  cleanupDom();
}

export function render(view: ViewFactory, options?: { readonly container?: HTMLElement }) {
  const ownsContainer = !options?.container;
  const container = options?.container ?? document.createElement('div');
  if (ownsContainer) document.body.appendChild(container);

  let currentScope: Scope | null = null;
  let disposed = false;

  const mountView = (next: ViewFactory) => {
    currentScope?.dispose();
    currentScope = createScope();
    const content = typeof next === 'function' ? next(currentScope) : next;
    setChildren(container, fragment(content));
  };

  mountView(view);

  const unmount = () => {
    if (disposed) return;
    disposed = true;
    mountedCleanups.delete(unmount);
    currentScope?.dispose();
    currentScope = null;
    container.replaceChildren();
    if (ownsContainer) container.remove();
  };
  mountedCleanups.add(unmount);

  return {
    container,
    unmount,
    rerender: mountView,
    ...getQueriesForElement(container),
  };
}
