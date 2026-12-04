import {
  el,
  nextId,
  setAttr,
  setChildren,
  setInputValue,
  type DomChild,
} from '@reploid/poolday-dom';
import { INPUT_GROUP_CLASS, shouldSubmitComposer } from './poolday-control-contract.js';
import { SettingHelp } from './rows.js';
import {
  cx,
  syncDataAttrs,
  syncFocusSignal,
  type ControlHandle,
  type DataAttributes,
} from './internal.js';

type CommonFieldProps = {
  readonly label: string;
  /** Keep the name for assistive technology but show no visible label. */
  readonly labelHidden?: boolean;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint?: string;
  readonly help?: string;
  /** Shown beneath the field and announced; also marks the field invalid. */
  readonly error?: string | undefined;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly autoFocus?: boolean;
  readonly focusSignal?: number;
  readonly data?: DataAttributes;
};

export type FieldProps = CommonFieldProps & {
  readonly type?: 'text' | 'search' | 'url' | 'email' | 'password' | 'number';
  readonly autoComplete?: string;
  /** Bounds of a number field. */
  readonly min?: number;
  readonly max?: number;
  /** Off for identifiers and codes, which are not words. */
  readonly spellCheck?: boolean;
};

export type TextAreaProps = CommonFieldProps & {
  readonly rows?: number;
  readonly bare?: boolean;
  readonly onSubmit?: () => void;
  /** The id of text shown outside the field that describes it, read after the label. */
  readonly describedBy?: string;
};

export type InputGroupProps = {
  readonly activity?: 'idle' | 'ready' | 'executing';
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type FieldHandle = ControlHandle<HTMLDivElement, FieldProps> & {
  readonly input: HTMLInputElement;
};

export type TextAreaHandle = ControlHandle<HTMLDivElement, TextAreaProps> & {
  readonly textarea: HTMLTextAreaElement;
};

function describedBy(
  id: string,
  hint: string | undefined,
  error: string | undefined,
  help: string | undefined,
): string | undefined {
  return [hint && `${id}-hint`, error && `${id}-error`, help && `${id}-help`]
    .filter(Boolean)
    .join(' ') || undefined;
}

function createFieldFrame(id: string, control: HTMLElement) {
  const labelEl = el('label', { htmlFor: id });
  const labelRow = el('div', { className: 'pool-setting-label' });
  const hintEl = el('p', { className: 'pool-caption pool-muted', id: `${id}-hint` });
  // Present before any message, so the first error is announced too.
  const errorEl = el('p', {
    className: 'pool-caption',
    id: `${id}-error`,
    attrs: { 'aria-live': 'polite' },
  });
  const element = el('div', { className: 'pool-stack pool-gap-xs' }, labelEl, control, errorEl);

  let prevHelpKey: string | undefined;
  let prevError = '';

  const update = (props: Pick<CommonFieldProps, 'label' | 'labelHidden' | 'hint' | 'help' | 'error'>) => {
    labelEl.className = cx('pool-small', props.labelHidden && 'pool-visually-hidden');
    labelEl.textContent = props.label;

    if (props.help) {
      const helpKey = `${props.label}\0${props.help}`;
      if (labelRow.parentNode !== element || helpKey !== prevHelpKey) {
        prevHelpKey = helpKey;
        setChildren(labelRow, labelEl, SettingHelp({ label: props.label, text: props.help, id: `${id}-help` }));
        if (labelRow.parentNode !== element) {
          element.insertBefore(labelRow, control);
        }
      }
    } else {
      prevHelpKey = undefined;
      if (labelRow.parentNode === element) {
        labelRow.remove();
        element.insertBefore(labelEl, control);
      }
    }

    if (props.hint) {
      hintEl.textContent = props.hint;
      if (hintEl.parentNode !== element) {
        element.insertBefore(hintEl, errorEl);
      }
    } else if (hintEl.parentNode === element) {
      hintEl.remove();
    }

    const nextError = props.error ?? '';
    if (nextError !== prevError) {
      prevError = nextError;
      errorEl.textContent = nextError;
    }
  };

  return { element, update };
}

function scheduleAutoFocus(control: HTMLElement, autoFocus: boolean | undefined): void {
  if (!autoFocus) return;
  queueMicrotask(() => {
    if (control.isConnected) control.focus({ preventScroll: true });
  });
}

/** Creates an updatable Field handle preserving `<label>`, `<input>`, and caret/selection. */
export function createField(initialProps: FieldProps): FieldHandle {
  const id = nextId('field');
  let current = initialProps;
  let prevFocusSignal: number | undefined;
  let lastInputValue: string | undefined;

  const input = el('input', {
    id,
    className: 'pool-input',
    on: {
      input: (event) => {
        const target = event.currentTarget as HTMLInputElement;
        lastInputValue = target.value;
        current.onChange(target.value);
      },
      change: (event) => {
        const target = event.currentTarget as HTMLInputElement;
        if (target.value === lastInputValue || target.value === current.value) {
          lastInputValue = undefined;
          return;
        }
        current.onChange(target.value);
      },
    },
  });
  const frame = createFieldFrame(id, input);

  const apply = (next: FieldProps, prevData: DataAttributes | undefined) => {
    input.type = next.type ?? 'text';
    setInputValue(input, next.value);
    setAttr(input, 'placeholder', next.placeholder);
    input.disabled = next.disabled ?? false;
    input.readOnly = next.readOnly ?? false;
    input.required = next.required ?? false;
    if (next.maxLength !== undefined) input.maxLength = next.maxLength;
    else input.removeAttribute('maxlength');
    setAttr(input, 'autocomplete', next.autoComplete);
    setAttr(input, 'min', next.min);
    setAttr(input, 'max', next.max);
    if (next.spellCheck !== undefined) {
      setAttr(input, 'spellcheck', next.spellCheck ? 'true' : 'false');
    } else {
      input.removeAttribute('spellcheck');
    }
    setAttr(input, 'aria-invalid', next.error ? true : undefined);
    setAttr(input, 'aria-describedby', describedBy(id, next.hint, next.error, next.help));
    syncDataAttrs(input, prevData, next.data);
    frame.update(next);
    prevFocusSignal = syncFocusSignal(input, prevFocusSignal, next.focusSignal);
  };

  apply(initialProps, undefined);
  scheduleAutoFocus(input, initialProps.autoFocus);

  return {
    element: frame.element,
    input,
    update(next) {
      const prevData = current.data;
      current = next;
      if (next.value !== lastInputValue) lastInputValue = undefined;
      apply(next, prevData);
    },
  };
}

/** A labelled single-line text field. The caller owns the value. */
export function Field(props: FieldProps): HTMLDivElement {
  return createField(props).element;
}

/** Creates an updatable TextArea handle preserving `<textarea>`, caret/selection, and submit handling. */
export function createTextArea(initialProps: TextAreaProps): TextAreaHandle {
  const id = nextId('textarea');
  let current = initialProps;
  let prevFocusSignal: number | undefined;
  let lastInputValue: string | undefined;

  const textarea = el('textarea', {
    id,
    on: {
      keydown: (event) => {
        if (current.onSubmit && shouldSubmitComposer(event)) {
          event.preventDefault();
          current.onSubmit();
        }
      },
      input: (event) => {
        const target = event.currentTarget as HTMLTextAreaElement;
        lastInputValue = target.value;
        current.onChange(target.value);
      },
      change: (event) => {
        const target = event.currentTarget as HTMLTextAreaElement;
        if (target.value === lastInputValue || target.value === current.value) {
          lastInputValue = undefined;
          return;
        }
        current.onChange(target.value);
      },
    },
  });
  const frame = createFieldFrame(id, textarea);

  const apply = (next: TextAreaProps, prevData: DataAttributes | undefined) => {
    textarea.className = cx((next.bare ?? false) ? 'pool-bare pool-body' : 'pool-input');
    textarea.rows = next.rows ?? 3;
    setInputValue(textarea, next.value);
    setAttr(textarea, 'placeholder', next.placeholder);
    textarea.disabled = next.disabled ?? false;
    textarea.readOnly = next.readOnly ?? false;
    textarea.required = next.required ?? false;
    if (next.maxLength !== undefined) textarea.maxLength = next.maxLength;
    else textarea.removeAttribute('maxlength');
    const described = [next.describedBy, describedBy(id, next.hint, next.error, next.help)]
      .filter(Boolean)
      .join(' ') || undefined;
    setAttr(textarea, 'aria-invalid', next.error ? true : undefined);
    setAttr(textarea, 'aria-describedby', described);
    syncDataAttrs(textarea, prevData, next.data);
    frame.update(next);
    prevFocusSignal = syncFocusSignal(textarea, prevFocusSignal, next.focusSignal);
  };

  apply(initialProps, undefined);
  scheduleAutoFocus(textarea, initialProps.autoFocus);

  return {
    element: frame.element,
    textarea,
    update(next) {
      const prevData = current.data;
      current = next;
      if (next.value !== lastInputValue) lastInputValue = undefined;
      apply(next, prevData);
    },
  };
}

/**
 * A labelled multi-line field. With `onSubmit`, Enter submits and Shift+Enter adds a line, as a
 * chat composer expects. `bare` drops the field's own material for use inside an InputGroup.
 */
export function TextArea(props: TextAreaProps): HTMLDivElement {
  return createTextArea(props).element;
}

/** Creates an updatable InputGroup handle preserving the composer wrapper. */
export function createInputGroup(
  initialProps: InputGroupProps,
): ControlHandle<HTMLDivElement, InputGroupProps> {
  let current = initialProps;
  let hasMountedChildren = false;
  let prevChildren: DomChild;
  const element = el('div', { className: INPUT_GROUP_CLASS });

  const apply = (next: InputGroupProps, prevData: DataAttributes | undefined) => {
    setAttr(element, 'data-activity', next.activity ?? 'idle');
    syncDataAttrs(element, prevData, next.data);
    if (!hasMountedChildren || next.children !== prevChildren) {
      hasMountedChildren = true;
      prevChildren = next.children;
      setChildren(element, next.children);
    }
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/**
 * One field made of several controls (the composer): the inset material with a prism edge, a
 * focus ring when any control inside has focus, and an activity edge while work runs.
 */
export function InputGroup(props: InputGroupProps): HTMLDivElement {
  return createInputGroup(props).element;
}
