import { flush, mount, type MountHandle } from './reconcile.js';
import type { Child } from './vnode.js';

type RenderedEntry = {
  readonly handle: MountHandle;
  readonly container: Element;
  readonly ownsContainer: boolean;
};

const mountedEntries = new Set<RenderedEntry>();

/** Unmounts all trees created with `renderRoot()` and removes auto-created containers. */
export function cleanup(): void {
  for (const entry of [...mountedEntries]) {
    entry.handle.unmount();
    if (entry.ownsContainer && entry.container.parentNode) {
      entry.container.parentNode.removeChild(entry.container);
    }
    mountedEntries.delete(entry);
  }
}

async function drainMicrotasksAndFlush(): Promise<void> {
  flush();
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    flush();
  }
}

/** Runs synchronous or async updates and flushes resulting DOM renders and effects. */
export function act<T>(callback: () => T): T {
  const result = callback();
  if (result && typeof (result as unknown as Promise<unknown>).then === 'function') {
    return (result as unknown as Promise<unknown>).then(async (resolved) => {
      await drainMicrotasksAndFlush();
      return resolved;
    }) as unknown as T;
  }
  flush();
  return result;
}

/** Mounts a UI tree into a test container with `rerender` and `unmount` helpers. */
export function renderRoot(ui: Child, options?: { readonly container?: HTMLElement }) {
  const ownsContainer = !options?.container;
  const container = options?.container ?? document.body.appendChild(document.createElement('div'));
  const handle = mount(container, ui);
  const entry: RenderedEntry = { handle, container, ownsContainer };
  mountedEntries.add(entry);
  return {
    container,
    baseElement: document.body,
    rerender(nextUi: Child) {
      handle.update(nextUi);
    },
    unmount() {
      handle.unmount();
      mountedEntries.delete(entry);
    },
  };
}
