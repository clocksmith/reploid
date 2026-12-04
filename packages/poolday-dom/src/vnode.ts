export type Key = string | number;

export type StyleProp = Readonly<Record<string, string | number | null | undefined>>;

export type DOMEvent<E extends Event = Event, T extends EventTarget = Element> = E & {
  readonly currentTarget: T;
  readonly nativeEvent: E;
};
export type SyntheticEvent<T extends EventTarget = Element> = DOMEvent<Event, T>;
export type KeyboardEvent<T extends EventTarget = Element> = DOMEvent<globalThis.KeyboardEvent, T>;
export type MouseEvent<T extends EventTarget = Element> = DOMEvent<globalThis.MouseEvent, T>;
export type ChangeEvent<T extends EventTarget = HTMLInputElement> = DOMEvent<Event, T>;
export type FormEvent<T extends EventTarget = Element> = DOMEvent<Event, T>;
export type FocusEvent<T extends EventTarget = Element> = DOMEvent<globalThis.FocusEvent, T>;

export type EventHandler<E extends Event = Event> = (event: E) => void;
export type RefCallback<T extends Element = Element> = (el: T | null) => void;
export type RefObject<T> = { current: T };
export type Ref<T extends Element = Element> =
  RefCallback<T> | RefObject<T | null> | null | undefined;
export type CSSProperties = StyleProp;

export type Props = Readonly<Record<string, unknown>> & {
  readonly key?: Key;
  readonly ref?: Ref;
  readonly class?: string;
  readonly className?: string;
  readonly style?: string | StyleProp;
  readonly children?: Child;
};

export type TextVNode = {
  readonly kind: 'text';
  readonly key: Key | null;
  readonly text: string;
};

export type EmptyVNode = {
  readonly kind: 'empty';
  readonly key: null;
};

export type ElementVNode = {
  readonly kind: 'element';
  readonly key: Key | null;
  readonly tag: string;
  readonly props: Props;
  readonly children: readonly VNode[];
};

export type FragmentVNode = {
  readonly kind: 'fragment';
  readonly key: Key | null;
  readonly children: readonly VNode[];
};

export type ComponentContext = {
  readonly onCleanup: (fn: () => void) => void;
  readonly subscribe: (sub: (listener: () => void) => () => void) => void;
  readonly invalidate: () => void;
  readonly id: () => string;
  readonly afterRender: (fn: () => void | (() => void)) => void;
  readonly provide: <T>(context: Context<T>, value: T) => (nextValue: T) => void;
  readonly inject: <T>(context: Context<T>) => T;
};

export type ComponentRender<P extends Record<string, unknown>> = (
  props: P,
  children: readonly VNode[],
) => Child;

export type ComponentSetup<P extends Record<string, unknown>> = (
  ctx: ComponentContext,
) => ComponentRender<P>;

export type InternalComponentSetup = (
  ctx: ComponentContext,
) => (props: never, children: readonly VNode[]) => Child;

export type RenderFn = {
  (props: never, children?: readonly VNode[]): Child;
  readonly __setup?: InternalComponentSetup;
  readonly __memo?: (prev: Record<string, unknown>, next: Record<string, unknown>) => boolean;
  readonly __contextId?: symbol;
  readonly __wrapped?: RenderFn;
};

export type ComponentVNode = {
  readonly kind: 'component';
  readonly key: Key | null;
  readonly type: RenderFn;
  readonly props: Record<string, unknown>;
  readonly children: readonly VNode[];
};

export type ComponentType<P extends Record<string, unknown> = Record<string, unknown>> = {
  (props: P & { readonly key?: Key; readonly children?: Child }): ComponentVNode | Child;
  readonly __setup?: ComponentSetup<P>;
  readonly __memo?: (prev: P, next: P) => boolean;
  readonly __contextId?: symbol;
};

export type VNode = EmptyVNode | TextVNode | ElementVNode | FragmentVNode | ComponentVNode;
export type Child = VNode | string | number | boolean | null | undefined | readonly Child[];
export type ReactNode = Child;

export type Context<T> = ComponentType<{ readonly value: T; readonly children?: Child }> & {
  readonly Provider: ComponentType<{ readonly value: T; readonly children?: Child }>;
  readonly _id: symbol;
  readonly _defaultValue: T;
};

/** Built-in fragment primitive for grouping children (and optional keyed subtrees). */
export function Fragment({ children }: { readonly children?: Child }): Child {
  return children ?? null;
}

const EMPTY_VNODE: EmptyVNode = { kind: 'empty', key: null };

function normalizeSlot(item: Child): VNode {
  if (item === null || item === undefined || typeof item === 'boolean') return EMPTY_VNODE;
  if (typeof item === 'string' || typeof item === 'number')
    return { kind: 'text', key: null, text: String(item) };
  if (Array.isArray(item))
    return { kind: 'fragment', key: null, children: normalizeChildren(item) };
  return item as VNode;
}

/** Normalizes any child tree into position-preserving VNodes so conditional slots never shift siblings. */
export function normalizeChildren(children: Child): readonly VNode[] {
  if (children === undefined) return [];
  if (children === null || typeof children === 'boolean') return [EMPTY_VNODE];
  if (Array.isArray(children)) return children.map(normalizeSlot);
  if (typeof children === 'string' || typeof children === 'number') {
    return [{ kind: 'text', key: null, text: String(children) }];
  }
  return [children as VNode];
}

/** Shallow prop equality check for `memo()` skipping unchanged subtrees (e.g. transcript rows). */
export function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (Object.is(a, b)) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

/** Creates a virtual node from a tag, Fragment, or component function. */
export function h(
  type: string | typeof Fragment,
  props?: Props | null,
  ...children: Child[]
): ElementVNode | FragmentVNode;
export function h<P extends Record<string, unknown>>(
  type: ComponentType<P>,
  props?: (P & { readonly key?: Key }) | null,
  ...children: Child[]
): ComponentVNode;
export function h(
  type: string | typeof Fragment | ComponentType<never>,
  props?: Props | null,
  ...children: Child[]
): VNode {
  const baseProps = (props ?? {}) as Props;
  const key = baseProps.key ?? null;
  const hasRest = children.length > 0;
  const childProp = hasRest ? (children.length === 1 ? children[0] : children) : baseProps.children;
  const normalized = normalizeChildren(childProp);
  if (type === Fragment) {
    return { kind: 'fragment', key, children: normalized };
  }
  if (typeof type === 'function') {
    const nextProps = hasRest ? { ...baseProps, children: childProp } : baseProps;
    return {
      kind: 'component',
      key,
      type: type as unknown as RenderFn,
      props: nextProps,
      children: normalized,
    };
  }
  return { kind: 'element', key, tag: type, props: baseProps, children: normalized };
}

export const createElement = h;

/** Defines a component whose `setup(ctx)` runs once per keyed mount. */
export function component<P extends Record<string, unknown> = Record<string, unknown>>(
  setup: ComponentSetup<P>,
): ComponentType<P> {
  const factory = ((
    props: P & { readonly key?: Key; readonly children?: Child },
  ): ComponentVNode => {
    const safeProps = (props ?? {}) as P & { readonly key?: Key; readonly children?: Child };
    const key = safeProps.key ?? null;
    const normalized = normalizeChildren(safeProps.children);
    return {
      kind: 'component',
      key,
      type: factory as unknown as RenderFn,
      props: safeProps,
      children: normalized,
    };
  }) as {
    (props: P & { readonly key?: Key; readonly children?: Child }): ComponentVNode;
    __setup: ComponentSetup<P>;
  };
  factory.__setup = setup;
  return factory;
}

/** Memoizes a function component using shallow prop equality (or a custom comparator). */
export function memo<P extends Record<string, unknown>>(
  renderFn: (props: P) => Child,
  areEqual: (prev: P, next: P) => boolean = shallowEqual as (prev: P, next: P) => boolean,
): ComponentType<P> {
  const wrapped = ((props: P) => renderFn(props)) as {
    (props: P): Child;
    __memo: (prev: P, next: P) => boolean;
    __wrapped: (props: P) => Child;
  };
  wrapped.__memo = areEqual;
  wrapped.__wrapped = renderFn;
  return wrapped as ComponentType<P>;
}

/** Creates a scoped Context object usable as `<Ctx.Provider value={v}>` or `<Ctx value={v}>`. */
export function createContext<T>(defaultValue: T): Context<T> {
  const contextId = Symbol('Context');
  const Provider = (({ children }: { readonly value: T; readonly children?: Child }) =>
    children ?? null) as {
    (props: { readonly value: T; readonly children?: Child }): Child;
    __contextId: symbol;
  };
  Provider.__contextId = contextId;
  const ctx = Provider as unknown as Context<T>;
  (ctx as { Provider: unknown }).Provider = Provider;
  (ctx as { _id: symbol })._id = contextId;
  (ctx as { _defaultValue: T })._defaultValue = defaultValue;
  return ctx;
}

/** Pass-through boundary (setup runs once without double-mounting). */
export function StrictMode({ children }: { readonly children?: Child }): Child {
  return children ?? null;
}
