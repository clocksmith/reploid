import {
  Fragment,
  h,
  type Child,
  type CSSProperties,
  type DOMEvent,
  type Key,
  type Ref,
} from './vnode.js';

export { Fragment };

type ChildrenProp = { readonly children?: Child };

export function jsx(
  type: Parameters<typeof h>[0],
  props: Record<string, unknown> | null | undefined,
  key?: Key,
) {
  const nextProps = key === undefined ? (props ?? {}) : { ...(props ?? {}), key };
  return h(type as string & typeof Fragment, nextProps);
}

export const jsxs = jsx;

export function jsxDEV(
  type: Parameters<typeof h>[0],
  props: Record<string, unknown> | null | undefined,
  key?: Key,
) {
  return jsx(type, props, key);
}

type ElementProps<E extends Element> = ChildrenProp & {
  readonly key?: Key;
  readonly id?: string;
  readonly class?: string;
  readonly className?: string;
  readonly style?: string | CSSProperties;
  readonly ref?: Ref<E>;
  readonly title?: string;
  readonly role?: string;
  readonly hidden?: boolean;
  readonly inert?: boolean;
  readonly tabIndex?: number;
  readonly popover?: string;
  readonly popoverTarget?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly value?: string | number;
  readonly defaultValue?: string | number;
  readonly open?: boolean;
  readonly onClick?: (event: DOMEvent<globalThis.MouseEvent, E>) => void;
  readonly onClickCapture?: (event: DOMEvent<globalThis.MouseEvent, E>) => void;
  readonly onChange?: (event: DOMEvent<Event, E>) => void;
  readonly onInput?: (event: DOMEvent<Event, E>) => void;
  readonly onKeyDown?: (event: DOMEvent<globalThis.KeyboardEvent, E>) => void;
  readonly onKeyUp?: (event: DOMEvent<globalThis.KeyboardEvent, E>) => void;
  readonly onFocus?: (event: DOMEvent<globalThis.FocusEvent, E>) => void;
  readonly onBlur?: (event: DOMEvent<globalThis.FocusEvent, E>) => void;
  readonly onToggle?: (event: DOMEvent<Event, E>) => void;
  readonly onClose?: (event: DOMEvent<Event, E>) => void;
  readonly onCancel?: (event: DOMEvent<Event, E>) => void;
  readonly onSubmit?: (event: DOMEvent<Event, E>) => void;
  readonly onPointerDown?: (event: DOMEvent<PointerEvent, E>) => void;
  readonly [attr: string]: unknown;
};

export declare namespace JSX {
  type Element = Child;
  type IntrinsicAttributes = { readonly key?: Key };
  type ElementChildrenAttribute = ChildrenProp;
  type IntrinsicElements = {
    readonly [K in keyof HTMLElementTagNameMap]: ElementProps<HTMLElementTagNameMap[K]>;
  } & {
    readonly [K in Exclude<keyof SVGElementTagNameMap, keyof HTMLElementTagNameMap>]: ElementProps<
      SVGElementTagNameMap[K]
    >;
  };
}
