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
  cx,
  dataProps,
  listen,
  restoreOpenerFocus,
  syncDataAttrs,
  type ControlHandle,
  type DataAttributes,
} from './internal.js';

// Below this visual-viewport height (a phone with its keyboard open) the frame is compact.
const COMPACT_HEIGHT = 600;

export type WorkspaceProps = {
  /** A page that scrolls in its main column (the specialist routes), instead of a fixed conversation. */
  readonly scroll?: boolean;
  /** Which drawers are open. */
  readonly startOpen?: boolean;
  readonly endOpen?: boolean;
  readonly bar: DomChild;
  /** The start-side drawer (Threads). */
  readonly start?: DomChild;
  /** The end-side drawer (details, Computers, Settings). */
  readonly end?: DomChild;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type WorkspaceBarProps = {
  readonly label: string;
  readonly compactLabel?: string | undefined;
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

function computeCoveredMain(frame: HTMLElement, main: HTMLElement): boolean {
  const area = main.getBoundingClientRect();
  return [...frame.querySelectorAll(':scope > .pool-drawer:not([hidden])')].some((drawer) => {
    const box = drawer.getBoundingClientRect();
    return box.width > 0 && box.left <= area.left + 1 && box.right >= area.right - 1;
  });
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
      setChildren(frame, next.bar, next.start, next.end, main);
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
 * The application frame: one bar of destinations, the main column and two side drawers. The bar is
 * a compact header on wide screens and a Menu on phones. On wide screens an open drawer is a pane
 * with its own column beside the main one; on phones it lies over the main column.
 */
export function Workspace(props: WorkspaceProps, scope?: Scope): HTMLDivElement {
  return createWorkspace(scope, props).element;
}

function buildCompactBarPopover(
  popoverScope: Scope | null,
  compactLabel: string,
  leadEl: HTMLDivElement,
  endEl: HTMLDivElement,
): readonly [HTMLButtonElement, HTMLDivElement] {
  const menuId = nextId('pool-workspace-menu');
  const trigger = el(
    'button',
    {
      type: 'button',
      className: 'pool-button btn-ghost',
      popoverTarget: menuId,
      attrs: { 'aria-controls': menuId, 'data-workspace-menu': '' },
    },
    Icon({ name: 'menu' }),
    compactLabel,
  );
  const links = el(
    'div',
    { id: menuId, popover: 'auto', className: 'pool-navigation-links pool-surface' },
    leadEl,
    endEl,
  );
  const onCaptureClick = (event: MouseEvent) => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element) || !event.target.closest('a[href]')) return;
    links.hidePopover?.();
    trigger.focus({ preventScroll: true });
  };
  listen(popoverScope ?? undefined, links, 'click', onCaptureClick as EventListener, { capture: true });
  if (popoverScope) {
    const closePopover = () => links.hidePopover?.();
    popoverScope.listen(window, 'popstate', closePopover);
    popoverScope.listen(window, 'pagehide', closePopover);
  }
  return [trigger, links] as const;
}

function mountDesktopBar(
  nav: HTMLElement,
  brandEl: HTMLDivElement,
  leadEl: HTMLDivElement,
  endEl: HTMLDivElement,
  hasBrand: boolean,
): void {
  setChildren(nav, ...(hasBrand ? [brandEl] : []), leadEl, endEl);
}

/** Creates an updatable WorkspaceBar handle preserving the `<nav>` element across layout switches. */
export function createWorkspaceBar(
  scope: Scope | undefined,
  initialProps: WorkspaceBarProps,
): ControlHandle<HTMLElement, WorkspaceBarProps> {
  let current = initialProps;
  let popoverScope: Scope | null = null;
  let builtCompact: boolean | null = null;
  const nav = el('nav');
  const brandEl = el('div', { className: 'pool-workspace-brand' });
  const leadEl = el('div', { className: 'pool-workspace-bar-lead' });
  const endEl = el('div', { className: 'pool-workspace-bar-end' });

  const disposePopover = (): void => {
    popoverScope?.dispose();
    popoverScope = null;
  };
  scope?.onCleanup(disposePopover);

  const syncLayout = (next: WorkspaceBarProps, prev: WorkspaceBarProps | undefined) => {
    const isCompact = Boolean(next.compactLabel);
    const brandPresenceChanged = Boolean(next.brand) !== Boolean(prev?.brand);
    if (!isCompact) {
      if (builtCompact !== false || brandPresenceChanged) {
        disposePopover();
        builtCompact = false;
        mountDesktopBar(nav, brandEl, leadEl, endEl, Boolean(next.brand));
      }
      return;
    }
    if (builtCompact === true && next.compactLabel === prev?.compactLabel && !brandPresenceChanged) return;
    disposePopover();
    popoverScope = scope && !scope.disposed ? scope.child() : null;
    builtCompact = true;
    const popoverNodes = buildCompactBarPopover(popoverScope, next.compactLabel!, leadEl, endEl);
    setChildren(nav, ...popoverNodes, ...(next.brand ? [brandEl] : []));
  };

  const apply = (next: WorkspaceBarProps, prev: WorkspaceBarProps | undefined) => {
    nav.className = cx('pool-workspace-bar', next.compactLabel ? 'pool-workspace-menu' : 'pool-surface');
    setAttr(nav, 'aria-label', next.label);
    syncDataAttrs(nav, prev?.data, next.data);
    if (!prev || !Object.is(next.brand, prev.brand)) setChildren(brandEl, next.brand);
    if (!prev || !Object.is(next.lead, prev.lead)) setChildren(leadEl, next.lead);
    if (!prev || !Object.is(next.children, prev.children)) setChildren(endEl, next.children);
    syncLayout(next, prev);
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

/** A compact desktop header or one phone disclosure. Its destinations are ordinary links in both layouts. */
export function WorkspaceBar(props: WorkspaceBarProps, scope?: Scope): HTMLElement {
  return createWorkspaceBar(scope, props).element;
}

/** A phone page's header: keep its controls out of tab order while a drawer covers it. */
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
