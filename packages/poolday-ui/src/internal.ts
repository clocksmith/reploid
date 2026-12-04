import { setAttr } from '@reploid/poolday-dom';

/** Helpers shared by the components. Not exported from the package entry. */

/** Stable `data-*` attributes callers attach for tests and routing; never styling. */
export type DataAttributes = Readonly<Record<`data-${string}`, string | number | boolean | undefined>>;

/** Imperative control handle exposing the root element and an in-place updater. */
export type ControlHandle<E extends Element, P> = {
  readonly element: E;
  update(props: P): void;
};

/** Joins primitive class names, skipping falsy entries. */
export const cx = (...names: ReadonlyArray<string | false | null | undefined>): string =>
  names.filter(Boolean).join(' ');

const DATA_ATTR_KEY = /^data-[a-z0-9-]+$/;

/** Only `data-*` keys survive, so a caller cannot pass styling through this channel. */
export function dataProps(data: DataAttributes | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!data) return out;
  for (const [key, value] of Object.entries(data)) {
    if (DATA_ATTR_KEY.test(key) && value !== undefined && value !== false) {
      out[key] = value === true ? '' : value;
    }
  }
  return out;
}

/** Updates `data-*` attributes in place and removes keys that became `false` or `undefined`. */
export function syncDataAttrs(
  element: Element,
  prev: DataAttributes | undefined,
  next: DataAttributes | undefined,
): void {
  if (prev) {
    for (const key of Object.keys(prev)) {
      if (!DATA_ATTR_KEY.test(key)) continue;
      const nextVal = next?.[key as keyof DataAttributes];
      if (nextVal === undefined || nextVal === false) {
        setAttr(element, key, null);
      }
    }
  }
  if (next) {
    for (const [key, value] of Object.entries(next)) {
      if (!DATA_ATTR_KEY.test(key)) continue;
      if (value === undefined || value === false) setAttr(element, key, null);
      else setAttr(element, key, value === true ? '' : value);
    }
  }
}

export type Gap = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export const gapClass = (gap: Gap | undefined): string | undefined => (gap ? `pool-gap-${gap}` : undefined);

/** Focuses a connected control without scrolling when `focusSignal` turns positive or increments. */
export function syncFocusSignal(
  element: HTMLElement | null | undefined,
  prevSignal: number | undefined,
  nextSignal: number | undefined,
): number | undefined {
  if (nextSignal && nextSignal !== prevSignal) {
    queueMicrotask(() => {
      if (element?.isConnected) element.focus({ preventScroll: true });
    });
  }
  return nextSignal;
}
