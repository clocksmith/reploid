import {
  el,
  nextId,
  setAttr,
  setChildren,
  type DomChild,
  type Scope,
} from '@reploid/poolday-dom';
import { Icon, IconGlyph, type IconName } from './icon.js';
import { cx, dataProps, syncDataAttrs, syncFocusSignal, type ControlHandle, type DataAttributes } from './internal.js';
import { createDisclosure } from './rows.js';

// Within this distance of the end, a reader is following the answer.
const NEAR_BOTTOM = 80;

export type TranscriptProps = {
  readonly label: string;
  /** The conversation shown; its scroll position is kept when it changes. */
  readonly conversation: string | null;
  readonly children: DomChild;
  /**
   * Shown at the end of the scrolling frame, outside the message log (it is not announced as output): suggestions for
   * an empty conversation. It scrolls with the messages, so the composer below never covers it.
   */
  readonly footer?: DomChild;
  /** Stable hooks on the message log itself (the scrolling frame takes `data`). */
  readonly logData?: DataAttributes;
  readonly data?: DataAttributes;
};

export type ConversationLayoutProps = {
  readonly transcript: DomChild;
  readonly notices?: DomChild;
  readonly composer: DomChild;
  /** Stable hooks on the composer's region, whose box stays put while drawers open. */
  readonly composerData?: DataAttributes;
  readonly data?: DataAttributes;
};

export type MessageRowProps = {
  readonly role: 'user' | 'assistant';
  /** A short line above an answer that has no text yet ("Thinking…"); omit otherwise. */
  readonly author?: string;
  readonly children?: DomChild;
  readonly footer?: DomChild;
  readonly data?: DataAttributes;
};

export type MessageTextProps = {
  readonly label: string;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type StatusDotProps = {
  readonly state: 'ready' | 'waiting' | 'unavailable';
  readonly phase?: 'preparing' | 'thinking' | 'writing';
  readonly data?: DataAttributes;
};

export type SelectorButtonProps = {
  /** Focuses the control each time this number changes (after its picker closes). */
  readonly focusSignal?: number;
  /** The accessible name: what is chosen and its availability. */
  readonly label: string;
  readonly status?: 'ready' | 'waiting' | 'unavailable';
  readonly parts: ReadonlyArray<{ readonly text: string; readonly data?: DataAttributes }>;
  /** Shown instead of the parts while nothing is chosen. */
  readonly placeholder?: string;
  /** Short visible name in a compact toolbar; the accessible name still identifies the current selection. */
  readonly compactLabel?: string | undefined;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly describedBy?: string;
  readonly activity?: 'idle' | 'ready';
  readonly data?: DataAttributes;
};

export type ReadoutItem = {
  readonly icon: IconName;
  readonly text: string;
  readonly title: string | null;
  readonly data?: DataAttributes;
};

export type ReadoutProps = {
  readonly items: ReadonlyArray<ReadoutItem>;
  readonly data?: DataAttributes;
};

export type MenuItem = {
  readonly label: string;
  readonly onPress: () => void;
  readonly data?: DataAttributes;
};

export type MenuProps = {
  readonly label: string;
  readonly items: ReadonlyArray<MenuItem>;
  readonly data?: DataAttributes;
};

export type ThreadItemProps = {
  readonly title: string;
  readonly digest: string;
  readonly monogram: string;
  readonly time: string;
  /** The time of the last activity, as an ISO date for the time element and its tooltip. */
  readonly timestamp?: { readonly iso: string; readonly title: string } | null;
  readonly mark?: 'working' | 'unread' | 'attention' | null;
  readonly activity?: 'idle' | 'executing';
  readonly current?: boolean;
  readonly label: string;
  readonly onPress: () => void;
  readonly menu?: DomChild;
  readonly data?: DataAttributes;
};

export type ToolbarProps = {
  readonly label?: string;
  readonly children: DomChild;
  readonly data?: DataAttributes;
  readonly compact?: boolean;
};

function hasRenderableChild(value: DomChild): boolean {
  return value !== undefined && value !== null && value !== false;
}

function attachTranscriptObservers(
  scope: Scope | undefined,
  scroller: HTMLDivElement,
  logEl: HTMLDivElement,
  onScroll: () => void,
  follow: () => void,
): void {
  if (scope) {
    scope.listen(scroller, 'scroll', onScroll, { passive: true });
    if (typeof ResizeObserver === 'function') {
      const resize = new ResizeObserver(follow);
      resize.observe(logEl);
      resize.observe(scroller);
      scope.onCleanup(() => resize.disconnect());
    } else if (typeof MutationObserver === 'function') {
      const mutation = new MutationObserver(follow);
      mutation.observe(logEl, { childList: true, subtree: true, characterData: true });
      scope.onCleanup(() => mutation.disconnect());
    }
  } else {
    scroller.addEventListener('scroll', onScroll, { passive: true });
  }
}

function syncTranscriptFooter(
  scroller: HTMLDivElement,
  footerEl: HTMLDivElement,
  nextFooter: DomChild,
  prevFooter: DomChild | undefined,
  hasPrev: boolean,
): void {
  if (hasRenderableChild(nextFooter)) {
    if (!hasPrev || nextFooter !== prevFooter) setChildren(footerEl, nextFooter);
    if (footerEl.parentElement !== scroller) scroller.appendChild(footerEl);
  } else if (footerEl.parentElement === scroller) {
    footerEl.remove();
  }
}

/**
 * Creates an updatable Transcript handle preserving scroll state per conversation and sticky bottom pinning.
 */
export function createTranscript(
  scope: Scope | undefined,
  initialProps: TranscriptProps,
): ControlHandle<HTMLDivElement, TranscriptProps> {
  let current = initialProps;
  const positions = new Map<string | null, number>();
  let shown: string | null | undefined = undefined;
  let nearBottom = true;
  let lastTop = 0;
  let bottom = 0;

  const logEl = el('div', {
    className: 'pool-transcript-log',
    role: 'log',
    attrs: { 'aria-live': 'polite' },
  });
  const footerEl = el('div', { className: 'pool-transcript-footer' });
  const scroller = el('div', { className: 'pool-transcript' }, logEl);

  const onScroll = () => {
    lastTop = scroller.scrollTop;
    nearBottom = bottom - lastTop < NEAR_BOTTOM;
  };

  // New output keeps a reader at the bottom there, unless they are selecting text.
  const follow = () => {
    const selection = scroller.ownerDocument.getSelection?.();
    const selecting = Boolean(
      selection && !selection.isCollapsed && scroller.contains(selection.anchorNode),
    );
    bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (nearBottom && !selecting) {
      scroller.scrollTop = bottom;
      lastTop = scroller.scrollTop;
    }
  };

  const syncConversation = (nextConversation: string | null) => {
    if (shown !== nextConversation) {
      if (shown !== undefined) positions.set(shown, lastTop);
      shown = nextConversation;
      scroller.scrollTop = positions.get(nextConversation) ?? scroller.scrollHeight;
      bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      lastTop = scroller.scrollTop;
      nearBottom = bottom - lastTop < NEAR_BOTTOM;
      return;
    }
    if (typeof ResizeObserver !== 'function') follow();
  };

  const apply = (next: TranscriptProps, prev: TranscriptProps | undefined) => {
    syncDataAttrs(scroller, prev?.data, next.data);
    setAttr(logEl, 'aria-label', next.label);
    syncDataAttrs(logEl, prev?.logData, next.logData);
    if (!prev || next.children !== prev.children) setChildren(logEl, next.children);
    syncTranscriptFooter(scroller, footerEl, next.footer, prev?.footer, Boolean(prev));
    syncConversation(next.conversation);
  };

  attachTranscriptObservers(scope, scroller, logEl, onScroll, follow);
  apply(initialProps, undefined);

  return {
    element: scroller,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/**
 * The scrolling transcript. It keeps a reader at the bottom while new output arrives, leaves one
 * who scrolled up (or is selecting text) where they are, and remembers each conversation's
 * position, so returning to a conversation returns to where it was read.
 */
export function Transcript(props: TranscriptProps, scope?: Scope): HTMLDivElement {
  return createTranscript(scope, props).element;
}

/**
 * The conversation column: the transcript fills the height and scrolls, notices sit under it, and
 * the composer stays at the bottom. Everything shares one reading width, centred in the main column.
 */
export function ConversationLayout({
  transcript,
  notices,
  composer,
  composerData,
  data,
}: ConversationLayoutProps): HTMLElement {
  const noticesEl = hasRenderableChild(notices)
    ? el('div', { className: 'pool-conversation-notices pool-stack pool-gap-sm' }, notices)
    : null;
  const composerEl = el(
    'footer',
    { className: 'pool-conversation-composer', attrs: dataProps(composerData) },
    composer,
  );
  return el(
    'section',
    { className: 'pool-conversation', attrs: dataProps(data) },
    transcript,
    noticesEl,
    composerEl,
  );
}

/** Creates an updatable MessageRow handle preserving the article element. */
export function createMessageRow(
  initialProps: MessageRowProps,
): ControlHandle<HTMLElement, MessageRowProps> {
  let current = initialProps;
  const element = el('article', null);

  const apply = (next: MessageRowProps, prev: MessageRowProps | undefined) => {
    element.className = cx(
      'pool-message',
      next.role === 'user' ? 'pool-message-user pool-reveal-host' : 'pool-message-assistant',
    );
    syncDataAttrs(element, prev?.data, next.data);
    const authorEl = next.author
      ? el('span', { className: 'pool-small pool-muted' }, next.author)
      : null;
    const footerEl = hasRenderableChild(next.footer)
      ? el(
          'div',
          { className: 'pool-message-footer pool-row pool-gap-sm pool-small pool-muted' },
          next.footer,
        )
      : null;
    setChildren(element, authorEl, next.children, footerEl);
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

/**
 * One message: the person's on an inset bubble at the end of the column, an answer across the
 * column as reading text. `footer` holds its activity, measurements and actions.
 */
export function MessageRow(props: MessageRowProps): HTMLElement {
  return createMessageRow(props).element;
}

/** Creates an updatable MessageText handle preserving the container element. */
export function createMessageText(
  initialProps: MessageTextProps,
): ControlHandle<HTMLDivElement, MessageTextProps> {
  let current = initialProps;
  const element = el('div', { className: 'pool-message-text pool-well pool-body' });

  const apply = (next: MessageTextProps, prev: MessageTextProps | undefined) => {
    setAttr(element, 'aria-label', next.label);
    syncDataAttrs(element, prev?.data, next.data);
    if (!prev || next.children !== prev.children) {
      setChildren(element, next.children);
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

/** The person's words on the inset bubble, kept as typed. */
export function MessageText(props: MessageTextProps): HTMLDivElement {
  return createMessageText(props).element;
}

export type ThinkingDisclosureProps = {
  readonly summary: string;
  readonly text: string;
  readonly streaming: boolean;
  /** Epoch milliseconds the thinking began; the live counter's origin. */
  readonly since?: number;
  /** Formats whole elapsed seconds for the summary while streaming. */
  readonly status?: (seconds: number) => string;
  readonly data?: DataAttributes;
};

/** Whether the viewport is at least the wide-layout token (--pool-size-640) wide. */
function wideViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  const width = getComputedStyle(document.documentElement).getPropertyValue('--pool-size-640').trim();
  return width !== '' && window.matchMedia(`(min-width: ${width})`).matches;
}

function elapsedThinkingStatus(next: ThinkingDisclosureProps): string | undefined {
  if (!next.streaming || next.since === undefined || !next.status) return undefined;
  return next.status(Math.max(0, Math.floor((Date.now() - next.since) / 1000)));
}

/**
 * Creates an updatable ThinkingDisclosure handle with a scoped 1s live timer and streaming auto-scroll.
 */
export function createThinkingDisclosure(
  scope: Scope | undefined,
  initialProps: ThinkingDisclosureProps,
): ControlHandle<HTMLDetailsElement, ThinkingDisclosureProps> {
  let current = initialProps;
  let open = initialProps.streaming && wideViewport();
  let wasStreaming = initialProps.streaming;
  let timer: ReturnType<typeof setInterval> | null = null;
  const region = el('div');

  const stopTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  scope?.onCleanup(stopTimer);

  const disclosure = createDisclosure({
    quiet: true,
    summary: initialProps.summary,
    status: elapsedThinkingStatus(initialProps),
    open,
    onToggle: (nextOpen) => {
      open = nextOpen;
    },
    data: initialProps.data,
    children: region,
  });

  const renderDisclosure = () => {
    region.className = cx('pool-thinking', current.streaming && 'pool-thinking-live');
    region.textContent = current.text;
    disclosure.update({
      quiet: true,
      summary: current.summary,
      status: elapsedThinkingStatus(current),
      open,
      onToggle: (nextOpen) => {
        open = nextOpen;
      },
      data: current.data,
      children: region,
    });
    if (current.streaming && open) region.scrollTop = region.scrollHeight;
  };

  const syncTimer = (next: ThinkingDisclosureProps) => {
    const needsTimer = next.streaming && next.since !== undefined && Boolean(next.status) && !scope?.disposed;
    if (needsTimer && timer === null) {
      timer = setInterval(() => {
        if (scope?.disposed) {
          stopTimer();
          return;
        }
        renderDisclosure();
      }, 1000);
    } else if (!needsTimer) {
      stopTimer();
    }
  };

  syncTimer(initialProps);
  renderDisclosure();

  return {
    element: disclosure.element,
    update(next) {
      if (wasStreaming && !next.streaming) open = false;
      wasStreaming = next.streaming;
      current = next;
      syncTimer(next);
      renderDisclosure();
    },
  };
}

/**
 * A model's thinking above its answer: one quiet, muted, collapsible block. While `streaming`,
 * `status(seconds)` counts from `since` and the newest text scrolls into a short muted region;
 * it starts open on wide screens and closed on narrow ones. When streaming ends it closes to its
 * summary line, and opening it then shows the whole text. Render it only when there is text.
 */
export function ThinkingDisclosure(props: ThinkingDisclosureProps, scope?: Scope): HTMLDetailsElement {
  return createThinkingDisclosure(scope, props).element;
}

/** Creates an updatable StatusDot handle preserving the span element. */
export function createStatusDot(
  initialProps: StatusDotProps,
): ControlHandle<HTMLSpanElement, StatusDotProps> {
  let current = initialProps;
  const element = el('span', { attrs: { 'aria-hidden': 'true' } });

  const apply = (next: StatusDotProps, prev: StatusDotProps | undefined) => {
    element.className = cx(
      'pool-dot',
      next.state === 'unavailable' && 'pool-dot-open',
      next.state === 'waiting' && 'pool-dot-pulse',
      next.state === 'waiting' && next.phase && `pool-dot-phase-${next.phase}`,
    );
    setAttr(element, 'data-availability', next.state);
    setAttr(element, 'data-phase', next.state === 'waiting' ? next.phase : undefined);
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

/** Availability as a small dot beside a name: ready (filled), waiting (pulsing) or unavailable (hollow). */
export function StatusDot(props: StatusDotProps): HTMLSpanElement {
  return createStatusDot(props).element;
}

function buildSelectorContent(props: SelectorButtonProps): DomChild[] {
  const compactEl =
    props.compactLabel !== undefined
      ? el('span', { className: 'pool-selector-compact-label pool-small' }, props.compactLabel)
      : null;
  const placeholderEl =
    props.placeholder !== undefined
      ? el('span', { className: 'pool-small' }, props.placeholder)
      : null;
  const partNodes = props.parts.map((part, index) =>
    el(
      'span',
      { className: 'pool-selector-part' },
      index > 0 ? el('span', { attrs: { 'aria-hidden': 'true' } }, ' · ') : null,
      el('span', { attrs: dataProps(part.data) }, part.text),
    ),
  );
  const partsEl = el(
    'span',
    { className: 'pool-selector-parts pool-small' },
    props.status ? StatusDot({ state: props.status, data: { 'data-composer-availability': true } }) : null,
    ...partNodes,
  );
  const chevronEl = el('span', { className: 'pool-selector-chevron' }, IconGlyph({ name: 'chevron' }));
  return [compactEl, placeholderEl, partsEl, chevronEl];
}

/** Creates an updatable SelectorButton handle preserving the button element. */
export function createSelectorButton(
  initialProps: SelectorButtonProps,
): ControlHandle<HTMLButtonElement, SelectorButtonProps> {
  let current = initialProps;
  let prevFocusSignal: number | undefined;
  const element = el('button', {
    type: 'button',
    attrs: { 'aria-haspopup': 'dialog' },
    on: { click: () => current.onPress() },
  });

  const apply = (next: SelectorButtonProps, prev: SelectorButtonProps | undefined) => {
    element.className = cx(
      'pool-button btn-ghost pool-selector',
      next.compactLabel !== undefined && 'pool-selector-has-compact-label',
    );
    element.disabled = next.disabled ?? false;
    setAttr(element, 'aria-label', next.label);
    setAttr(element, 'aria-describedby', next.describedBy);
    setAttr(element, 'data-activity', next.activity ?? 'idle');
    syncDataAttrs(element, prev?.data, next.data);
    setChildren(element, ...buildSelectorContent(next));
    prevFocusSignal = syncFocusSignal(element, prevFocusSignal, next.focusSignal);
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

/**
 * The control that opens a picker and names what is chosen: a status dot, then its parts joined
 * by a separator, then a chevron. Each part keeps one line and truncates, the last first.
 */
export function SelectorButton(props: SelectorButtonProps): HTMLButtonElement {
  return createSelectorButton(props).element;
}

function buildReadoutNodes(items: ReadonlyArray<ReadoutItem>): HTMLSpanElement[] {
  const out: HTMLSpanElement[] = [];
  for (const item of items) {
    if (!item.title) continue;
    out.push(
      el(
        'span',
        {
          className: 'pool-readout pool-row pool-gap-xs',
          tabIndex: 0,
          title: item.title,
          attrs: { 'aria-label': item.title, ...dataProps(item.data) },
        },
        Icon({ name: item.icon, size: 'sm' }),
        el('span', null, item.text),
      ),
    );
  }
  return out;
}

/** Creates an updatable Readout handle preserving the container element. */
export function createReadout(
  initialProps: ReadoutProps,
): ControlHandle<HTMLDivElement, ReadoutProps> {
  let current = initialProps;
  const element = el('div', { className: 'pool-readouts pool-row pool-gap-sm pool-caption' });

  const apply = (next: ReadoutProps, prev: ReadoutProps | undefined) => {
    syncDataAttrs(element, prev?.data, next.data);
    setChildren(element, ...buildReadoutNodes(next.items));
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

/** Measurements read aloud on focus: an icon and a short value each, with what it measures as its title. */
export function Readout(props: ReadoutProps): HTMLDivElement {
  return createReadout(props).element;
}

function bindMenuListeners(
  details: HTMLDetailsElement,
  scope: Scope | undefined,
  close: () => void,
): void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && details.open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  // Focus leaving the menu (Tab past its last action, or a click elsewhere) folds it away without moving focus back.
  const onFocusOut = (event: FocusEvent) => {
    if (details.open && !(event.relatedTarget instanceof Node && details.contains(event.relatedTarget))) {
      details.open = false;
    }
  };
  if (scope) {
    scope.listen(details, 'keydown', onKeyDown);
    scope.listen(details, 'focusout', onFocusOut);
  } else {
    details.addEventListener('keydown', onKeyDown);
    details.addEventListener('focusout', onFocusOut);
  }
}

/** Creates an updatable Menu handle preserving `<details>` and `<summary>` across updates. */
export function createMenu(
  scope: Scope | undefined,
  initialProps: MenuProps,
): ControlHandle<HTMLDetailsElement, MenuProps> {
  let current = initialProps;
  const panelId = nextId('pool-menu');
  const summary = el(
    'summary',
    { className: 'pool-button btn-ghost pool-icon', attrs: { 'aria-controls': panelId } },
    IconGlyph({ name: 'more' }),
  );
  const panel = el('div', {
    className: 'pool-menu-panel pool-surface pool-stack pool-gap-xs',
    id: panelId,
  });
  const details = el('details', { className: 'pool-menu' }, summary, panel);

  const close = () => {
    details.open = false;
    summary.focus();
  };

  const apply = (next: MenuProps, prev: MenuProps | undefined) => {
    setAttr(summary, 'aria-label', next.label);
    summary.title = next.label;
    syncDataAttrs(details, prev?.data, next.data);
    const buttons = next.items.map((item) =>
      el(
        'button',
        {
          type: 'button',
          className: 'pool-button btn-ghost',
          attrs: dataProps(item.data),
          on: {
            click: () => {
              close();
              item.onPress();
            },
          },
        },
        item.label,
      ),
    );
    setChildren(panel, ...buttons);
  };

  bindMenuListeners(details, scope, close);
  apply(initialProps, undefined);

  return {
    element: details,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/** A small menu of actions behind one button; choosing one or Escape closes it and returns focus to the button, and focus leaving it closes it. */
export function Menu(props: MenuProps, scope?: Scope): HTMLDetailsElement {
  return createMenu(scope, props).element;
}

function buildThreadButtonContent(props: ThreadItemProps): DomChild[] {
  const markEl = props.mark
    ? el('span', {
        className: cx(
          'pool-thread-mark',
          'pool-dot',
          props.mark === 'working' && 'pool-dot-pulse',
          props.mark === 'attention' && 'pool-dot-open',
        ),
        attrs: { 'data-thread-mark': props.mark },
      })
    : null;
  const timeEl = props.time
    ? el(
        'time',
        {
          className: 'pool-thread-time pool-caption pool-muted',
          dateTime: props.timestamp?.iso,
          title: props.timestamp?.title,
        },
        props.time,
      )
    : null;
  return [
    el('span', { className: 'pool-thread-title pool-small' }, props.title),
    el('small', { className: 'pool-thread-digest pool-caption pool-muted' }, props.digest),
    el(
      'span',
      {
        className: 'pool-thread-monogram pool-caption',
        attrs: { 'aria-hidden': 'true', 'data-thread-monogram': '' },
      },
      props.monogram,
      markEl,
    ),
    timeEl,
  ];
}

/** Creates an updatable ThreadItem handle preserving the row wrapper and button element. */
export function createThreadItem(
  initialProps: ThreadItemProps,
): ControlHandle<HTMLDivElement, ThreadItemProps> {
  let current = initialProps;
  const button = el('button', {
    type: 'button',
    className: 'pool-button btn-ghost pool-activity-edge pool-thread-item',
    on: { click: () => current.onPress() },
  });
  const wrapper = el('div', { className: 'pool-thread' }, button);

  const apply = (next: ThreadItemProps, prev: ThreadItemProps | undefined) => {
    setAttr(button, 'aria-current', next.current ? 'true' : 'false');
    setAttr(button, 'aria-label', next.label);
    setAttr(button, 'data-activity', next.activity ?? 'idle');
    syncDataAttrs(button, prev?.data, next.data);
    setChildren(button, ...buildThreadButtonContent(next));
    if (!prev || next.menu !== prev.menu) {
      setChildren(wrapper, button, next.menu);
    }
  };

  apply(initialProps, undefined);

  return {
    element: wrapper,
    update(next) {
      const prev = current;
      current = next;
      apply(next, prev);
    },
  };
}

/**
 * One conversation in the Threads list: a monogram with its state mark, the title over one digest
 * line, the time of the last activity, and its actions menu. Exactly one row is current.
 */
export function ThreadItem(props: ThreadItemProps): HTMLDivElement {
  return createThreadItem(props).element;
}

/** One row of controls inside a field: they keep one line, and the last one sits at the end. */
export function Toolbar({
  label,
  children,
  data,
  compact = false,
}: ToolbarProps): HTMLDivElement {
  return el(
    'div',
    {
      className: cx('pool-toolbar', compact && 'pool-toolbar-compact'),
      role: label ? 'toolbar' : undefined,
      attrs: { 'aria-label': label, ...dataProps(data) },
    },
    children,
  );
}
