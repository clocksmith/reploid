import {
  el,
  nextId,
  setChildren,
  setStyle,
  type DomChild,
  type Scope,
} from '@reploid/poolday-dom';
import { createIconButton } from './buttons.js';
import {
  PAGE_TURN,
  cx,
  listen,
  onHiddenPage,
  restoreOpenerFocus,
  syncDataAttrs,
  type ControlHandle,
  type DataAttributes,
} from './internal.js';

export type DialogProps = {
  readonly title: string;
  readonly open: boolean;
  /** Called for Escape, the Close button and a backdrop dismissal. The caller sets `open` false. */
  readonly onClose: () => void;
  readonly closeLabel: string;
  readonly children: DomChild;
  /** Actions at the end of the pinned footer; the primary goes last. */
  readonly footer?: DomChild;
  /** The reason or status at the start of the footer, for example why the primary is disabled. */
  readonly footerStatus?: DomChild;
  /** `inline` shows the same shell in the page flow, for a panel or a design-page specimen. */
  readonly presentation?: 'modal' | 'inline';
  /** Keep an approval readable over changing content from the first frame. */
  readonly approval?: boolean;
  /** Stable hooks on the heading and the Close button, for tests and routing. */
  readonly headingData?: DataAttributes;
  readonly closeData?: DataAttributes;
  readonly data?: DataAttributes;
};

function shellClass(fixed: boolean, inline: boolean): string {
  return cx(
    'pool-dialog',
    'pool-surface',
    'pool-small',
    fixed && 'pool-dialog-fixed',
    inline && 'pool-dialog-inline',
  );
}

/**
 * Scrolls the dialog's body, and only the body, so the control that took focus at opening is in
 * view: a chosen row low in a long list (the model sheet on a phone) would otherwise sit below the fold.
 */
function revealInBody(dialog: HTMLDialogElement, control: HTMLElement): void {
  const body = dialog.querySelector('.pool-dialog-body');
  if (!(body instanceof HTMLElement) || !body.contains(control)) return;
  const area = body.getBoundingClientRect();
  const box = control.getBoundingClientRect();
  if (box.bottom > area.bottom) body.scrollTop += box.bottom - area.bottom;
  else if (box.top < area.top) body.scrollTop -= area.top - box.top;
}

type ShellDom = {
  update(props: DialogProps, prev: DialogProps | undefined): void;
  nodes(props: DialogProps): HTMLElement[];
};

function createShellDom(titleId: string, getProps: () => DialogProps): ShellDom {
  const heading = el('h2', { id: titleId });
  const closeButton = createIconButton({
    label: getProps().closeLabel,
    icon: 'close',
    onPress: () => getProps().onClose(),
    data: { 'data-dialog-close': true, ...getProps().closeData },
  });
  const header = el('header', { className: 'pool-dialog-header' }, heading, closeButton.element);
  const body = el('div', { className: 'pool-dialog-body' });
  const statusLine = el('p', { className: 'pool-status-line', role: 'status' });
  const footer = el('footer', { className: 'pool-dialog-footer' });

  const update = (next: DialogProps, prev: DialogProps | undefined) => {
    heading.textContent = next.title;
    syncDataAttrs(heading, prev?.headingData, next.headingData);
    closeButton.update({
      label: next.closeLabel,
      icon: 'close',
      onPress: () => getProps().onClose(),
      data: { 'data-dialog-close': true, ...next.closeData },
    });
    if (!prev || next.children !== prev.children) {
      setChildren(body, next.children);
    }
    if (!prev || next.footerStatus !== prev.footerStatus) {
      setChildren(statusLine, next.footerStatus);
    }
    if (next.footer !== undefined || next.footerStatus !== undefined) {
      if (!prev || next.footer !== prev.footer || footer.parentElement === null) {
        setChildren(footer, statusLine, next.footer);
      }
    }
  };

  const nodes = (props: DialogProps): HTMLElement[] =>
    props.footer !== undefined || props.footerStatus !== undefined
      ? [header, body, footer]
      : [header, body];

  return { update, nodes };
}

function trackVisibleViewport(dialog: HTMLDialogElement, scope: Scope | undefined): () => void {
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!viewport || !scope || scope.disposed) return () => {};
  const trackerScope = scope.child();

  const measure = () => {
    if (viewport.scale > 1.01) return;
    const height = Math.round(viewport.height);
    const below = Math.max(
      0,
      Math.round(window.innerHeight - viewport.offsetTop - viewport.height),
    );
    setStyle(dialog, {
      '--pool-param-visible-height': height ? `${height}px` : undefined,
      '--pool-param-visible-below': height ? `${below}px` : undefined,
    });
  };

  measure();
  trackerScope.listen(viewport, 'resize', measure);
  trackerScope.listen(viewport, 'scroll', measure);
  trackerScope.onCleanup(() => {
    setStyle(dialog, {
      '--pool-param-visible-height': undefined,
      '--pool-param-visible-below': undefined,
    });
  });

  return () => trackerScope.dispose();
}

function isBackdropClick(dialog: HTMLDialogElement, event: MouseEvent): boolean {
  if (event.target !== dialog || !dialog.open) return false;
  if (event.clientX === 0 && event.clientY === 0 && event.detail === 0) return false;
  const rect = dialog.getBoundingClientRect();
  const inside =
    rect.width > 0 &&
    rect.height > 0 &&
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  return !inside;
}

function focusDialogOnOpen(dialog: HTMLDialogElement): void {
  // A control marked `data-autofocus` (the one action a dialog offers) takes focus instead of Close.
  const initial = dialog.querySelector('[data-autofocus]');
  if (initial instanceof HTMLElement) {
    initial.focus({ preventScroll: true });
    revealInBody(dialog, initial);
    return;
  }
  const active = dialog.ownerDocument.activeElement;
  if (!active || !dialog.contains(active)) {
    const first = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    first?.focus({ preventScroll: true });
  }
}

function createInlineShell(
  initialProps: DialogProps,
  fixed: boolean,
): ControlHandle<HTMLElement, DialogProps> {
  let current = initialProps;
  const titleId = nextId('pool-dialog-title');
  const section = el('section', {
    role: 'dialog',
    attrs: { 'aria-modal': 'false', 'aria-labelledby': titleId },
  });
  const shell = createShellDom(titleId, () => current);

  const apply = (next: DialogProps, prev: DialogProps | undefined) => {
    section.className = shellClass(fixed, true);
    syncDataAttrs(section, prev?.data, next.data);
    shell.update(next, prev);
    setChildren(section, ...shell.nodes(next));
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

function bindDialogElementListeners(
  dialog: HTMLDialogElement,
  scope: Scope | undefined,
  onCancel: () => void,
  onNativeClose: () => void,
): void {
  let pointerDownOnBackdrop = false;
  const handlePointerDown = (event: MouseEvent) => {
    pointerDownOnBackdrop = isBackdropClick(dialog, event);
  };
  const handleCancel = (event: Event) => {
    event.preventDefault();
    onCancel();
  };
  const handleClick = (event: MouseEvent) => {
    const shouldClose = pointerDownOnBackdrop && isBackdropClick(dialog, event);
    pointerDownOnBackdrop = false;
    if (shouldClose) onCancel();
  };
  const handleClose = () => {
    pointerDownOnBackdrop = false;
    onNativeClose();
  };
  listen(scope, dialog, 'pointerdown', handlePointerDown as EventListener);
  listen(scope, dialog, 'cancel', handleCancel);
  listen(scope, dialog, 'click', handleClick as EventListener);
  listen(scope, dialog, 'close', handleClose);
}

function hasModalFooter(props: DialogProps | undefined): boolean {
  return Boolean(props && (props.footer !== undefined || props.footerStatus !== undefined));
}

function createOpenRetrier(shouldRetry: () => boolean, onConnected: () => void) {
  let pendingRafId: number | null = null;
  const cancel = () => {
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafId);
      pendingRafId = null;
    }
  };
  const schedule = (framesLeft = 5) => {
    const step = () => {
      pendingRafId = null;
      if (!shouldRetry()) return;
      onConnected();
      if (shouldRetry() && framesLeft > 0 && typeof requestAnimationFrame === 'function') {
        pendingRafId = requestAnimationFrame(() => schedule(framesLeft - 1));
      }
    };
    if (framesLeft === 5) queueMicrotask(step);
    else if (typeof requestAnimationFrame === 'function') {
      pendingRafId = requestAnimationFrame(step);
    }
  };
  return { cancel, schedule };
}

function showDialogElement(
  dialog: HTMLDialogElement,
  scope: Scope | undefined,
  onShown: () => void,
): Element | null {
  const hasShowModal = typeof dialog.showModal === 'function';
  const opener = dialog.ownerDocument.activeElement;
  if (hasShowModal) dialog.showModal();
  else dialog.setAttribute('open', '');
  focusDialogOnOpen(dialog);
  onShown();
  if (!hasShowModal && scope?.disposed) return null;
  return opener;
}

function teardownOpenDialog(
  dialog: HTMLDialogElement,
  opener: Element | null,
  closeNative: boolean,
  markClosing: () => void,
): void {
  if (closeNative && dialog.open) {
    // HTMLDialogElement.close() queues the `close` event asynchronously; keep the marker armed
    // until either the event fires or the dialog is reopened.
    markClosing();
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
  dialog.replaceChildren();
  restoreOpenerFocus(dialog, opener);
}

function createNativeCloseGuard() {
  let closingInternally = false;
  let suppressedStaleCloses = 0;
  return {
    markClosing: () => { closingInternally = true; },
    onReopen: () => {
      if (!closingInternally) return;
      suppressedStaleCloses += 1;
      closingInternally = false;
    },
    consumeExpectedClose: (): boolean => {
      if (suppressedStaleCloses > 0) {
        suppressedStaleCloses -= 1;
        return true;
      }
      if (closingInternally) {
        closingInternally = false;
        return true;
      }
      return false;
    },
  };
}

function createModalShell(
  scope: Scope | undefined,
  initialProps: DialogProps,
  fixed: boolean,
): ControlHandle<HTMLDialogElement, DialogProps> {
  let current = initialProps;
  let opener: Element | null = null;
  let stopViewport: (() => void) | null = null;
  let renderedOpen = false;
  const closeGuard = createNativeCloseGuard();
  const titleId = nextId('pool-dialog-title');
  const dialog = el('dialog', { attrs: { 'aria-labelledby': titleId } });
  const shell = createShellDom(titleId, () => current);

  const stopTracking = () => {
    retrier.cancel();
    stopViewport?.();
    stopViewport = null;
  };

  const openModal = () => {
    if (dialog.open || scope?.disposed) return;
    if (typeof dialog.showModal === 'function' && !dialog.isConnected) return;
    // A modal dialog on a hidden page would block the page that shows. It opens when its page does.
    if (onHiddenPage(dialog)) return;
    stopTracking();
    // Any queued native `close` task from a prior programmatic close must be ignored once re-opened.
    closeGuard.onReopen();
    opener = showDialogElement(dialog, scope, () => {
      stopViewport = trackVisibleViewport(dialog, scope);
    });
  };

  const retrier = createOpenRetrier(
    () => Boolean(current.open && !dialog.open && !scope?.disposed),
    () => { if (dialog.isConnected) openModal(); },
  );

  const finishClose = (closeNative: boolean) => {
    stopTracking();
    teardownOpenDialog(dialog, opener, closeNative, closeGuard.markClosing);
    opener = null;
  };

  const syncContentAndState = (next: DialogProps, prev: DialogProps | undefined) => {
    dialog.className = cx(shellClass(fixed, false), next.approval && 'pool-dialog-approval');
    syncDataAttrs(dialog, prev?.data, next.data);
    if (!next.open) {
      if (!renderedOpen && !dialog.open && opener === null) return;
      renderedOpen = false;
      finishClose(true);
      return;
    }
    shell.update(next, renderedOpen ? prev : undefined);
    if (!renderedOpen || hasModalFooter(next) !== hasModalFooter(prev)) {
      setChildren(dialog, ...shell.nodes(next));
      renderedOpen = true;
    }
    if (!dialog.open) {
      if (dialog.isConnected || typeof dialog.showModal !== 'function') openModal();
      else retrier.schedule();
    }
  };

  bindDialogElementListeners(dialog, scope, () => current.onClose(), () => {
    if (closeGuard.consumeExpectedClose()) return;
    renderedOpen = false;
    finishClose(false);
    if (current.open) current.onClose();
  });
  // Its owner still holds it open: leaving the page is no answer to what the dialog asks.
  listen(scope, dialog, PAGE_TURN, () => {
    if (!onHiddenPage(dialog)) syncContentAndState(current, undefined);
    else if (dialog.open) {
      renderedOpen = false;
      finishClose(true);
    }
  });
  scope?.onCleanup(() => (dialog.open ? finishClose(true) : stopTracking()));
  syncContentAndState(initialProps, undefined);

  return {
    element: dialog,
    update(next) {
      const prev = current;
      current = next;
      syncContentAndState(next, prev);
    },
  };
}

function createDialogShell(
  scope: Scope | undefined,
  props: DialogProps,
  fixed: boolean,
): ControlHandle<HTMLElement, DialogProps> {
  if (props.presentation === 'inline') {
    return createInlineShell(props, fixed);
  }
  return createModalShell(scope, props, fixed);
}

/** Creates an updatable Dialog handle preserving the dialog element across open updates. */
export function createDialog(
  scope: Scope | undefined,
  props: DialogProps,
): ControlHandle<HTMLElement, DialogProps> {
  return createDialogShell(scope, props, false);
}

/** A bounded decision or confirmation: header, scrolling body, footer with the reason then the actions. */
export function Dialog(props: DialogProps, scope?: Scope): HTMLElement {
  return createDialog(scope, props).element;
}

/** Creates an updatable Sheet handle preserving the dialog element across open updates. */
export function createSheet(
  scope: Scope | undefined,
  props: DialogProps,
): ControlHandle<HTMLElement, DialogProps> {
  return createDialogShell(scope, props, true);
}

/**
 * A picker over live data (the model sheet). Its height is fixed at first paint, so rows that
 * arrive while it is open never move the footer. Narrow screens show it as a bottom sheet.
 */
export function Sheet(props: DialogProps, scope?: Scope): HTMLElement {
  return createSheet(scope, props).element;
}
