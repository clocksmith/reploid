/**
 * Pure imperative DOM construction helpers. No virtual DOM, no JSX, no reconciler.
 * Every helper creates or updates real browser DOM nodes directly.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

export type DomChild = Node | string | number | boolean | null | undefined | readonly DomChild[];

export type EventMap = HTMLElementEventMap;

export type CommonElementProps<E extends Element> = {
  readonly className?: string;
  readonly id?: string;
  readonly role?: string;
  readonly tabIndex?: number;
  readonly dataset?: Readonly<Record<string, string | boolean | undefined>>;
  readonly attrs?: Readonly<Record<string, string | boolean | number | null | undefined>>;
  readonly style?: Readonly<Record<string, string | undefined>>;
  readonly on?: {
    readonly [K in keyof EventMap]?: (event: EventMap[K]) => void;
  };
  readonly onCapture?: {
    readonly [K in keyof EventMap]?: (event: EventMap[K]) => void;
  };
  readonly ref?: (element: E) => void;
};

export type ElementProps<K extends keyof HTMLElementTagNameMap> = CommonElementProps<
  HTMLElementTagNameMap[K]
> & {
  readonly type?: string;
  readonly name?: string;
  readonly htmlFor?: string;
  readonly placeholder?: string;
  readonly value?: string | number;
  readonly checked?: boolean;
  readonly rows?: number;
  readonly cols?: number;
  readonly size?: number;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly multiple?: boolean;
  readonly open?: boolean;
  readonly inert?: boolean;
  readonly hidden?: boolean;
  readonly title?: string;
  readonly accept?: string;
  readonly autoComplete?: string;
  readonly enterKeyHint?: string;
  readonly inputMode?: string;
  readonly spellCheck?: boolean;
  readonly min?: string | number;
  readonly max?: string | number;
  readonly step?: string | number;
  readonly maxLength?: number;
  readonly minLength?: number;
  readonly href?: string;
  readonly target?: string;
  readonly rel?: string;
  readonly download?: string;
  readonly src?: string;
  readonly alt?: string;
  readonly dateTime?: string;
  readonly scope?: string;
  readonly colSpan?: number;
  readonly rowSpan?: number;
  readonly width?: string | number;
  readonly height?: string | number;
  readonly popover?: '' | 'auto' | 'manual';
  readonly popoverTarget?: string;
};

let idCounter = 0;

/** Returns a document-unique id for pairing labels and controls. */
export function nextId(prefix = 'vws'): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Appends flattened DOM children (skipping null, undefined, and booleans) to `parent`. */
export function appendChildren(parent: Node, ...children: readonly DomChild[]): void {
  for (const child of children) {
    if (child === null || child === undefined || typeof child === 'boolean') continue;
    if (Array.isArray(child)) {
      appendChildren(parent, ...child);
      continue;
    }
    if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

function collectChildren(
  children: readonly DomChild[],
  out: Array<Node | string> = [],
): Array<Node | string> {
  for (const child of children) {
    if (child === null || child === undefined || typeof child === 'boolean') continue;
    if (Array.isArray(child)) {
      collectChildren(child, out);
    } else if (child instanceof Node) {
      if (child.nodeType === 11) out.push(...Array.from(child.childNodes));
      else out.push(child);
    } else {
      out.push(String(child));
    }
  }
  return out;
}

/** Replaces children of `parent`, keeping unchanged DOM nodes attached to preserve focus/state. */
export function setChildren(
  parent: Element | DocumentFragment,
  ...children: readonly DomChild[]
): void {
  const items = collectChildren(children);
  const existing = Array.from(parent.childNodes);
  if (
    existing.length === items.length &&
    items.every((item, i) =>
      typeof item === 'string'
        ? existing[i]?.nodeType === 3 && existing[i].textContent === item
        : existing[i] === item,
    )
  ) {
    return;
  }
  const retained = new Set<Node>(items.filter((item): item is Node => item instanceof Node));
  for (const node of existing) {
    if (!retained.has(node)) node.parentNode?.removeChild(node);
  }
  let cursor = parent.firstChild;
  for (const item of items) {
    const nextNode = typeof item === 'string' ? document.createTextNode(item) : item;
    if (cursor === nextNode) cursor = cursor.nextSibling;
    else parent.insertBefore(nextNode, cursor);
  }
}

/** Creates a DocumentFragment containing the supplied children. */
export function fragment(...children: readonly DomChild[]): DocumentFragment {
  const frag = document.createDocumentFragment();
  appendChildren(frag, ...children);
  return frag;
}

/** Creates a transparent container (`display: contents`) for dynamic route or gate switching. */
export function createSlot(): HTMLDivElement {
  return el('div', { style: { display: 'contents' } });
}

/** Sets or removes a DOM attribute based on a typed value (preserving `aria-*="false"`). */
export function setAttr(
  element: Element,
  name: string,
  value: string | boolean | number | null | undefined,
): void {
  if (value === undefined || value === null || (value === false && !name.startsWith('aria-'))) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
    return;
  }
  const next = value === false ? 'false' : value === true ? 'true' : String(value);
  if (element.getAttribute(name) !== next) element.setAttribute(name, next);
}

/** Applies CSS properties (including custom properties like `--ui-seed`) to an HTML or SVG element. */
export function setStyle(
  element: HTMLElement | SVGElement,
  style: Readonly<Record<string, string | undefined>>,
): void {
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined) {
      if (key.startsWith('--')) element.style.removeProperty(key);
      else (element.style as unknown as Record<string, string>)[key] = '';
    } else if (key.startsWith('--')) {
      element.style.setProperty(key, value);
    } else {
      (element.style as unknown as Record<string, string>)[key] = value;
    }
  }
}

/** Updates an `<input>` or `<textarea>` value while preserving selection/caret if focused. */
export function setInputValue(
  target: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
): void {
  if (target.value === nextValue) return;
  const focused = target.ownerDocument?.activeElement === target;
  let start: number | null = null;
  let end: number | null = null;
  let dir: 'forward' | 'backward' | 'none' | null = null;
  if (focused) {
    try {
      start = target.selectionStart;
      end = target.selectionEnd;
      dir = target.selectionDirection;
    } catch {
      /* Selection is unsupported on non-text input types. */
    }
  }
  target.value = nextValue;
  if (focused && start !== null) {
    try {
      const max = nextValue.length;
      target.setSelectionRange(Math.min(start, max), Math.min(end ?? start, max), dir ?? 'none');
    } catch {
      /* Ignore selection restore when unsupported by input type. */
    }
  }
}

function applyDatasetProps(node: Element, dataset: CommonElementProps<Element>['dataset']): void {
  if (!dataset || !(node instanceof HTMLElement || node instanceof SVGElement)) return;
  for (const [key, value] of Object.entries(dataset)) {
    if (value === undefined) delete node.dataset[key];
    else node.dataset[key] = String(value);
  }
}

function applyAttributeProps(node: Element, attrs: CommonElementProps<Element>['attrs']): void {
  if (!attrs) return;
  for (const [key, value] of Object.entries(attrs)) {
    setAttr(node, key, value);
  }
}

function applyEventMap<E extends Element>(
  node: E,
  events: CommonElementProps<E>['on'] | CommonElementProps<E>['onCapture'],
  capture: boolean,
): void {
  if (!events) return;
  for (const [eventName, handler] of Object.entries(events)) {
    if (typeof handler === 'function') {
      node.addEventListener(
        eventName,
        handler as EventListener,
        capture ? { capture: true } : undefined,
      );
    }
  }
}

function applyCommonProps<E extends Element>(node: E, props: CommonElementProps<E>): void {
  if (props.className !== undefined) node.setAttribute('class', props.className);
  if (props.id !== undefined) node.id = props.id;
  if (props.role !== undefined) node.setAttribute('role', props.role);
  if (props.tabIndex !== undefined && (node instanceof HTMLElement || node instanceof SVGElement)) {
    node.tabIndex = props.tabIndex;
  }
  applyDatasetProps(node, props.dataset);
  applyAttributeProps(node, props.attrs);
  if (props.style && (node instanceof HTMLElement || node instanceof SVGElement)) {
    setStyle(node, props.style);
  }
  applyEventMap(node, props.on, false);
  applyEventMap(node, props.onCapture, true);
}

const ORDERED_ELEMENT_PROPS = [
  'type',
  'min',
  'max',
  'step',
  'name',
  'htmlFor',
  'placeholder',
  'rows',
  'cols',
  'size',
  'disabled',
  'readOnly',
  'required',
  'multiple',
  'open',
  'inert',
  'hidden',
  'title',
  'accept',
  'autoComplete',
  'enterKeyHint',
  'inputMode',
  'maxLength',
  'minLength',
  'href',
  'target',
  'rel',
  'download',
  'src',
  'alt',
  'dateTime',
  'scope',
  'colSpan',
  'rowSpan',
  'width',
  'height',
  'checked',
  'value',
] as const;

const PROP_DOM_ALIASES: Readonly<Record<string, string>> = {
  autoComplete: 'autocomplete',
};

function applyElementProps<K extends keyof HTMLElementTagNameMap>(
  node: HTMLElementTagNameMap[K],
  props: ElementProps<K>,
): void {
  const bag = node as unknown as Record<string, unknown>;
  const input = props as unknown as Record<string, unknown>;
  for (const key of ORDERED_ELEMENT_PROPS) {
    const val = input[key];
    if (val === undefined) continue;
    const domKey = PROP_DOM_ALIASES[key] ?? key;
    if (key === 'value') bag[domKey] = String(val);
    else bag[domKey] = val;
  }
  if (props.spellCheck !== undefined)
    setAttr(node, 'spellcheck', props.spellCheck ? 'true' : 'false');
  if (props.popover !== undefined)
    setAttr(node, 'popover', props.popover === '' ? '' : props.popover);
  if (props.popoverTarget !== undefined) setAttr(node, 'popovertarget', props.popoverTarget);
}

/**
 * Creates a real HTML element, applies its properties and event listeners, and appends children.
 * Returns the concrete DOM element directly.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElementProps<K> | null,
  ...children: readonly DomChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props) {
    applyElementProps(node, props);
    applyCommonProps(node, props);
  }
  appendChildren(node, ...children);
  // Apply `<select>` value after option children exist so the matching option stays selected.
  if (props?.value !== undefined && tag === 'select') {
    (node as unknown as HTMLSelectElement).value = String(props.value);
  }
  props?.ref?.(node);
  return node;
}

/** Creates an SVG element inside `SVG_NS`, applies shared props/listeners, and appends children. */
export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  props?: CommonElementProps<SVGElementTagNameMap[K]> | null,
  ...children: readonly DomChild[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (props) {
    applyCommonProps(node, props);
    props.ref?.(node);
  }
  appendChildren(node, ...children);
  return node;
}

export type KeyedRow<T> = {
  readonly element: Element;
  update(item: T): void;
  dispose?(): void;
};

export type KeyedListHandle<T, R extends KeyedRow<T> = KeyedRow<T>> = {
  update(items: readonly T[]): void;
  /** The live row for `key`, for a targeted update that should not touch the rest of the list. */
  get(key: string): R | undefined;
  dispose(): void;
};

function computeLis(seq: readonly number[]): number[] {
  const tails: number[] = [];
  const prev = new Array<number>(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i += 1) {
    const val = seq[i] ?? -1;
    if (val < 0) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((seq[tails[mid] ?? 0] ?? -1) < val) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1] ?? -1;
    tails[lo] = i;
  }
  const out = new Array<number>(tails.length);
  let k = tails.length ? (tails[tails.length - 1] ?? -1) : -1;
  for (let idx = tails.length - 1; idx >= 0; idx -= 1) {
    out[idx] = k;
    k = prev[k] ?? -1;
  }
  return out;
}

/**
 * Reconciles a keyed list directly inside `container` without a virtual DOM.
 * Uses LIS ordering so surviving elements (and focus inside them) stay anchored when possible.
 * `createRow(item)` must show its first item itself; `row.update` runs only for later items.
 */
export function keyedList<T, R extends KeyedRow<T> = KeyedRow<T>>(
  container: Element,
  keyOf: (item: T) => string,
  createRow: (item: T) => R,
): KeyedListHandle<T, R> {
  const rows = new Map<string, R>();
  return {
    get: (key) => rows.get(key),
    update(items) {
      const nextKeys = items.map(keyOf);
      const nextKeySet = new Set(nextKeys);
      for (const [key, row] of [...rows.entries()]) {
        if (!nextKeySet.has(key)) {
          row.element.remove();
          row.dispose?.();
          rows.delete(key);
        }
      }
      const oldIndexByEl = new Map<Element, number>();
      for (let i = 0; i < container.children.length; i += 1) {
        oldIndexByEl.set(container.children[i]!, i);
      }
      const nextRows: R[] = new Array(items.length);
      const oldIndices: number[] = new Array(items.length);
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const key = nextKeys[i]!;
        let row = rows.get(key);
        if (!row) {
          row = createRow(item);
          rows.set(key, row);
          oldIndices[i] = -1;
        } else {
          row.update(item);
          oldIndices[i] = oldIndexByEl.get(row.element) ?? -1;
        }
        nextRows[i] = row;
      }
      const lis = new Set(computeLis(oldIndices));
      let anchor: Element | null = null;
      for (let i = nextRows.length - 1; i >= 0; i -= 1) {
        const row = nextRows[i]!;
        if ((oldIndices[i] ?? -1) < 0 || !lis.has(i)) {
          container.insertBefore(row.element, anchor);
        }
        anchor = row.element;
      }
    },
    dispose() {
      for (const row of rows.values()) {
        row.element.remove();
        row.dispose?.();
      }
      rows.clear();
    },
  };
}
