import { createSlot, el, setAttr, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';

/** Helpers shared by the components. Not exported from the package entry. */

/** Stable `data-*` attributes callers attach for tests and routing; never styling. */
export type DataAttributes = Readonly<Record<`data-${string}`, string | number | boolean | undefined>>;

/** Imperative control handle exposing the root element and an in-place updater. */
export type ControlHandle<E extends Element, P> = {
  readonly element: E;
  update(props: P): void;
};

/** Joins primitive class names, skipping falsy entries. */
export const cx = (...names: ReadonlyArray<string | false | null | undefined>): string =>
  names.filter(Boolean).join(' ');

const DATA_ATTR_KEY = /^data-[a-z0-9-]+$/;

/** Only `data-*` keys survive, so a caller cannot pass styling through this channel. */
export function dataProps(data: DataAttributes | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!data) return out;
  for (const [key, value] of Object.entries(data)) {
    if (DATA_ATTR_KEY.test(key) && value !== undefined && value !== false) {
      out[key] = value === true ? '' : value;
    }
  }
  return out;
}

/** Updates `data-*` attributes in place and removes keys that became `false` or `undefined`. */
export function syncDataAttrs(
  element: Element,
  prev: DataAttributes | undefined,
  next: DataAttributes | undefined,
): void {
  if (prev === next) return;
  if (prev) {
    for (const key of Object.keys(prev)) {
      if (!DATA_ATTR_KEY.test(key)) continue;
      const nextVal = next?.[key as keyof DataAttributes];
      if (nextVal === undefined || nextVal === false) {
        setAttr(element, key, null);
      }
    }
  }
  if (next) {
    for (const [key, value] of Object.entries(next)) {
      if (!DATA_ATTR_KEY.test(key)) continue;
      if (value === undefined || value === false) setAttr(element, key, null);
      else setAttr(element, key, value === true ? '' : value);
    }
  }
}

export type Gap = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export const gapClass = (gap: Gap | undefined): string | undefined => (gap ? `pool-gap-${gap}` : undefined);

/** Focuses a connected element on the next microtask without scrolling. */
export function focusNextMicrotask(element: HTMLElement | null | undefined): void {
  if (!element) return;
  queueMicrotask(() => {
    if (element.isConnected) element.focus({ preventScroll: true });
  });
}

/** Focuses a connected control without scrolling when `focusSignal` turns positive or increments. */
export function syncFocusSignal(
  element: HTMLElement | null | undefined,
  prevSignal: number | undefined,
  nextSignal: number | undefined,
): number | undefined {
  if (nextSignal && nextSignal !== prevSignal) {
    focusNextMicrotask(element);
  }
  return nextSignal;
}

export type ValueChangeHandlers = {
  onInput: (value: string) => void;
  onChange: (value: string) => void;
  syncPropValue: (value: string) => void;
};

/** Deduplicates redundant `change` events immediately following an `input` with the same value. */
export function createValueChangeHandlers(
  getCurrentValue: () => string,
  emit: (value: string) => void,
): ValueChangeHandlers {
  let lastInputValue: string | undefined;
  return {
    onInput: (value) => {
      lastInputValue = value;
      emit(value);
    },
    onChange: (value) => {
      if (value === lastInputValue || value === getCurrentValue()) {
        lastInputValue = undefined;
        return;
      }
      emit(value);
    },
    syncPropValue: (value) => {
      if (value !== lastInputValue) lastInputValue = undefined;
    },
  };
}

/** Binds an event listener on a `Scope` when present, falling back to `addEventListener`. */
export function listen<K extends keyof WindowEventMap>(
  scope: Scope | undefined,
  target: EventTarget,
  type: K | string,
  handler: EventListener,
  options?: boolean | AddEventListenerOptions,
): void {
  if (scope) {
    scope.listen(target, type, handler, options);
  } else {
    target.addEventListener(type, handler, options);
  }
}

/** Returns focus to the trigger control when a dialog or drawer closes while holding focus. */
export function restoreOpenerFocus(container: Element, opener: Element | null): void {
  const doc = container.ownerDocument;
  const active = doc.activeElement;
  const lost = !active || active === doc.body || container.contains(active);
  if (lost && opener instanceof HTMLElement && opener.isConnected) {
    opener.focus({ preventScroll: true });
  }
}

/** Sent to each dialog of a workspace page when that page is hidden or shown again. */
export const PAGE_TURN = 'poolpageturn';

/** Whether the element belongs to a workspace page another page has replaced on screen. */
export const onHiddenPage = (element: Element): boolean => element.closest('.pool-workspace-page[hidden]') !== null;

export function announcePageTurn(page: Element): void {
  for (const popover of page.querySelectorAll<HTMLElement>('[popover]')) {
    if (typeof popover.hidePopover === 'function' && popover.matches(':popover-open')) popover.hidePopover();
  }
  for (const dialog of page.querySelectorAll('dialog')) dialog.dispatchEvent(new Event(PAGE_TURN));
}

export type DefinitionRow = {
  readonly row: HTMLDivElement;
  readonly dt: HTMLElement;
  readonly dd: HTMLElement;
  term: string;
  value: DomChild;
};

/** Reconciles `<dl><div><dt/><dd/></div></dl>` rows in place without recreating unchanged entries. */
export function syncDefinitionList(
  dl: HTMLDListElement,
  rows: DefinitionRow[],
  items: ReadonlyArray<readonly [term: string, value: DomChild]>,
): void {
  while (rows.length > items.length) {
    rows.pop()?.row.remove();
  }
  const nextNodes: HTMLDivElement[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const [term, value] = items[i]!;
    let entry = rows[i];
    if (!entry) {
      const dt = el('dt');
      const dd = el('dd');
      entry = { row: el('div', null, dt, dd), dt, dd, term, value };
      dt.textContent = term;
      setChildren(dd, value);
      rows.push(entry);
    } else {
      if (entry.term !== term) {
        entry.dt.textContent = term;
        entry.term = term;
      }
      if (!Object.is(entry.value, value)) {
        setChildren(entry.dd, value);
        entry.value = value;
      }
    }
    nextNodes.push(entry.row);
  }
  setChildren(dl, nextNodes);
}

/** Formats an unknown failure value concisely for status and recovery messages. */
export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export type ScopedSlotHandle = {
  readonly element: HTMLDivElement;
  show<T>(key: string, create: (childScope: Scope) => T, update?: (handle: T) => void): void;
  clear(): void;
};

/** Manages an optional child view inside a slot with automatic child-scope disposal on hide/key change. */
function mountSlotHandle<T>(slot: Parameters<typeof setChildren>[0], handle: T): void {
  const node = handle instanceof Node ? handle : (handle as { readonly element: DomChild }).element;
  setChildren(slot, node);
}

export function createScopedSlot(scope: Scope): ScopedSlotHandle {
  const slot = createSlot();
  let activeKey: string | null = null;
  let creatingScope: Scope | null = null;
  let queuedUpdate: ((handle: unknown) => void) | undefined;
  let childScope: Scope | null = null;
  let activeHandle: unknown;

  const isCreatingSameKey = (key: string): boolean =>
    creatingScope !== null && childScope === creatingScope && !creatingScope.disposed && activeKey === key;

  const releaseStale = (target: Scope): boolean => {
    const stale = childScope !== target || target.disposed || scope.disposed;
    if (stale && !target.disposed) target.dispose();
    return stale;
  };

  const clear = (): void => {
    const previous = childScope;
    childScope = null;
    activeKey = null;
    creatingScope = null;
    queuedUpdate = undefined;
    activeHandle = undefined;
    setChildren(slot, null);
    previous?.dispose();
  };

  scope.onCleanup(() => {
    childScope = null;
    activeKey = null;
    creatingScope = null;
    queuedUpdate = undefined;
    activeHandle = undefined;
  });

  return {
    element: slot,
    show<T>(key: string, create: (childScope: Scope) => T, update?: (handle: T) => void): void {
      if (scope.disposed) return;
      if (isCreatingSameKey(key)) {
        queuedUpdate = update as ((handle: unknown) => void) | undefined;
        return;
      }
      if (activeKey === key && childScope && !childScope.disposed) {
        update?.(activeHandle as T);
        return;
      }
      clear();
      const nextScope = scope.child();
      childScope = nextScope;
      activeKey = key;
      creatingScope = nextScope;
      queuedUpdate = undefined;
      try {
        const handle = create(nextScope);
        if (releaseStale(nextScope)) return;
        activeHandle = handle;
        mountSlotHandle(slot, handle);
        const pendingUpdate = queuedUpdate as ((handle: unknown) => void) | undefined;
        queuedUpdate = undefined;
        creatingScope = null;
        if (pendingUpdate && !releaseStale(nextScope)) pendingUpdate(handle);
      } catch (error) {
        if (childScope === nextScope) clear();
        else releaseStale(nextScope);
        throw error;
      }
    },
    clear,
  };
}

/** Binds a subscribable store reference cleanly inside `scope`, re-subscribing only when the store changes. */
export function createStoreBinding<S extends { subscribe(listener: () => void): () => void }>(
  scope: Scope,
  render: (store: S) => void,
): (store: S) => void {
  let boundStore: S | null = null;
  let unsubscribe: (() => void) | null = null;
  const listener = (): void => {
    if (boundStore && !scope.disposed) render(boundStore);
  };
  scope.onCleanup(() => {
    unsubscribe?.();
    unsubscribe = null;
    boundStore = null;
  });
  return (store: S): void => {
    if (scope.disposed) return;
    if (boundStore !== store) {
      unsubscribe?.();
      boundStore = store;
      unsubscribe = scope.subscribe<[]>((notify) => store.subscribe(notify), listener);
    }
    render(store);
  };
}
