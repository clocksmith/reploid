import { el, nextId, setAttr } from '@reploid/poolday-dom';
import {
  createValueChangeHandlers,
  syncDataAttrs,
  type ControlHandle,
  type DataAttributes,
} from './internal.js';

export type RangeFieldProps = {
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
  readonly format?: (value: number) => string;
  readonly disabled?: boolean;
  readonly data?: DataAttributes;
};

/** Creates an updatable RangeField handle preserving the slider element across updates. */
export function createRangeField(
  initialProps: RangeFieldProps,
): ControlHandle<HTMLDivElement, RangeFieldProps> {
  const id = nextId('range');
  let current = initialProps;
  const changes = createValueChangeHandlers(
    () => String(current.value),
    (raw) => current.onChange(Number(raw)),
  );

  const labelEl = el('label', { className: 'pool-small', htmlFor: id });
  const input = el('input', {
    id,
    className: 'pool-range',
    type: 'range',
    min: initialProps.min ?? 0,
    max: initialProps.max ?? 100,
    step: initialProps.step ?? 1,
    value: initialProps.value,
    on: {
      input: (event) => changes.onInput((event.currentTarget as HTMLInputElement).value),
      change: (event) => changes.onChange((event.currentTarget as HTMLInputElement).value),
    },
  });
  const output = el('output', { className: 'pool-small pool-mono', htmlFor: id });
  const element = el('div', { className: 'pool-row pool-gap-sm pool-range-field' }, labelEl, input, output);

  const apply = (next: RangeFieldProps, prevData: DataAttributes | undefined) => {
    const min = next.min ?? 0;
    const max = next.max ?? 100;
    const step = next.step ?? 1;
    const format = next.format ?? ((value: number) => String(value));
    const formatted = format(next.value);

    labelEl.textContent = next.label;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    if (Number(input.value) !== next.value) {
      input.value = String(next.value);
    }
    input.disabled = next.disabled ?? false;
    setAttr(input, 'aria-valuetext', formatted);
    syncDataAttrs(input, prevData, next.data);
    output.textContent = formatted;
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      changes.syncPropValue(String(next.value));
      apply(next, prevData);
    },
  };
}

/**
 * A value on a bounded scale, chosen by dragging or with the arrow keys; the current value is written beside the
 * track in the caller's words (`format`), so it is read as well as seen.
 */
export function RangeField(props: RangeFieldProps): HTMLDivElement {
  return createRangeField(props).element;
}
