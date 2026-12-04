import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from '@reploid/poolday-dom';
import { Icon, IconGlyph, type IconName } from './icon.js';
import { cx, dataProps, useFocusSignal, type DataAttributes } from './internal.js';
import { Disclosure } from './rows.js';

/**
 * The scrolling transcript. It keeps a reader at the bottom while new output arrives, leaves one
 * who scrolled up (or is selecting text) where they are, and remembers each conversation's
 * position, so returning to a conversation returns to where it was read.
 */
export function Transcript({
  label,
  conversation,
  children,
  footer,
  logData,
  data,
}: {
  readonly label: string;
  /** The conversation shown; its scroll position is kept when it changes. */
  readonly conversation: string | null;
  readonly children: ReactNode;
  /**
   * Shown at the end of the scrolling frame, outside the message log (it is not announced as output): suggestions for
   * an empty conversation. It scrolls with the messages, so the composer below never covers it.
   */
  readonly footer?: ReactNode;
  /** Stable hooks on the message log itself (the scrolling frame takes `data`). */
  readonly logData?: DataAttributes;
  readonly data?: DataAttributes;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string | null, number>());
  const shown = useRef<string | null | undefined>(undefined);
  const nearBottom = useRef(true);
  const lastTop = useRef(0);
  const bottom = useRef(0);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (shown.current !== conversation) {
      if (shown.current !== undefined) positions.current.set(shown.current, lastTop.current);
      shown.current = conversation;
      node.scrollTop = positions.current.get(conversation) ?? node.scrollHeight;
      bottom.current = node.scrollHeight - node.clientHeight;
      lastTop.current = node.scrollTop;
      nearBottom.current = bottom.current - lastTop.current < NEAR_BOTTOM;
    }
  }, [conversation]);

  useEffect(() => {
    const node = scroller.current;
    if (!node) return undefined;
    const onScroll = () => {
      lastTop.current = node.scrollTop;
      nearBottom.current = bottom.current - lastTop.current < NEAR_BOTTOM;
    };
    // New output keeps a reader at the bottom there, unless they are selecting text.
    const follow = () => {
      const selection = node.ownerDocument.getSelection?.();
      const selecting = selection && !selection.isCollapsed && node.contains(selection.anchorNode);
      bottom.current = node.scrollHeight - node.clientHeight;
      if (nearBottom.current && !selecting) node.scrollTop = bottom.current;
    };
    const content = node.firstElementChild;
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(follow) : null;
    if (content) resize?.observe(content);
    resize?.observe(node);
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      resize?.disconnect();
      node.removeEventListener('scroll', onScroll);
    };
  }, []);

  return (
    <div className="pool-transcript" ref={scroller} {...dataProps(data)}>
      <div className="pool-transcript-log" role="log" aria-label={label} aria-live="polite" {...dataProps(logData)}>
        {children}
      </div>
      {footer ? <div className="pool-transcript-footer">{footer}</div> : null}
    </div>
  );
}
// Within this distance of the end, a reader is following the answer.
const NEAR_BOTTOM = 80;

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
}: {
  readonly transcript: ReactNode;
  readonly notices?: ReactNode;
  readonly composer: ReactNode;
  /** Stable hooks on the composer's region, whose box stays put while drawers open. */
  readonly composerData?: DataAttributes;
  readonly data?: DataAttributes;
}) {
  return (
    <section className="pool-conversation" {...dataProps(data)}>
      {transcript}
      {notices ? <div className="pool-conversation-notices pool-stack pool-gap-sm">{notices}</div> : null}
      <footer className="pool-conversation-composer" {...dataProps(composerData)}>
        {composer}
      </footer>
    </section>
  );
}

/**
 * One message: the person's on an inset bubble at the end of the column, an answer across the
 * column as reading text. `footer` holds its activity, measurements and actions.
 */
export function MessageRow({
  role,
  author,
  children,
  footer,
  data,
}: {
  readonly role: 'user' | 'assistant';
  /** A short line above an answer that has no text yet ("Thinking…"); omit otherwise. */
  readonly author?: string;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  readonly data?: DataAttributes;
}) {
  return (
    <article className={cx('pool-message', role === 'user' ? 'pool-message-user pool-reveal-host' : 'pool-message-assistant')} {...dataProps(data)}>
      {author ? <span className="pool-small pool-muted">{author}</span> : null}
      {children}
      {footer ? <div className="pool-message-footer pool-row pool-gap-sm pool-small pool-muted">{footer}</div> : null}
    </article>
  );
}

/** The person's words on the inset bubble, kept as typed. */
export function MessageText({ label, children, data }: { readonly label: string; readonly children: ReactNode; readonly data?: DataAttributes }) {
  return (
    <div className="pool-message-text pool-well pool-body" aria-label={label} {...dataProps(data)}>
      {children}
    </div>
  );
}

/** Whether the viewport is at least the wide-layout token (--pool-size-640) wide. */
function wideViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  const width = getComputedStyle(document.documentElement).getPropertyValue('--pool-size-640').trim();
  return width !== '' && window.matchMedia(`(min-width: ${width})`).matches;
}

/**
 * A model's thinking above its answer: one quiet, muted, collapsible block. While `streaming`,
 * `status(seconds)` counts from `since` and the newest text scrolls into a short muted region;
 * it starts open on wide screens and closed on narrow ones. When streaming ends it closes to its
 * summary line, and opening it then shows the whole text. Render it only when there is text.
 */
export function ThinkingDisclosure({
  summary,
  text,
  streaming,
  since,
  status,
  data,
}: {
  readonly summary: string;
  readonly text: string;
  readonly streaming: boolean;
  /** Epoch milliseconds the thinking began; the live counter's origin. */
  readonly since?: number;
  /** Formats whole elapsed seconds for the summary while streaming. */
  readonly status?: (seconds: number) => string;
  readonly data?: DataAttributes;
}) {
  const [open, setOpen] = useState(() => streaming && wideViewport());
  const [now, setNow] = useState(() => Date.now());
  const wasStreaming = useRef(streaming);
  const region = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (wasStreaming.current && !streaming) setOpen(false);
    wasStreaming.current = streaming;
  }, [streaming]);
  useEffect(() => {
    if (!streaming || since === undefined || !status) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [streaming, since, status]);
  useLayoutEffect(() => {
    if (streaming && open && region.current) region.current.scrollTop = region.current.scrollHeight;
  }, [text, streaming, open]);
  const elapsed = streaming && since !== undefined && status ? status(Math.max(0, Math.floor((now - since) / 1000))) : undefined;
  return (
    <Disclosure quiet summary={summary} status={elapsed} open={open} onToggle={setOpen} data={data}>
      <div ref={region} className={cx('pool-thinking', streaming && 'pool-thinking-live')}>{text}</div>
    </Disclosure>
  );
}

/** Availability as a small dot beside a name: ready (filled), waiting (pulsing) or unavailable (hollow). */
export function StatusDot({
  state,
  phase,
  data,
}: {
  readonly state: 'ready' | 'waiting' | 'unavailable';
  readonly phase?: 'preparing' | 'thinking' | 'writing';
  readonly data?: DataAttributes;
}) {
  return (
    <span
      className={cx(
        'pool-dot',
        state === 'unavailable' && 'pool-dot-open',
        state === 'waiting' && 'pool-dot-pulse',
        state === 'waiting' && phase && `pool-dot-phase-${phase}`,
      )}
      data-availability={state}
      data-phase={state === 'waiting' ? phase : undefined}
      aria-hidden="true"
      {...dataProps(data)}
    />
  );
}

/**
 * The control that opens a picker and names what is chosen: a status dot, then its parts joined
 * by a separator, then a chevron. Each part keeps one line and truncates, the last first.
 */
export function SelectorButton({
  label,
  status,
  parts,
  placeholder,
  compactLabel,
  onPress,
  disabled = false,
  describedBy,
  activity = 'idle',
  focusSignal,
  data,
}: {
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
}) {
  const button = useRef<HTMLButtonElement>(null);
  useFocusSignal(button, focusSignal);
  return (
    <button
      ref={button}
      type="button"
      className={cx('pool-button btn-ghost pool-selector', compactLabel !== undefined && 'pool-selector-has-compact-label')}
      aria-label={label}
      aria-haspopup="dialog"
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onPress}
      data-activity={activity}
      {...dataProps(data)}
    >
      {compactLabel !== undefined && <span className="pool-selector-compact-label pool-small">{compactLabel}</span>}
      {placeholder !== undefined && <span className="pool-small">{placeholder}</span>}
      <span className="pool-selector-parts pool-small">
        {status && <StatusDot state={status} data={{ 'data-composer-availability': true }} />}
        {parts.map((part, index) => (
          <span key={index} className="pool-selector-part">
            {index > 0 && <span aria-hidden="true">{' · '}</span>}
            <span {...dataProps(part.data)}>{part.text}</span>
          </span>
        ))}
      </span>
      <span className="pool-selector-chevron">
        <IconGlyph name="chevron" />
      </span>
    </button>
  );
}

/** Measurements read aloud on focus: an icon and a short value each, with what it measures as its title. */
export function Readout({
  items,
  data,
}: {
  readonly items: ReadonlyArray<{ readonly icon: IconName; readonly text: string; readonly title: string | null; readonly data?: DataAttributes }>;
  readonly data?: DataAttributes;
}) {
  return (
    <div className="pool-readouts pool-row pool-gap-sm pool-caption" {...dataProps(data)}>
      {items.map((item, index) =>
        item.title ? (
          <span key={index} className="pool-readout pool-row pool-gap-xs" tabIndex={0} title={item.title} aria-label={item.title} {...dataProps(item.data)}>
            <Icon name={item.icon} size="sm" />
            <span>{item.text}</span>
          </span>
        ) : null,
      )}
    </div>
  );
}

export type MenuItem = { readonly label: string; readonly onPress: () => void; readonly data?: DataAttributes };

/** A small menu of actions behind one button; choosing one or Escape closes it and returns focus to the button, and focus leaving it closes it. */
export function Menu({ label, items, data }: { readonly label: string; readonly items: ReadonlyArray<MenuItem>; readonly data?: DataAttributes }) {
  const details = useRef<HTMLDetailsElement>(null);
  const id = useId();
  const close = () => {
    const node = details.current;
    if (!node) return;
    node.open = false;
    node.querySelector('summary')?.focus();
  };
  return (
    <details
      className="pool-menu"
      ref={details}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && details.current?.open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      // Focus leaving the menu (Tab past its last action, or a click elsewhere) folds it away without moving focus back.
      onBlur={(event) => {
        const node = details.current;
        if (node?.open && !(event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) node.open = false;
      }}
      {...dataProps(data)}
    >
      <summary className="pool-button btn-ghost pool-icon" aria-label={label} title={label} aria-controls={id}>
        <IconGlyph name="more" />
      </summary>
      <div className="pool-menu-panel pool-surface pool-stack pool-gap-xs" id={id}>
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            className="pool-button btn-ghost"
            onClick={() => {
              close();
              item.onPress();
            }}
            {...dataProps(item.data)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </details>
  );
}

/**
 * One conversation in the Threads list: a monogram with its state mark, the title over one digest
 * line, the time of the last activity, and its actions menu. Exactly one row is current.
 */
export function ThreadItem({
  title,
  digest,
  monogram,
  time,
  timestamp,
  mark,
  activity = 'idle',
  current = false,
  label,
  onPress,
  menu,
  data,
}: {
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
  readonly menu?: ReactNode;
  readonly data?: DataAttributes;
}) {
  return (
    <div className="pool-thread">
      <button
        type="button"
        className="pool-button btn-ghost pool-activity-edge pool-thread-item"
        aria-current={current ? 'true' : 'false'}
        aria-label={label}
        data-activity={activity}
        onClick={onPress}
        {...dataProps(data)}
      >
        <span className="pool-thread-title pool-small">{title}</span>
        <small className="pool-thread-digest pool-caption pool-muted">{digest}</small>
        <span className="pool-thread-monogram pool-caption" aria-hidden="true" data-thread-monogram="">
          {monogram}
          {mark && <span className={cx('pool-thread-mark', 'pool-dot', mark === 'working' && 'pool-dot-pulse', mark === 'attention' && 'pool-dot-open')} data-thread-mark={mark} />}
        </span>
        {time && (
          <time className="pool-thread-time pool-caption pool-muted" dateTime={timestamp?.iso} title={timestamp?.title}>
            {time}
          </time>
        )}
      </button>
      {menu}
    </div>
  );
}

/** One row of controls inside a field: they keep one line, and the last one sits at the end. */
export function Toolbar({ label, children, data, compact = false }: { readonly label?: string; readonly children: ReactNode; readonly data?: DataAttributes; readonly compact?: boolean }) {
  return (
    <div className={cx('pool-toolbar', compact && 'pool-toolbar-compact')} role={label ? 'toolbar' : undefined} aria-label={label} {...dataProps(data)}>
      {children}
    </div>
  );
}
