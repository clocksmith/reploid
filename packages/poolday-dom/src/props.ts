import type { Props, Ref, StyleProp } from './vnode.js';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const HTML_NS = 'http://www.w3.org/1999/xhtml';

const BOOLEAN_PROPS = new Set([
  'checked',
  'disabled',
  'open',
  'selected',
  'readOnly',
  'required',
  'multiple',
  'hidden',
  'indeterminate',
  'inert',
]);

const SKIP_PROPS = new Set(['key', 'children', 'ref', 'defaultValue', 'defaultChecked']);

const HTML_ATTR_ALIASES: Readonly<Record<string, string>> = {
  htmlFor: 'for',
  tabIndex: 'tabindex',
  autoComplete: 'autocomplete',
  maxLength: 'maxlength',
  minLength: 'minlength',
  spellCheck: 'spellcheck',
  colSpan: 'colspan',
  rowSpan: 'rowspan',
  noValidate: 'novalidate',
  autoFocus: 'autofocus',
  popoverTarget: 'popovertarget',
  enterKeyHint: 'enterkeyhint',
  inputMode: 'inputmode',
  contentEditable: 'contenteditable',
};

const SVG_ATTR_ALIASES: Readonly<Record<string, string>> = {
  strokeWidth: 'stroke-width',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeDasharray: 'stroke-dasharray',
  strokeDashoffset: 'stroke-dashoffset',
  strokeMiterlimit: 'stroke-miterlimit',
  strokeOpacity: 'stroke-opacity',
  fillOpacity: 'fill-opacity',
  fillRule: 'fill-rule',
  clipRule: 'clip-rule',
  clipPath: 'clip-path',
  textAnchor: 'text-anchor',
  dominantBaseline: 'dominant-baseline',
  fontFamily: 'font-family',
  fontSize: 'font-size',
  tabIndex: 'tabindex',
};

const TEXT_INPUT_EXCLUDED = new Set(['checkbox', 'radio', 'file', 'button', 'submit', 'reset']);

const eventHandlers = new WeakMap<Element, Map<string, (e: Event) => void>>();
const eventDispatchers = new WeakMap<Element, Map<string, EventListener>>();
const lastInputValues = new WeakMap<Element, string>();

/** Creates an HTML or SVG element. */
export function createDomElement(tag: string, isSvg: boolean): Element {
  const useSvg = tag === 'svg' || isSvg;
  return useSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
}

/** Returns the SVG namespace flag for children of `tag`. */
export function childIsSvg(tag: string, parentIsSvg: boolean): boolean {
  if (tag === 'svg') return true;
  if (tag === 'foreignObject') return false;
  return parentIsSvg;
}

/** Applies either a callback ref or mutable ref object cleanly. */
export function applyRef(ref: unknown, value: Element | null): void {
  if (!ref) return;
  if (typeof ref === 'function') {
    (ref as (el: Element | null) => void)(value);
    return;
  }
  if (typeof ref === 'object' && 'current' in ref) {
    (ref as { current: Element | null }).current = value;
  }
}

function isLiveTextOrRangeControl(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !TEXT_INPUT_EXCLUDED.has(el.type);
}

type EventSpec = { readonly name: string; readonly capture: boolean };

function eventSpecsOf(el: Element, prop: string, props: Props): EventSpec[] {
  if (prop.length < 3 || !prop.startsWith('on')) return [];
  const third = prop.charCodeAt(2);
  if (third < 65 || third > 90) return [];
  const capture = prop.endsWith('Capture') && prop.length > 9;
  const base = capture ? prop.slice(0, -7) : prop;
  if (base === 'onDblClick' || base === 'onDoubleClick') return [{ name: 'dblclick', capture }];
  if (base === 'onFocus') return [{ name: 'focusin', capture }];
  if (base === 'onBlur') return [{ name: 'focusout', capture }];
  if (base === 'onChange' && !('onInput' in props) && isLiveTextOrRangeControl(el)) {
    return [
      { name: 'input', capture },
      { name: 'change', capture },
    ];
  }
  return [{ name: base.slice(2).toLowerCase(), capture }];
}

function bindEvent(el: Element, spec: EventSpec, handler: unknown, dedupeChange: boolean): void {
  const key = spec.capture ? `${spec.name}:capture` : spec.name;
  let handlers = eventHandlers.get(el);
  let dispatchers = eventDispatchers.get(el);
  if (!handlers) {
    handlers = new Map();
    dispatchers = new Map();
    eventHandlers.set(el, handlers);
    eventDispatchers.set(el, dispatchers);
  }
  const activeDispatchers = dispatchers as Map<string, EventListener>;
  if (typeof handler !== 'function') {
    const existing = activeDispatchers.get(key);
    if (existing) {
      el.removeEventListener(spec.name, existing, spec.capture);
      activeDispatchers.delete(key);
    }
    handlers.delete(key);
    return;
  }
  handlers.set(key, handler as (e: Event) => void);
  if (!activeDispatchers.has(key)) {
    const listener: EventListener = (event) => {
      if (!('nativeEvent' in event)) {
        Object.defineProperty(event, 'nativeEvent', { value: event, configurable: true });
      }
      if (dedupeChange && 'value' in el && typeof (el as HTMLInputElement).value === 'string') {
        const currentVal = (el as HTMLInputElement).value;
        if (spec.name === 'input') lastInputValues.set(el, currentVal);
        else if (spec.name === 'change' && lastInputValues.get(el) === currentVal) return;
      }
      eventHandlers.get(el)?.get(key)?.(event);
    };
    activeDispatchers.set(key, listener);
    el.addEventListener(spec.name, listener, spec.capture);
  }
}

type SavedSelection = {
  readonly start: number;
  readonly end: number;
  readonly dir: 'forward' | 'backward' | 'none';
};

function captureSelection(el: HTMLInputElement | HTMLTextAreaElement): SavedSelection | null {
  try {
    if (el.selectionStart === null) return null;
    return {
      start: el.selectionStart,
      end: el.selectionEnd ?? el.selectionStart,
      dir: el.selectionDirection ?? 'none',
    };
  } catch {
    /* Selection properties throw on non-text input types (e.g., radio, checkbox, range). */
    return null;
  }
}

function restoreSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
  sel: SavedSelection | null,
  max: number,
): void {
  if (!sel) return;
  try {
    el.setSelectionRange(Math.min(sel.start, max), Math.min(sel.end, max), sel.dir);
  } catch {
    /* Ignore selection restoration when input type does not support selection ranges. */
  }
}

function setDomAttribute(el: Element, name: string, value: unknown): void {
  if (value === null || value === undefined || value === false) {
    if (name.startsWith('aria-') && value === false) el.setAttribute(name, 'false');
    else el.removeAttribute(name);
    return;
  }
  if (value === true) {
    el.setAttribute(name, name.startsWith('aria-') || name.startsWith('data-') ? 'true' : '');
    return;
  }
  el.setAttribute(name, String(value));
}

function syncControlledValue(el: Element, rawValue: unknown): void {
  const next = rawValue == null ? '' : String(rawValue);
  if (!(
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  )) {
    setDomAttribute(el, 'value', rawValue == null ? false : next);
    return;
  }
  if (el.value === next) return;
  const focusedText = el.ownerDocument?.activeElement === el && !(el instanceof HTMLSelectElement);
  const sel = focusedText ? captureSelection(el as HTMLInputElement | HTMLTextAreaElement) : null;
  el.value = next;
  if (focusedText) restoreSelection(el as HTMLInputElement | HTMLTextAreaElement, sel, next.length);
}

function applyStyle(el: Element, prev: unknown, next: unknown): void {
  const htmlEl = el as HTMLElement | SVGElement;
  if (!('style' in htmlEl)) return;
  if (typeof next === 'string') {
    htmlEl.style.cssText = next;
    return;
  }
  if (!next || typeof next !== 'object') {
    htmlEl.removeAttribute('style');
    return;
  }
  if (prev && typeof prev === 'object') {
    for (const key of Object.keys(prev as StyleProp)) {
      if (!(key in (next as StyleProp))) htmlEl.style.removeProperty(key);
    }
  }
  for (const [key, val] of Object.entries(next as StyleProp)) {
    if (val === null || val === undefined) {
      htmlEl.style.removeProperty(key);
    } else if (key.startsWith('--')) {
      htmlEl.style.setProperty(key, String(val));
    } else {
      (htmlEl.style as unknown as Record<string, string>)[key] = String(val);
    }
  }
}

function setBooleanOrAttr(
  el: Element,
  key: string,
  prevValue: unknown,
  value: unknown,
  isSvg: boolean,
): void {
  if (BOOLEAN_PROPS.has(key) && !isSvg) {
    if (key === 'open' && value === undefined && prevValue === undefined) return;
    (el as unknown as Record<string, boolean>)[key] = Boolean(value);
    if (key === 'inert') setDomAttribute(el, 'inert', Boolean(value));
    return;
  }
  const attrName = isSvg ? (SVG_ATTR_ALIASES[key] ?? key) : (HTML_ATTR_ALIASES[key] ?? key);
  setDomAttribute(el, attrName, value);
}

function setSingleProp(
  el: Element,
  key: string,
  prevValue: unknown,
  value: unknown,
  nextProps: Props,
  isSvg: boolean,
): void {
  if (SKIP_PROPS.has(key)) return;
  const specs = eventSpecsOf(el, key, nextProps);
  if (specs.length > 0) {
    const dedupe = specs.length > 1;
    for (const spec of specs) bindEvent(el, spec, value, dedupe);
    return;
  }
  if (key === 'class' || key === 'className') {
    setDomAttribute(el, 'class', value === '' ? false : value);
    return;
  }
  if (key === 'style') {
    applyStyle(el, prevValue, value);
    return;
  }
  if (key === 'value' && !isSvg) {
    syncControlledValue(el, value);
    return;
  }
  setBooleanOrAttr(el, key, prevValue, value, isSvg);
}

/** Applies initial uncontrolled default props and `autoFocus` on fresh element creation. */
export function applyMountProps(el: Element, props: Props): void {
  if (
    'defaultValue' in props &&
    !('value' in props) &&
    (el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement)
  ) {
    el.value = String(props.defaultValue ?? '');
  }
  if ('defaultChecked' in props && !('checked' in props) && el instanceof HTMLInputElement) {
    el.checked = Boolean(props.defaultChecked);
  }
  if (props.autoFocus && el instanceof HTMLElement) {
    queueMicrotask(() => {
      if (el.isConnected) el.focus();
    });
  }
}

/** Diffs element props cleanly and manages delegated events, caret preservation, and SVG attributes. */
export function patchProps(el: Element, prevProps: Props, nextProps: Props, isSvg: boolean): void {
  for (const key of Object.keys(prevProps)) {
    if (key in nextProps) continue;
    setSingleProp(el, key, prevProps[key], undefined, nextProps, isSvg);
  }
  for (const key of Object.keys(nextProps)) {
    const prevValue = prevProps[key];
    const nextValue = nextProps[key];
    if (key === 'value' || key === 'checked' || prevValue !== nextValue) {
      setSingleProp(el, key, prevValue, nextValue, nextProps, isSvg);
    }
  }
  if (prevProps.ref !== nextProps.ref) {
    applyRef(prevProps.ref as Ref, null);
    applyRef(nextProps.ref as Ref, el);
  }
}
