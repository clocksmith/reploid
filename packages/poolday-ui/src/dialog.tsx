import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from '@reploid/poolday-dom';
import { IconButton } from './buttons.js';
import { cx, dataProps, type DataAttributes } from './internal.js';

type DialogProps = {
  readonly title: string;
  readonly open: boolean;
  /** Called for Escape, the Close button and a backdrop dismissal. The caller sets `open` false. */
  readonly onClose: () => void;
  readonly closeLabel: string;
  readonly children: ReactNode;
  /** Actions at the end of the pinned footer; the primary goes last. */
  readonly footer?: ReactNode;
  /** The reason or status at the start of the footer, for example why the primary is disabled. */
  readonly footerStatus?: ReactNode;
  readonly wide?: boolean;
  /** A sheet holding a long list takes the taller fixed height. */
  readonly tall?: boolean;
  /** `inline` shows the same shell in the page flow, for a panel or a design-page specimen. */
  readonly presentation?: 'modal' | 'inline';
  /** Stable hooks on the heading and the Close button, for tests and routing. */
  readonly headingData?: DataAttributes;
  readonly closeData?: DataAttributes;
  readonly data?: DataAttributes;
};

function DialogShell({
  title,
  open,
  onClose,
  closeLabel,
  children,
  footer,
  footerStatus,
  wide = false,
  tall = false,
  presentation = 'modal',
  fixed,
  headingData,
  closeData,
  data,
}: DialogProps & { readonly fixed: boolean }) {
  const parts = { title, closeLabel, onClose, footer, footerStatus, fixed, wide, tall, headingData, closeData, data };
  if (presentation === 'inline') return <InlineShell {...parts}>{children}</InlineShell>;
  return (
    <ModalShell {...parts} open={open}>
      {children}
    </ModalShell>
  );
}

type ShellParts = {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly footer: ReactNode | undefined;
  readonly footerStatus: ReactNode | undefined;
  readonly fixed: boolean;
  readonly wide: boolean;
  readonly tall: boolean;
  readonly headingData: DataAttributes | undefined;
  readonly closeData: DataAttributes | undefined;
  readonly data: DataAttributes | undefined;
};

function ShellContent({ titleId, title, closeLabel, onClose, children, footer, footerStatus, headingData, closeData }: ShellParts & { readonly titleId: string }) {
  return (
    <>
      <header className="pool-dialog-header">
        <h2 id={titleId} {...dataProps(headingData)}>
          {title}
        </h2>
        <IconButton label={closeLabel} icon="close" onPress={onClose} data={{ 'data-dialog-close': true, ...closeData }} />
      </header>
      <div className="pool-dialog-body">{children}</div>
      {(footer !== undefined || footerStatus !== undefined) && (
        <footer className="pool-dialog-footer">
          <p className="pool-status-line" role="status">
            {footerStatus}
          </p>
          {footer}
        </footer>
      )}
    </>
  );
}

const shellClass = ({ fixed, wide, tall }: Pick<ShellParts, 'fixed' | 'wide' | 'tall'>, inline: boolean) =>
  cx('pool-dialog', 'pool-surface', 'pool-small', fixed && 'pool-dialog-fixed', fixed && tall && 'pool-dialog-tall', wide && 'pool-dialog-wide', inline && 'pool-dialog-inline');

function InlineShell(props: ShellParts) {
  const titleId = useId();
  return (
    <section className={shellClass(props, true)} role="dialog" aria-modal="false" aria-labelledby={titleId} {...dataProps(props.data)}>
      <ShellContent {...props} titleId={titleId} />
    </section>
  );
}

/**
 * Scrolls the dialog's body, and only the body, so the control that took focus at opening is in
 * view: a chosen row low in a long list (the model sheet on a phone) would otherwise sit below the fold.
 */
function revealInBody(dialog: HTMLDialogElement, control: HTMLElement) {
  const body = dialog.querySelector('.pool-dialog-body');
  if (!(body instanceof HTMLElement) || !body.contains(control)) return;
  const area = body.getBoundingClientRect();
  const box = control.getBoundingClientRect();
  if (box.bottom > area.bottom) body.scrollTop += box.bottom - area.bottom;
  else if (box.top < area.top) body.scrollTop -= area.top - box.top;
}

/**
 * The part of the page a dialog can use: the visual viewport's height, and how far its bottom edge is above the
 * layout viewport's (a phone keyboard or browser bar). A pinch-zoomed page is left alone: zooming must not shrink it.
 */
function useVisibleArea(open: boolean): { readonly height: number; readonly below: number } | null {
  const [area, setArea] = useState<{ readonly height: number; readonly below: number } | null>(null);
  useEffect(() => {
    const viewport = open ? window.visualViewport : null;
    if (!viewport) return undefined;
    const measure = () => {
      if (viewport.scale > 1.01) return;
      const height = Math.round(viewport.height);
      const below = Math.max(0, Math.round(window.innerHeight - viewport.offsetTop - viewport.height));
      setArea((current) => (current?.height === height && current.below === below ? current : { height, below }));
    };
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    return () => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
    };
  }, [open]);
  return open && area?.height ? area : null;
}

function ModalShell({ open, ...props }: ShellParts & { readonly open: boolean }) {
  const { onClose, data } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();
  const area = useVisibleArea(open);
  const style = { '--pool-param-visible-height': area ? `${area.height}px` : undefined, '--pool-param-visible-below': area ? `${area.below}px` : undefined } as CSSProperties;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = dialog.ownerDocument.activeElement;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      // A control marked `data-autofocus` (the one action a dialog offers) takes focus instead of Close.
      const initial = dialog.querySelector('[data-autofocus]');
      if (initial instanceof HTMLElement) {
        initial.focus({ preventScroll: true });
        revealInBody(dialog, initial);
      }
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      // Native close usually restores focus. Recover it synchronously if removing the
      // dialog's contents left focus on the body, before the user can move elsewhere.
      const target = opener.current;
      if (dialog.ownerDocument.activeElement === dialog.ownerDocument.body && target instanceof HTMLElement && target.isConnected) {
        target.focus({ preventScroll: true });
      }
      opener.current = null;
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // Escape fires cancel; the caller owns `open`, so report it and let the effect close.
    const cancel = (event: Event) => {
      event.preventDefault();
      onCloseRef.current();
    };
    dialog.addEventListener('cancel', cancel);
    return () => {
      dialog.removeEventListener('cancel', cancel);
    };
  }, []);

  return (
    <dialog ref={ref} className={shellClass(props, false)} style={style} aria-labelledby={titleId} {...dataProps(data)}>
      {/* A closed dialog renders nothing inside, so its controls are not in the page while it is closed. */}
      {open ? (
        <ShellContent {...props} titleId={titleId}>
          {props.children}
        </ShellContent>
      ) : null}
    </dialog>
  );
}

/** A bounded decision or confirmation: header, scrolling body, footer with the reason then the actions. */
export function Dialog(props: DialogProps) {
  return <DialogShell {...props} fixed={false} />;
}

/**
 * A picker over live data (the model sheet). Its height is fixed at first paint, so rows that
 * arrive while it is open never move the footer. Narrow screens show it as a bottom sheet.
 */
export function Sheet(props: DialogProps) {
  return <DialogShell {...props} fixed />;
}
