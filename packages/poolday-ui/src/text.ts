import { el, setAttr, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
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

/** The REPLOID wordmark beside the 7 to the 7 mark. */
export function Wordmark({ label = 'REPLOID' }: { readonly label?: string } = {}): HTMLSpanElement {
  return el(
    'span',
    { className: 'pool-row pool-gap-sm' },
    el('span', { className: 'pool-mark', attrs: { 'aria-hidden': 'true' } }, '7', el('sup', null, '7')),
    el('span', { className: 'pool-wordmark' }, label),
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
