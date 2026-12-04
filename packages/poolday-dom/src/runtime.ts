import type { Context, Key, Props, RenderFn, VNode } from './vnode.js';

export type EffectRecord = {
  deps: readonly unknown[] | undefined;
  readonly everyRender?: boolean;
  pending: boolean;
  create: () => void | (() => void);
  cleanup: void | (() => void);
};

export type ContextProviderCell = {
  value: unknown;
  readonly subscribers: Set<MountedComponent>;
};

export type MountedEmpty = {
  readonly kind: 'empty';
  readonly key: null;
};

export type MountedText = {
  readonly kind: 'text';
  readonly key: Key | null;
  text: string;
  readonly dom: Text;
};

export type MountedElement = {
  readonly kind: 'element';
  readonly key: Key | null;
  readonly tag: string;
  readonly isSvg: boolean;
  readonly dom: Element;
  props: Props;
  children: MountedNode[];
};

export type MountedFragment = {
  readonly kind: 'fragment';
  readonly key: Key | null;
  children: MountedNode[];
};

export type MountedComponent = {
  readonly kind: 'component';
  readonly key: Key | null;
  readonly type: RenderFn;
  readonly depth: number;
  props: Record<string, unknown>;
  childrenSpec: readonly VNode[];
  render: RenderFn | null;
  readonly hooks: unknown[];
  hookCursor: number;
  readonly layoutEffects: EffectRecord[];
  readonly passiveEffects: EffectRecord[];
  readonly cleanups: Array<() => void>;
  contexts: ReadonlyMap<symbol, ContextProviderCell>;
  providerCell: ContextProviderCell | null;
  ownProvides: Map<symbol, ContextProviderCell> | null;
  parent: Node;
  anchor: Node | null;
  isSvg: boolean;
  disposed: boolean;
  dirty: boolean;
  child: MountedNode | null;
};

export type MountedNode =
  MountedEmpty | MountedText | MountedElement | MountedFragment | MountedComponent;

let currentComponent: MountedComponent | null = null;
let scheduleFn: (instance: MountedComponent) => void = () => {
  /* Overridden by reconciler on module init. */
};
let idCounter = 0;

export function nextUniqueId(): string {
  idCounter += 1;
  return `r-${idCounter}`;
}

export function setScheduler(fn: (instance: MountedComponent) => void): void {
  scheduleFn = fn;
}

export function requestInvalidation(instance: MountedComponent): void {
  scheduleFn(instance);
}

export function getActiveComponent(): MountedComponent {
  if (!currentComponent) {
    throw new Error('Hooks may only be called while rendering a component.');
  }
  return currentComponent;
}

export function enterComponent(instance: MountedComponent | null): MountedComponent | null {
  const prev = currentComponent;
  currentComponent = instance;
  if (instance) instance.hookCursor = 0;
  return prev;
}

/** Reads a scoped context value on a component instance and subscribes that instance to updates. */
export function readContext<T>(instance: MountedComponent, context: Context<T>): T {
  const cell = instance.contexts.get(context._id);
  if (!cell) return context._defaultValue;
  if (!cell.subscribers.has(instance)) {
    cell.subscribers.add(instance);
    instance.cleanups.push(() => cell.subscribers.delete(instance));
  }
  return cell.value as T;
}
