import { el, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { cx, dataProps, syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type SurfaceProps = {
  readonly variant?: 'raised' | 'card' | 'well';
  readonly as?: 'div' | 'section' | 'article' | 'aside';
  readonly labelledBy?: string;
  readonly children?: DomChild;
  readonly data?: DataAttributes;
};

export type CardProps = {
  readonly title?: DomChild;
  readonly status?: DomChild;
  readonly actions?: DomChild;
  readonly children?: DomChild;
  readonly data?: DataAttributes;
};

const SURFACE_CLASS = {
  raised: 'pool-surface',
  card: 'pool-card',
  well: 'pool-well',
} as const;

/**
 * The material content sits on: `raised` is the panel material with no padding, `card` the raised
 * panel with its own padding, `well` an inset area for grouped or quoted content.
 */
export function Surface({
  variant = 'card',
  as = 'div',
  labelledBy,
  children,
  data,
}: SurfaceProps): HTMLElement {
  return el(
    as,
    {
      className: cx(SURFACE_CLASS[variant]),
      attrs: {
        'aria-labelledby': labelledBy,
        ...dataProps(data),
      },
    },
    children,
  );
}

function syncOptionalSlot(el: HTMLElement, prev: DomChild | undefined, next: DomChild | undefined): void {
  if (next !== undefined && !Object.is(next, prev)) setChildren(el, next);
}

/** A padded raised panel with a title, body and optional actions. */
export function createCard(
  _scope: Scope | undefined,
  props: CardProps,
): ControlHandle<HTMLDivElement, CardProps> {
  const element = el('div', { className: 'pool-card pool-stack pool-gap-md' });
  const titleEl = el('h3', { className: 'pool-subheading' });
  const statusEl = el('p', { className: 'pool-row-status' });
  const headerEl = el('div', { className: 'pool-row-text' });
  const footerEl = el('div', { className: 'pool-row pool-row-end pool-gap-sm' });
  let prev: CardProps | undefined;

  const update = (next: CardProps): void => {
    syncDataAttrs(element, prev?.data, next.data);
    syncOptionalSlot(titleEl, prev?.title, next.title);
    syncOptionalSlot(statusEl, prev?.status, next.status);
    syncOptionalSlot(footerEl, prev?.actions, next.actions);
    const hasTitle = next.title !== undefined;
    const hasStatus = next.status !== undefined;
    const hasHeader = hasTitle || hasStatus;
    if (hasHeader && (!prev || hasTitle !== (prev.title !== undefined) || hasStatus !== (prev.status !== undefined))) {
      setChildren(headerEl, hasTitle ? titleEl : null, hasStatus ? statusEl : null);
    }
    prev = next;
    setChildren(element, hasHeader ? headerEl : null, next.children, next.actions !== undefined ? footerEl : null);
  };

  update(props);
  return { element, update };
}

/** A padded raised panel with a title, body and optional actions. */
export function Card(props: CardProps, scope?: Scope): HTMLDivElement {
  return createCard(scope, props).element;
}
