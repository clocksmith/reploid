import { createSlot, el, setAttr, setChildren, type DomChild } from '@reploid/poolday-dom';
import { syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type CodeBlockProps = {
  readonly children: string;
  readonly label?: string;
  readonly data?: DataAttributes;
};

export type ShareBarProps = {
  readonly label: string;
  readonly shares: ReadonlyArray<number>;
  readonly data?: DataAttributes;
};

export type FilePickerProps = {
  readonly label: string;
  readonly accept?: string;
  readonly multiple?: boolean;
  readonly onFiles: (files: File[]) => void;
  readonly children: DomChild | ((open: () => void) => DomChild);
  readonly data?: DataAttributes;
};

export type FilePickerHandle = ControlHandle<HTMLDivElement, FilePickerProps> & {
  open(): void;
};

/** Creates an updatable CodeBlock handle preserving the underlying pre element. */
export function createCodeBlock(
  initialProps: CodeBlockProps,
): ControlHandle<HTMLPreElement, CodeBlockProps> {
  let current = initialProps;
  const element = el('pre', { className: 'pool-well pool-caption pool-mono' });

  const apply = (next: CodeBlockProps, prevData: DataAttributes | undefined) => {
    element.textContent = next.children;
    setAttr(element, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);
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

/** A stored record or an error shown verbatim: monospaced, on an inset well, scrolling sideways when long. */
export function CodeBlock(props: CodeBlockProps): HTMLPreElement {
  return createCodeBlock(props).element;
}

/** Creates an updatable ShareBar handle preserving the underlying bar and segment elements. */
export function createShareBar(
  initialProps: ShareBarProps,
): ControlHandle<HTMLDivElement, ShareBarProps> {
  let current = initialProps;
  const element = el('div', { className: 'pool-bar', role: 'img' });
  const spans: HTMLSpanElement[] = [];

  const apply = (next: ShareBarProps, prevData: DataAttributes | undefined) => {
    setAttr(element, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);
    while (spans.length > next.shares.length) spans.pop();
    for (let i = 0; i < next.shares.length; i += 1) {
      let span = spans[i];
      if (!span) {
        span = el('span');
        spans[i] = span;
      }
      span.style.setProperty('--pool-param-share', String(next.shares[i]));
    }
    setChildren(element, spans);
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
 * Recorded shares of one whole as a proportional bar, for example each computer's share of an answer's step time.
 * `label` states every share in words; the bar itself is decoration for sighted readers.
 */
export function ShareBar(props: ShareBarProps): HTMLDivElement {
  return createShareBar(props).element;
}

/** Creates an updatable FilePicker handle preserving the hidden file input across updates. */
export function createFilePicker(
  initialProps: FilePickerProps,
): FilePickerHandle {
  let current = initialProps;
  let hasMounted = false;
  let prevChild: DomChild;
  const slot = createSlot();
  slot.className = 'pool-file-picker';
  const input = el('input', {
    type: 'file',
    hidden: true,
    on: {
      change: () => {
        const files = [...(input.files ?? [])];
        // Cleared, so choosing the same file again reports it again.
        input.value = '';
        if (files.length) current.onFiles(files);
      },
    },
  });
  const open = () => input.click();

  const apply = (next: FilePickerProps, prevData: DataAttributes | undefined) => {
    setAttr(input, 'accept', next.accept);
    input.multiple = Boolean(next.multiple);
    setAttr(input, 'aria-label', next.label);
    syncDataAttrs(input, prevData, next.data);
    if (typeof next.children === 'function') {
      hasMounted = false;
      setChildren(slot, next.children(open), input);
    } else if (!hasMounted || !Object.is(next.children, prevChild)) {
      hasMounted = true;
      prevChild = next.children;
      setChildren(slot, next.children, input);
    }
  };

  apply(initialProps, undefined);

  return {
    element: slot,
    open,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/**
 * Chooses files from this computer. `children` renders the control that opens the chooser (a Button or a ListItem
 * given `open` as its action), so the chooser takes whatever look the place needs; `label` names the chooser itself.
 */
export function FilePicker(props: FilePickerProps): HTMLDivElement {
  return createFilePicker(props).element;
}
