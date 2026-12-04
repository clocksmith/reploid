import { el, setChildren, type Child, type Scope } from '@reploid/poolday-dom';
import { cx, dataProps, syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type SurfaceProps = {
  readonly variant?: 'raised' | 'card' | 'well';
  readonly as?: 'div' | 'section' | 'article' | 'aside';
  readonly labelledBy?: string;
  readonly children?: Child;
  readonly data?: DataAttributes;
};

export type CardProps = {
  readonly title?: Child;
  readonly status?: Child;
  readonly actions?: Child;
  readonly children?: Child;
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

/** A padded raised panel with a title, body and optional actions. */
export function createCard(
  _scope: Scope | undefined,
  props: CardProps,
): ControlHandle<HTMLDivElement, CardProps> {
  const element = el('div', { className: 'pool-card pool-stack pool-gap-md' });
  let prevData: DataAttributes | undefined;

  const update = (next: CardProps): void => {
    syncDataAttrs(element, prevData, next.data);
    prevData = next.data;
    const header =
      next.title !== undefined || next.status !== undefined
        ? el(
            'div',
            { className: 'pool-row-text' },
            next.title !== undefined ? el('h3', { className: 'pool-subheading' }, next.title) : null,
            next.status !== undefined ? el('p', { className: 'pool-row-status' }, next.status) : null,
          )
        : null;
    const footer =
      next.actions !== undefined
        ? el('div', { className: 'pool-row pool-row-end pool-gap-sm' }, next.actions)
        : null;
    setChildren(element, header, next.children, footer);
  };

  update(props);
  return { element, update };
}

/** A padded raised panel with a title, body and optional actions. */
export function Card(props: CardProps, scope?: Scope): HTMLDivElement {
  return createCard(scope, props).element;
}
