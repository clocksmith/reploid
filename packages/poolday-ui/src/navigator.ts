import {
  createScope,
  createSignal,
  el,
  setAttr,
  setChildren,
  type Scope,
  type Signal,
} from '@reploid/poolday-dom';
import { cx, type ControlHandle } from './internal.js';

export type NavigatorItem = {
  readonly id: string;
  readonly label: string;
  readonly children?: ReadonlyArray<NavigatorItem>;
};

export type NavigatorProps = {
  readonly items: ReadonlyArray<NavigatorItem>;
  readonly current: string | null;
  readonly onSelect: (id: string) => void;
};

function containsCurrent(item: NavigatorItem, current: string | null): boolean {
  return (item.children ?? []).some(
    (child) => child.id === current || containsCurrent(child, current),
  );
}

type NavEntry = {
  readonly li: HTMLLIElement;
  readonly link: HTMLAnchorElement;
  readonly subList: HTMLUListElement;
  readonly subMap: Map<string, NavEntry>;
};

function syncNavItems(
  container: HTMLUListElement,
  entryMap: Map<string, NavEntry>,
  list: ReadonlyArray<NavigatorItem>,
  nested: boolean,
  current: string | null,
  getProps: () => NavigatorProps,
): void {
  const seen = new Set<string>();
  const nodes: HTMLLIElement[] = [];
  for (const item of list) {
    seen.add(item.id);
    let entry = entryMap.get(item.id);
    if (!entry) {
      const link = el('a', {
        className: cx('pool-button', 'btn-ghost', 'pool-plain', 'pool-nav-item', nested && 'pool-caption'),
        href: `#${item.id}`,
        on: {
          click: (event) => {
            event.preventDefault();
            getProps().onSelect(item.id);
          },
        },
      });
      const subList = el('ul', { className: 'pool-nav-list pool-nav-list-nested' });
      entry = { li: el('li', null, link), link, subList, subMap: new Map() };
      entryMap.set(item.id, entry);
    }
    if (entry.link.textContent !== item.label) entry.link.textContent = item.label;
    setAttr(entry.link, 'aria-current', item.id === current ? 'true' : undefined);
    // Where nested items are folded away (the narrow bar), the parent stands in for the current child.
    setAttr(entry.link, 'data-contains-current', containsCurrent(item, current) ? '' : undefined);
    const children = item.children ?? [];
    if (children.length > 0) {
      syncNavItems(entry.subList, entry.subMap, children, true, current, getProps);
      setChildren(entry.li, entry.link, entry.subList);
    } else {
      entry.subMap.clear();
      setChildren(entry.li, entry.link);
    }
    nodes.push(entry.li);
  }
  for (const id of entryMap.keys()) if (!seen.has(id)) entryMap.delete(id);
  setChildren(container, nodes);
}

/** Creates an updatable Navigator handle preserving the root list and keyed item elements. */
export function createNavigator(
  initialProps: NavigatorProps,
): ControlHandle<HTMLUListElement, NavigatorProps> {
  let current = initialProps;
  const element = el('ul', { className: 'pool-nav-list' });
  const entries = new Map<string, NavEntry>();

  const apply = (next: NavigatorProps) => {
    syncNavItems(element, entries, next.items, false, next.current, () => current);
  };

  apply(initialProps);

  return {
    element,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/**
 * In-page or in-app destinations. Exactly one item is current. A parent of the current item is
 * marked only for layouts that fold its children away, so one selected state shows at a time.
 */
export function Navigator(props: NavigatorProps): HTMLUListElement {
  return createNavigator(props).element;
}

function flattenIds(items: ReadonlyArray<NavigatorItem | string>): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      if (item) out.push(item);
    } else {
      out.push(item.id, ...flattenIds(item.children ?? []));
    }
  }
  return out;
}

export type ScrollSpyHandle = {
  readonly select: (id: string) => void;
  readonly dispose: () => void;
};

function computeActiveSection(list: readonly string[], pinned: string | null): string | null {
  const threshold = window.innerHeight * 0.25;
  let active = list[0] ?? null;
  for (const id of list) {
    const element = document.getElementById(id);
    if (element && element.getBoundingClientRect().top <= threshold) active = id;
  }
  const atEnd =
    window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
  if (pinned && (atEnd || active === pinned)) return pinned;
  // Scrolled to the end, the last section is the one being read even though it cannot reach the threshold.
  if (atEnd && window.scrollY > 0) return list.at(-1) ?? active;
  return active;
}

function scrollToSection(id: string): void {
  const element = document.getElementById(id);
  if (element) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    element.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
    element.focus({ preventScroll: true });
  }
  window.history.replaceState(null, '', `#${id}`);
}

/**
 * Imperatively observes scroll position to track which in-page section is active.
 * Listeners are bound to `scope` when supplied and also torn down via `dispose()`.
 */
export function observeScrollSpy(
  itemsOrIds: ReadonlyArray<NavigatorItem | string>,
  onChange: (id: string | null) => void,
  scope?: Scope,
): ScrollSpyHandle {
  const list = flattenIds(itemsOrIds);
  const spyScope = scope ? scope.child() : createScope();
  let pinned: string | null = null;
  let frame = 0;
  let lastReported: string | null | undefined = undefined;

  const report = (next: string | null) => {
    if (next === lastReported) return;
    lastReported = next;
    onChange(next);
  };

  const measure = () => {
    frame = 0;
    report(computeActiveSection(list, pinned));
  };

  const schedule = () => {
    if (!frame && !spyScope.disposed) frame = window.requestAnimationFrame(measure);
  };

  const release = () => {
    pinned = null;
  };

  spyScope.listen(window, 'scroll', schedule, { passive: true });
  spyScope.listen(window, 'resize', schedule);
  spyScope.listen(window, 'wheel', release, { passive: true });
  spyScope.listen(window, 'touchstart', release, { passive: true });
  spyScope.listen(window, 'keydown', release);
  spyScope.onCleanup(() => {
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
  });
  schedule();

  return {
    select(id) {
      pinned = id;
      report(id);
      scrollToSection(id);
    },
    dispose() {
      spyScope.dispose();
    },
  };
}

/**
 * Tracks which in-page section is being read, for a Navigator. Selecting an item scrolls to it and
 * keeps it current even where the page cannot scroll it to the top (the last sections).
 */
export function bindScrollSpy(
  items: ReadonlyArray<NavigatorItem | string>,
  onChange?: (id: string | null) => void,
  scope?: Scope,
): {
  readonly current: string | null;
  readonly select: (id: string) => void;
  readonly signal: Signal<string | null>;
  readonly dispose: () => void;
} {
  const ids = flattenIds(items);
  const active = createSignal<string | null>(ids[0] ?? null);
  const handle = observeScrollSpy(
    ids,
    (next) => {
      active.set(next);
      onChange?.(next);
    },
    scope,
  );
  return {
    get current() {
      return active.get();
    },
    select: handle.select,
    signal: active,
    dispose: handle.dispose,
  };
}
