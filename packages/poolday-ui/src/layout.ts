import { el, setAttr, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { cx, dataProps, gapClass, syncDataAttrs, type ControlHandle, type DataAttributes, type Gap } from './internal.js';

export type LayoutProps = {
  readonly gap?: Gap;
  readonly children?: DomChild;
  readonly data?: DataAttributes;
};

export type RowProps = LayoutProps & {
  readonly justify?: 'start' | 'between' | 'end';
  readonly wrap?: boolean;
};

export type SwapProps<T extends string> = {
  readonly shown: T;
  readonly options: Readonly<Record<T, DomChild>>;
};

export type LogProps = {
  readonly label: string;
  readonly children?: DomChild;
  readonly data?: DataAttributes;
};

/** Vertical flow with a token gap. */
export function Stack({ gap = 'md', children, data }: LayoutProps): HTMLDivElement {
  return el('div', { className: cx('pool-stack', gapClass(gap)), attrs: dataProps(data) }, children);
}

/** A horizontal flow that keeps the same wrapper and controls as its state changes. */
export function createRow(initial: RowProps): ControlHandle<HTMLDivElement, RowProps> {
  const element = el('div');
  let prevData: DataAttributes | undefined;
  let hasMounted = false;
  let prevChildren: DomChild;
  const update = ({ gap = 'sm', justify = 'start', wrap = true, children, data }: RowProps) => {
    element.className = cx('pool-row', gapClass(gap), !wrap && 'pool-row-nowrap',
      justify === 'between' && 'pool-row-between', justify === 'end' && 'pool-row-end');
    syncDataAttrs(element, prevData, data);
    prevData = data;
    if (!hasMounted || !Object.is(children, prevChildren)) {
      hasMounted = true;
      prevChildren = children;
      setChildren(element, children);
    }
  };
  update(initial);
  return { element, update };
}

/** Horizontal flow that wraps; `justify` aligns it. */
export function Row(props: RowProps): HTMLDivElement {
  return createRow(props).element;
}

/** Equal responsive columns that fold to one on narrow screens. */
export function Columns({ gap = 'md', children, data }: LayoutProps): HTMLDivElement {
  return el('div', { className: cx('pool-columns', gapClass(gap)), attrs: dataProps(data) }, children);
}

/** Alternatives that share one place, sized for the largest, so changing which one shows moves nothing around it. */
export function createSwap<T extends string>(
  _scope: Scope | undefined,
  props: SwapProps<T>,
): ControlHandle<HTMLDivElement, SwapProps<T>> {
  const element = el('div', { className: 'pool-swap' });
  const slots = new Map<T, HTMLDivElement>();
  const prevValues = new Map<T, DomChild>();

  const update = (next: SwapProps<T>): void => {
    const keys = Object.keys(next.options) as T[];
    const keySet = new Set<T>(keys);
    for (const [key, slot] of [...slots.entries()]) {
      if (!keySet.has(key)) {
        slot.remove();
        slots.delete(key);
        prevValues.delete(key);
      }
    }
    const ordered: HTMLDivElement[] = [];
    for (const key of keys) {
      let slot = slots.get(key);
      if (!slot) {
        slot = el('div');
        slots.set(key, slot);
      }
      const concealed = key !== next.shown;
      if (concealed) slot.className = 'pool-concealed';
      else slot.removeAttribute('class');
      setAttr(slot, 'aria-hidden', concealed ? 'true' : undefined);
      const content = next.options[key];
      if (!prevValues.has(key) || !Object.is(prevValues.get(key), content)) {
        setChildren(slot, content);
        prevValues.set(key, content);
      }
      ordered.push(slot);
    }
    setChildren(element, ordered);
  };

  update(props);
  return { element, update };
}

/** Alternatives that share one place, sized for the largest, so changing which one shows moves nothing around it. */
export function Swap<T extends string>(props: SwapProps<T>, scope?: Scope): HTMLDivElement {
  return createSwap(scope, props).element;
}

/** Takes the remaining space in a Row. */
export function Grow({ children }: { readonly children?: DomChild } = {}): HTMLDivElement {
  return el('div', { className: 'pool-grow' }, children);
}

/** A hairline between blocks. */
export function Divider(): HTMLHRElement {
  return el('hr', { className: 'pool-divider' });
}

/**
 * A page with a sticky side navigator and a scrolling main column. On narrow screens the
 * navigator becomes a sticky bar above the content.
 */
export function SidebarLayout({
  nav,
  navLabel,
  children,
}: {
  readonly nav: DomChild;
  readonly navLabel: string;
  readonly children?: DomChild;
}): HTMLDivElement {
  return el(
    'div',
    { className: 'pool-sidebar-layout' },
    el('nav', { className: 'pool-sidebar-nav', attrs: { 'aria-label': navLabel } }, nav),
    el('main', { className: 'pool-sidebar-main' }, children),
  );
}

/** A specimen frame at a fixed reading width, so a composition can be seen as a phone shows it. */
export function Frame({
  width = 'wide',
  label,
  children,
}: {
  readonly width?: 'wide' | 'narrow';
  readonly label: string;
  readonly children?: DomChild;
}): HTMLElement {
  return el(
    'figure',
    {
      className: cx('pool-frame', width === 'narrow' && 'pool-frame-narrow'),
      attrs: { 'aria-label': label },
    },
    children,
  );
}

/** A stream of messages that assistive technology reads as they arrive. */
export function createLog(
  _scope: Scope | undefined,
  props: LogProps,
): ControlHandle<HTMLDivElement, LogProps> {
  const element = el('div', {
    className: 'pool-stack pool-gap-lg',
    role: 'log',
    attrs: { 'aria-live': 'polite' },
  });
  let prevData: DataAttributes | undefined;
  let hasMounted = false;
  let prevChildren: DomChild;

  const update = (next: LogProps): void => {
    setAttr(element, 'aria-label', next.label);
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

/** A stream of messages that assistive technology reads as they arrive. */
export function Log(props: LogProps, scope?: Scope): HTMLDivElement {
  return createLog(scope, props).element;
}
