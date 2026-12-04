import { el, setAttr, setChildren, svg, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  cx,
  dataProps,
  syncDataAttrs,
  syncDefinitionList,
  type ControlHandle,
  type DataAttributes,
  type DefinitionRow,
} from './internal.js';

export type TextVariant = 'title' | 'heading' | 'subheading' | 'body' | 'small' | 'caption' | 'label';
export type TextElement = 'p' | 'span' | 'h1' | 'h2' | 'h3' | 'strong' | 'code';

export type TextProps = {
  /** Kept in the page but not shown, as one of several alternatives that share a place. */
  readonly hidden?: boolean;
  readonly variant?: TextVariant;
  readonly as?: TextElement;
  readonly muted?: boolean;
  readonly mono?: boolean;
  /** Long values without spaces (links, identifiers) wrap anywhere instead of widening the container. */
  readonly wrapAnywhere?: boolean;
  readonly id?: string;
  readonly children?: DomChild;
  readonly data?: DataAttributes;
};

export type FactsProps = {
  readonly items: ReadonlyArray<readonly [term: string, value: DomChild]>;
};

const VARIANT_CLASS: Record<TextVariant, string> = {
  title: 'pool-title',
  heading: 'pool-heading',
  subheading: 'pool-subheading',
  body: 'pool-body',
  small: 'pool-small',
  caption: 'pool-caption',
  label: 'pool-label',
};

/** One step of the Poolday type scale. Pick the variant for the role, never for a size. */
export function createText(
  _scope: Scope | undefined,
  props: TextProps,
): ControlHandle<HTMLElement, TextProps> {
  const element = el(props.as ?? 'p');
  let prevData: DataAttributes | undefined;
  let hasMounted = false;
  let prevChildren: DomChild;

  const update = (next: TextProps): void => {
    const variant = next.variant ?? 'body';
    setAttr(element, 'id', next.id);
    element.hidden = Boolean(next.hidden);
    // Mono text is identifiers and values, which have no spaces to wrap at.
    element.className = cx(
      VARIANT_CLASS[variant],
      next.muted && 'pool-muted',
      next.mono && 'pool-mono',
      (next.mono || next.wrapAnywhere) && 'pool-break',
    );
    syncDataAttrs(element, prevData, next.data);
    prevData = next.data;
    if (!hasMounted || !Object.is(next.children, prevChildren)) {
      hasMounted = true;
      prevChildren = next.children;
      setChildren(element, next.children);
    }
  };

  update(props);
  return { element, update };
}

/** One step of the Poolday type scale. Pick the variant for the role, never for a size. */
export function Text(props: TextProps, scope?: Scope): HTMLElement {
  return createText(scope, props).element;
}

/** The custom geometric REPLOID wordmark paired with the power-tower ⁷7 mark. */
export function Wordmark({
  label = 'REPLOID',
  size = 'md',
}: {
  readonly label?: string;
  readonly size?: 'md' | 'sm';
} = {}): HTMLSpanElement {
  const mark = svg(
    'svg',
    {
      className: 'pool-wordmark-svg',
      attrs: {
        viewBox: '0 0 444 70',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
    },
    svg(
      'g',
      {
        attrs: {
          stroke: 'currentColor',
          'stroke-linecap': 'square',
          'stroke-linejoin': 'round',
        },
      },
      svg('path', { attrs: { d: 'M6 8H24L14 28', 'stroke-width': '4.2' } }),
      svg('path', { attrs: { d: 'M28 16H56L37 58', 'stroke-width': '5.4' } }),
    ),
    svg(
      'g',
      {
        attrs: {
          stroke: 'currentColor',
          'stroke-width': '5.4',
          'stroke-linecap': 'square',
          'stroke-linejoin': 'round',
        },
      },
      svg('path', { attrs: { d: 'M78 58V10H102C118 10 118 35 102 35H78M101 35L116 58' } }),
      svg('path', { attrs: { d: 'M172 10H136V58H172M136 34H164' } }),
      svg('path', { attrs: { d: 'M192 58V10H214C230 10 230 36 214 36H192' } }),
      svg('path', { attrs: { d: 'M248 10V58H282' } }),
      svg('rect', { attrs: { x: 300, y: 10, width: 44, height: 48, rx: 22 } }),
      svg('path', { attrs: { d: 'M366 10V58' } }),
      svg('path', { attrs: { d: 'M388 10V58H408C432 58 432 10 408 10H388Z' } }),
    ),
  );
  return el(
    'span',
    { className: cx('pool-wordmark', size === 'sm' && 'pool-wordmark-sm'), attrs: { 'data-wordmark': '' } },
    el('span', { className: 'pool-visually-hidden' }, label),
    mark,
  );
}

/** Text for assistive technology only; it takes no space. */
export function VisuallyHidden({
  children,
  id,
  data,
}: {
  readonly children?: DomChild;
  readonly id?: string;
  readonly data?: DataAttributes;
}): HTMLSpanElement {
  return el(
    'span',
    {
      className: 'pool-visually-hidden',
      id,
      attrs: dataProps(data),
    },
    children,
  );
}

/** A term and its value pairs, muted terms over values. */
export function createFacts(
  _scope: Scope | undefined,
  props: FactsProps,
): ControlHandle<HTMLDListElement, FactsProps> {
  const element = el('dl', { className: 'pool-facts pool-stack pool-gap-xs pool-small' });
  const rows: DefinitionRow[] = [];

  const update = (next: FactsProps): void => {
    syncDefinitionList(element, rows, next.items);
  };

  update(props);
  return { element, update };
}

/** A term and its value pairs, muted terms over values. */
export function Facts(props: FactsProps, scope?: Scope): HTMLDListElement {
  return createFacts(scope, props).element;
}
