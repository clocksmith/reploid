import {
  el,
  nextId,
  setAttr,
  setChildren,
  setStyle,
  type DomChild,
  type Scope,
} from '@reploid/poolday-dom';
import { createIconButton } from './buttons.js';
import { Icon, type IconName } from './icon.js';
import {
  announcePageTurn,
  cx,
  dataProps,
  listen,
  restoreOpenerFocus,
  syncDataAttrs,
  type ControlHandle,
  type DataAttributes,
} from './internal.js';

// Below this visual-viewport height (a short phone, or one with its keyboard open) the frame is compact.
const COMPACT_HEIGHT = 600;
// An on-screen keyboard hides at least this much of the window. Browser toolbars hide less.
const KEYBOARD_HEIGHT = 160;

export type WorkspaceProps = {
  /** A page that scrolls in its main column (the specialist routes), instead of a fixed conversation. */
  readonly scroll?: boolean;
  /** Which drawers are open. */
  readonly startOpen?: boolean;
  readonly endOpen?: boolean;
  readonly bar: DomChild;
  /** The start-side drawer (Threads). */
  readonly start?: DomChild;
  /** The end-side drawer (details). */
  readonly end?: DomChild;
  /** The phone's destinations, along the bottom edge. They give way to an open keyboard. */
  readonly tabs?: DomChild;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type WorkspaceBarProps = {
  readonly label: string;
  readonly brand?: DomChild;
  readonly lead?: DomChild;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type WorkspaceHeaderProps = {
  readonly label: string;
  readonly start: DomChild;
  readonly end?: DomChild;
  readonly covered?: boolean;
  readonly data?: DataAttributes;
};

export type BarButtonProps = {
  readonly icon: IconName;
  readonly label: string;
  readonly href: string;
  readonly onPress: () => void;
  readonly current?: boolean;
  readonly controls?: string;
  readonly data?: DataAttributes;
};

export type TabBarProps = {
  readonly label: string;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type TabBarLinkProps = {
  readonly icon: IconName;
  readonly label: string;
  readonly href: string;
  readonly onPress: () => void;
  readonly current?: boolean;
  /** Something is running there: a dot beside the icon, and these words for a screen reader. */
  readonly mark?: string | null;
  readonly data?: DataAttributes;
};

export type WorkspacePageProps = {
  readonly shown: boolean;
  /** The page scrolls as a whole; otherwise its content fills the height and scrolls inside. */
  readonly scroll?: boolean;
  /** Which part of the page shows. Each part starts at its top and keeps its own place. */
  readonly part?: string;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type DrawerProps = {
  /** A stable hook on the Close button, for tests and routing. */
  readonly closeData?: DataAttributes;
  readonly id?: string;
  readonly side: 'start' | 'end';
  readonly title: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly closeLabel: string;
  readonly children: DomChild;
  /** Stays below the scrolling body: where else this drawer leads. */
  readonly footer?: DomChild;
  readonly data?: DataAttributes;
};

/** Whether an open drawer lies over the whole main column. Layout boxes, because a drawer is still sliding in as it opens. */
function computeCoveredMain(frame: HTMLElement, main: HTMLElement): boolean {
  const end = main.offsetLeft + main.offsetWidth;
  return [...frame.querySelectorAll<HTMLElement>(':scope > .pool-drawer:not([hidden])')].some((drawer) =>
    drawer.offsetWidth > 0 && drawer.offsetLeft <= main.offsetLeft + 1 && drawer.offsetLeft + drawer.offsetWidth >= end - 1);
}

function applyInertState(element: HTMLElement, inert: boolean): void {
  element.inert = inert;
  setAttr(element, 'inert', inert ? '' : undefined);
}

function observeDirectDrawers(frame: HTMLDivElement, observer: MutationObserver, onChildList: () => void): void {
  observer.disconnect();
  observer.observe(frame, { childList: true });
  for (const child of frame.children) {
    if (child.classList.contains('pool-drawer')) {
      observer.observe(child, { attributes: true, attributeFilter: ['hidden'] });
    }
  }
  onChildList();
}

function attachWorkspaceObservers(
  scope: Scope | undefined,
  frame: HTMLDivElement,
  measureHeight: () => void,
  measureCovered: () => void,
): void {
  if (!scope) return;
  scope.listen(window, 'resize', () => {
    measureHeight();
    measureCovered();
  });
  const viewport = window.visualViewport;
  if (viewport) {
    scope.listen(viewport, 'resize', measureHeight);
    scope.listen(viewport, 'scroll', measureHeight);
  }
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) {
        observeDirectDrawers(frame, observer, measureCovered);
      } else {
        measureCovered();
      }
    });
    observeDirectDrawers(frame, observer, () => {});
    scope.onCleanup(() => observer.disconnect());
  }
}

/**
 * Creates an updatable Workspace handle preserving the frame, main column, and viewport/drawer observers.
 */
function workspaceFrameChanged(
  next: WorkspaceProps,
  prev: WorkspaceProps | undefined,
  main: HTMLElement,
  frame: HTMLElement,
): boolean {
  return (
    !prev ||
    next.bar !== prev.bar ||
    next.start !== prev.start ||
    next.end !== prev.end ||
    next.tabs !== prev.tabs ||
    main.parentElement !== frame
  );
}

export function createWorkspace(
  scope: Scope | undefined,
  initialProps: WorkspaceProps,
): ControlHandle<HTMLDivElement, WorkspaceProps> {
  let current = initialProps;
  const main = el('main', { className: 'pool-workspace-main' });
  const frame = el('div', { className: 'pool-workspace' });

  const measureHeight = () => {
    if (typeof window === 'undefined') return;
    const viewport = window.visualViewport;
    if (viewport && viewport.scale > 1.01) return;
    const next = Math.round(viewport?.height || window.innerHeight);
    setStyle(frame, { '--pool-param-workspace-height': `${next}px` });
    setAttr(frame, 'data-compact', next <= COMPACT_HEIGHT ? '' : undefined);
    setAttr(frame, 'data-keyboard', window.innerHeight - next >= KEYBOARD_HEIGHT ? '' : undefined);
  };

  const measureCovered = () => {
    const covered = computeCoveredMain(frame, main);
    applyInertState(main, covered);
    setAttr(main, 'data-covered', covered ? '' : undefined);
  };

  const apply = (next: WorkspaceProps, prev: WorkspaceProps | undefined) => {
    setAttr(frame, 'data-start-open', next.startOpen ? '' : undefined);
    setAttr(frame, 'data-end-open', next.endOpen ? '' : undefined);
    syncDataAttrs(frame, prev?.data, next.data);
    main.className = cx('pool-workspace-main', next.scroll && 'pool-workspace-scroll');
    if (!prev || next.children !== prev.children) {
      setChildren(main, next.children);
    }
    const frameChanged = workspaceFrameChanged(next, prev, main, frame);
    if (frameChanged) {
      setChildren(frame, next.bar, next.start, next.end, main, next.tabs);
    }
    if (frameChanged || next.startOpen !== prev?.startOpen || next.endOpen !== prev?.endOpen) {
      measureCovered();
    }
  };

  attachWorkspaceObservers(scope, frame, measureHeight, measureCovered);
  measureHeight();
  apply(initialProps, undefined);

  return {
    element: frame,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/**
 * The application frame: one bar, the main column, two side drawers and, on phones, the destinations
 * along the bottom edge. On wide screens an open drawer is a pane with its own column beside the main
 * one; on phones it lies over the main column and leaves the bottom destinations in reach.
 */
export function Workspace(props: WorkspaceProps, scope?: Scope): HTMLDivElement {
  return createWorkspace(scope, props).element;
}

/** Creates an updatable WorkspaceBar handle preserving the `<nav>` element across updates. */
export function createWorkspaceBar(
  _scope: Scope | undefined,
  initialProps: WorkspaceBarProps,
): ControlHandle<HTMLElement, WorkspaceBarProps> {
  let current = initialProps;
  const nav = el('nav', { className: 'pool-workspace-bar pool-surface' });
  const brandEl = el('div', { className: 'pool-workspace-brand' });
  const leadEl = el('div', { className: 'pool-workspace-bar-lead' });
  const endEl = el('div', { className: 'pool-workspace-bar-end' });

  const apply = (next: WorkspaceBarProps, prev: WorkspaceBarProps | undefined) => {
    setAttr(nav, 'aria-label', next.label);
    syncDataAttrs(nav, prev?.data, next.data);
    if (!prev || !Object.is(next.brand, prev.brand)) setChildren(brandEl, next.brand);
    if (!prev || !Object.is(next.lead, prev.lead)) setChildren(leadEl, next.lead);
    if (!prev || !Object.is(next.children, prev.children)) setChildren(endEl, next.children);
    setChildren(nav, next.brand ? brandEl : null, leadEl, endEl);
  };

  apply(initialProps, undefined);

  return {
    element: nav,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/** The desktop header. Its destinations are ordinary links. */
export function WorkspaceBar(props: WorkspaceBarProps, scope?: Scope): HTMLElement {
  return createWorkspaceBar(scope, props).element;
}

/** A phone page's header. `covered` keeps its controls out of tab order while something lies over it. */
export function WorkspaceHeader({
  label,
  start,
  end,
  covered = false,
  data,
}: WorkspaceHeaderProps): HTMLElement {
  const nav = el(
    'nav',
    {
      className: 'pool-workspace-bar pool-workspace-header',
      attrs: { 'aria-label': label, ...dataProps(data) },
    },
    el('div', { className: 'pool-workspace-header-start' }, start),
    end,
  );
  applyInertState(nav, covered);
  return nav;
}

/**
 * A destination in the workspace bar: an icon and its label.
 * It is a link to its address, so it opens in a new tab as a link does; a plain click calls `onPress`.
 */
export function BarButton({
  icon,
  label,
  href,
  onPress,
  current = false,
  controls,
  data,
}: BarButtonProps): HTMLAnchorElement {
  return el(
    'a',
    {
      className: 'pool-button btn-ghost pool-plain pool-bar-button',
      href,
      attrs: {
        'aria-current': current && !controls ? 'page' : undefined,
        'aria-controls': controls,
        'aria-expanded': controls ? current : undefined,
        ...dataProps(data),
      },
      on: {
        click: (event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
          }
          event.preventDefault();
          onPress();
        },
      },
    },
    Icon({ name: icon }),
    el('span', { className: 'pool-bar-label' }, label),
  );
}

/** Creates an updatable link in the phone's bottom bar: an icon over its label. */
export function createTabBarLink(initialProps: TabBarLinkProps): ControlHandle<HTMLAnchorElement, TabBarLinkProps> {
  let current = initialProps;
  const label = el('span', { className: 'pool-tab-label' }, initialProps.label);
  const dot = el('span', { className: 'pool-tab-mark', attrs: { 'aria-hidden': 'true' } });
  const element = el(
    'a',
    {
      className: 'pool-plain pool-tab',
      on: {
        click: (event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          current.onPress();
        },
      },
    },
    el('span', { className: 'pool-tab-icon' }, Icon({ name: initialProps.icon }), dot),
    label,
  );
  const apply = (next: TabBarLinkProps, prev: TabBarLinkProps | undefined) => {
    setAttr(element, 'href', next.href);
    setAttr(element, 'aria-current', next.current ? 'page' : undefined);
    setAttr(element, 'aria-label', next.mark ? `${next.label}, ${next.mark}` : undefined);
    if (label.textContent !== next.label) label.textContent = next.label;
    dot.hidden = !next.mark;
    syncDataAttrs(element, prev?.data, next.data);
  };
  apply(initialProps, undefined);
  return {
    element,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/** One destination in the phone's bottom bar. */
export function TabBarLink(props: TabBarLinkProps): HTMLAnchorElement {
  return createTabBarLink(props).element;
}

/** The phone's destinations along the bottom edge, equal in width and within reach of a thumb. */
export function TabBar({ label, children, data }: TabBarProps): HTMLElement {
  return el('nav', { className: 'pool-tab-bar', attrs: { 'aria-label': label, ...dataProps(data) } }, children);
}

/**
 * Creates one destination page of the main column. It stays mounted while another page shows, so its
 * controls, drafts and scroll position survive; while hidden it takes no focus, is not announced and
 * holds no open dialog, which would block the page that shows.
 */
export function createWorkspacePage(initialProps: WorkspacePageProps): ControlHandle<HTMLDivElement, WorkspacePageProps> {
  let current = initialProps;
  const places = new Map<string, number>();
  // Recorded as the person scrolls, and once more as the page leaves: a hidden page, or one whose part just changed,
  // no longer knows where it was.
  const element = el('div', {
    on: { scroll: () => { if (current.scroll && !element.hidden) places.set(current.part ?? '', element.scrollTop); } },
  });
  const apply = (next: WorkspacePageProps, prev: WorkspacePageProps | undefined) => {
    element.className = cx('pool-workspace-page', next.scroll && 'pool-workspace-scroll');
    syncDataAttrs(element, prev?.data, next.data);
    if (!prev || next.children !== prev.children) setChildren(element, next.children);
    const turned = !prev || next.shown !== prev.shown;
    if (prev?.shown && !next.shown && prev.scroll) places.set(prev.part ?? '', element.scrollTop);
    if (turned) {
      element.hidden = !next.shown;
      applyInertState(element, !next.shown);
      announcePageTurn(element);
    }
    if (prev && next.shown && next.scroll && (turned || next.part !== prev.part)) {
      element.scrollTop = places.get(next.part ?? '') ?? 0;
    }
  };
  apply(initialProps, undefined);
  return {
    element,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/** One destination page of the main column (see createWorkspacePage). */
export function WorkspacePage(props: WorkspacePageProps): HTMLDivElement {
  return createWorkspacePage(props).element;
}

function findDrawerOpener(section: HTMLElement, id: string | undefined): Element | null {
  const doc = section.ownerDocument;
  const active = doc.activeElement;
  if (active && active !== doc.body && !section.contains(active)) return active;
  if (!id) return null;
  // The phone header may already be inert when this runs. Its control still identifies the drawer.
  return (
    [...doc.querySelectorAll('button[aria-controls], a[aria-controls]')].find(
      (control) => control.getAttribute('aria-controls') === id,
    ) ?? null
  );
}

function shouldHandleDrawerEscape(
  section: HTMLElement,
  event: KeyboardEvent,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('dialog')) return false;
  const doc = section.ownerDocument;
  // Escape dismisses the browser's top-layer help before the containing drawer.
  if (
    typeof HTMLElement.prototype.hidePopover === 'function' &&
    doc.querySelector('[popover]:popover-open')
  ) {
    return false;
  }
  const inside = Boolean(target && section.contains(target));
  const overlay = Boolean(
    section.parentElement?.querySelector(':scope > .pool-workspace-main[data-covered]'),
  );
  const inOtherDrawer = !inside && Boolean(target?.closest('.pool-drawer'));
  return inside || (overlay && !inOtherDrawer);
}

function syncDrawerAttributes(
  section: HTMLElement,
  next: DrawerProps,
  prevData: DataAttributes | undefined,
): void {
  setAttr(section, 'id', next.id);
  section.className = cx(
    'pool-drawer',
    next.side === 'start' ? 'pool-drawer-start' : 'pool-drawer-end',
    'pool-surface',
  );
  section.hidden = !next.open;
  syncDataAttrs(section, prevData, next.data);
}

function syncDrawerFooter(
  section: HTMLElement,
  footerEl: HTMLDivElement,
  nextFooter: DomChild,
  prevFooter: DomChild | undefined,
  hasPrev: boolean,
): void {
  if (nextFooter !== undefined) {
    if (!hasPrev || nextFooter !== prevFooter) setChildren(footerEl, nextFooter);
    if (footerEl.parentElement !== section) section.appendChild(footerEl);
  } else if (footerEl.parentElement === section) {
    footerEl.remove();
  }
}

/**
 * Creates an updatable Drawer handle preserving the panel, heading, and body across open/close updates.
 */
export function createDrawer(
  scope: Scope | undefined,
  initialProps: DrawerProps,
): ControlHandle<HTMLElement, DrawerProps> {
  let current = initialProps;
  let wasOpen = initialProps.open;
  let opener: Element | null = null;

  const titleId = nextId('pool-drawer-title');
  const heading = el('h2', { className: 'pool-heading', id: titleId, tabIndex: -1 });
  const closeButton = createIconButton({
    label: initialProps.closeLabel,
    icon: 'close',
    onPress: () => current.onClose(),
    data: { 'data-drawer-close': true, ...initialProps.closeData },
  });
  const header = el('header', { className: 'pool-drawer-header' }, heading, closeButton.element);
  const body = el('div', { className: 'pool-drawer-body' });
  const footerEl = el('div', { className: 'pool-drawer-footer' });
  const section = el('section', { attrs: { 'aria-labelledby': titleId } }, header, body);

  listen(scope, section.ownerDocument, 'keydown', (event: Event) => {
    const kb = event as KeyboardEvent;
    if (current.open && shouldHandleDrawerEscape(section, kb)) {
      kb.preventDefault();
      current.onClose();
    }
  });

  const syncOpenTransition = (next: DrawerProps) => {
    if (next.open && !wasOpen) {
      opener = findDrawerOpener(section, next.id);
      heading.focus({ preventScroll: true });
    } else if (!next.open && wasOpen) {
      restoreOpenerFocus(section, opener);
      opener = null;
    }
    wasOpen = next.open;
  };

  const apply = (next: DrawerProps, prev: DrawerProps | undefined) => {
    syncDrawerAttributes(section, next, prev?.data);
    heading.textContent = next.title;
    closeButton.update({
      label: next.closeLabel,
      icon: 'close',
      onPress: () => current.onClose(),
      data: { 'data-drawer-close': true, ...next.closeData },
    });
    if (!prev || next.children !== prev.children) setChildren(body, next.children);
    syncDrawerFooter(section, footerEl, next.footer, prev?.footer, Boolean(prev));
    syncOpenTransition(next);
  };

  apply(initialProps, undefined);

  return {
    element: section,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/**
 * A side panel of the workspace: a heading with Close, then a scrolling body. Its content stays
 * mounted while it is closed, so drafts and scroll positions inside it survive.
 */
export function Drawer(props: DrawerProps, scope?: Scope): HTMLElement {
  return createDrawer(scope, props).element;
}
