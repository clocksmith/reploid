/**
 * Pure imperative DOM construction helpers. No virtual DOM, no JSX, no reconciler.
 * Every helper creates or updates real browser DOM nodes directly.
 */
export declare const SVG_NS = "http://www.w3.org/2000/svg";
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
export type ElementProps<K extends keyof HTMLElementTagNameMap> = CommonElementProps<HTMLElementTagNameMap[K]> & {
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
/** Returns a document-unique id for pairing labels and controls. */
export declare function nextId(prefix?: string): string;
/** Appends flattened DOM children (skipping null, undefined, and booleans) to `parent`. */
export declare function appendChildren(parent: Node, ...children: readonly DomChild[]): void;
/** Replaces children of `parent`, keeping unchanged DOM nodes attached to preserve focus/state. */
export declare function setChildren(parent: Element | DocumentFragment, ...children: readonly DomChild[]): void;
/** Creates a DocumentFragment containing the supplied children. */
export declare function fragment(...children: readonly DomChild[]): DocumentFragment;
/** Creates a transparent container (`display: contents`) for dynamic route or gate switching. */
export declare function createSlot(): HTMLDivElement;
/** Sets or removes a DOM attribute based on a typed value (preserving `aria-*="false"`). */
export declare function setAttr(element: Element, name: string, value: string | boolean | number | null | undefined): void;
/** Applies CSS properties (including custom properties like `--ui-seed`) to an HTML or SVG element. */
export declare function setStyle(element: HTMLElement | SVGElement, style: Readonly<Record<string, string | undefined>>): void;
/** Updates an `<input>` or `<textarea>` value while preserving selection/caret if focused. */
export declare function setInputValue(target: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void;
/**
 * Creates a real HTML element, applies its properties and event listeners, and appends children.
 * Returns the concrete DOM element directly.
 */
export declare function el<K extends keyof HTMLElementTagNameMap>(tag: K, props?: ElementProps<K> | null, ...children: readonly DomChild[]): HTMLElementTagNameMap[K];
/** Creates an SVG element inside `SVG_NS`, applies shared props/listeners, and appends children. */
export declare function svg<K extends keyof SVGElementTagNameMap>(tag: K, props?: CommonElementProps<SVGElementTagNameMap[K]> | null, ...children: readonly DomChild[]): SVGElementTagNameMap[K];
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
/**
 * Reconciles a keyed list directly inside `container` without a virtual DOM.
 * Uses LIS ordering so surviving elements (and focus inside them) stay anchored when possible.
 * `createRow(item)` must show its first item itself; `row.update` runs only for later items.
 */
export declare function keyedList<T, R extends KeyedRow<T> = KeyedRow<T>>(container: Element, keyOf: (item: T) => string, createRow: (item: T) => R): KeyedListHandle<T, R>;
