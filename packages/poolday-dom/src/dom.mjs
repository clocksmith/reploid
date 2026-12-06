/**
 * Pure imperative DOM construction helpers. No virtual DOM, no JSX, no reconciler.
 * Every helper creates or updates real browser DOM nodes directly.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

let idCounter = 0;

/** Returns a document-unique id for pairing labels and controls. */
export function nextId(prefix = 'vws') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Appends flattened DOM children (skipping null, undefined, and booleans) to `parent`. */
export function appendChildren(parent, ...children) {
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
  children,
  out                       = [],
) {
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
  parent,
  ...children
) {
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
  const retained = new Set      (items.filter((item) => item instanceof Node));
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
export function fragment(...children) {
  const frag = document.createDocumentFragment();
  appendChildren(frag, ...children);
  return frag;
}

/** Creates a transparent container (`display: contents`) for dynamic route or gate switching. */
export function createSlot() {
  return el('div', { style: { display: 'contents' } });
}

/** Sets or removes a DOM attribute based on a typed value (preserving `aria-*="false"`). */
export function setAttr(
  element,
  name,
  value,
) {
  if (value === undefined || value === null || (value === false && !name.startsWith('aria-'))) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
    return;
  }
  const next = String(value);
  if (element.getAttribute(name) !== next) element.setAttribute(name, next);
}

/** Applies CSS properties (including custom properties like `--ui-seed`) to an HTML or SVG element. */
export function setStyle(
  element,
  style,
) {
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined) {
      if (key.startsWith('--')) element.style.removeProperty(key);
      else (element.style)[key] = '';
    } else if (key.startsWith('--')) {
      element.style.setProperty(key, value);
    } else {
      (element.style)[key] = value;
    }
  }
}

/** Updates an `<input>` or `<textarea>` value while preserving selection/caret if focused. */
export function setInputValue(
  target,
  nextValue,
) {
  if (target.value === nextValue) return;
  const focused = target.ownerDocument?.activeElement === target;
  let start                = null;
  let end                = null;
  let dir                                         = null;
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

function applyDatasetProps(node, dataset) {
  if (!dataset || !(node instanceof HTMLElement || node instanceof SVGElement)) return;
  for (const [key, value] of Object.entries(dataset)) {
    if (value === undefined) delete node.dataset[key];
    else node.dataset[key] = String(value);
  }
}

function applyAttributeProps(node, attrs) {
  if (!attrs) return;
  for (const [key, value] of Object.entries(attrs)) {
    setAttr(node, key, value);
  }
}

function applyEventMap                   (
  node,
  events,
  capture,
) {
  if (!events) return;
  for (const [eventName, handler] of Object.entries(events)) {
    if (typeof handler === 'function') {
      node.addEventListener(
        eventName,
        handler,
        capture ? { capture: true } : undefined,
      );
    }
  }
}

function applyCommonProps                   (node, props) {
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
]         ;

const PROP_DOM_ALIASES                                   = {
  autoComplete: 'autocomplete',
};

function applyElementProps                                       (
  node,
  props,
) {
  const bag = node;
  const input = props;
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
export function el                                       (
  tag,
  props,
  ...children
) {
  const node = document.createElement(tag);
  if (props) {
    applyElementProps(node, props);
    applyCommonProps(node, props);
  }
  appendChildren(node, ...children);
  // Apply `<select>` value after option children exist so the matching option stays selected.
  if (props?.value !== undefined && tag === 'select') {
    (node).value = String(props.value);
  }
  props?.ref?.(node);
  return node;
}

/** Creates an SVG element inside `SVG_NS`, applies shared props/listeners, and appends children. */
export function svg                                      (
  tag,
  props,
  ...children
) {
  const node = document.createElementNS(SVG_NS, tag);
  if (props) {
    applyCommonProps(node, props);
    props.ref?.(node);
  }
  appendChildren(node, ...children);
  return node;
}

function computeLis(seq) {
  const tails           = [];
  const prev = new Array        (seq.length).fill(-1);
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
  const out = new Array        (tails.length);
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
export function keyedList                                        (
  container,
  keyOf,
  createRow,
) {
  const rows = new Map           ();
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
      const oldIndexByEl = new Map                 ();
      for (let i = 0; i < container.children.length; i += 1) {
        oldIndexByEl.set(container.children[i] , i);
      }
      const nextRows      = new Array(items.length);
      const oldIndices           = new Array(items.length);
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i] ;
        const key = nextKeys[i] ;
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
      let anchor                 = null;
      for (let i = nextRows.length - 1; i >= 0; i -= 1) {
        const row = nextRows[i] ;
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
