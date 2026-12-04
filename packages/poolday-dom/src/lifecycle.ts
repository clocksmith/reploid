/**
 * Deterministic lifecycle scopes, minimal reactive signals with batching, and root mounting.
 * Cleanup is explicit and hierarchical: disposing a parent scope disposes every child scope,
 * store subscription, timer, and DOM listener owned inside it, while disposing a child detaches
 * it from its parent immediately so dynamic UI never leaks dead closures.
 */

export type Disposer = () => void;

export type Scope = {
  readonly disposed: boolean;
  /** Registers a cleanup callback that runs in LIFO order when the scope disposes. */
  onCleanup(fn: Disposer): Disposer;
  /** Attaches a DOM listener and removes it automatically when the scope disposes. */
  listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): Disposer;
  listen(
    target: EventTarget,
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): Disposer;
  /** Subscribes to an external store (`(listener) => unsubscribe`) and unsubscribes on dispose. */
  subscribe(register: (listener: () => void) => Disposer, listener: () => void): Disposer;
  /** Creates a nested child scope that disposes on parent disposal and detaches on its own disposal. */
  child(): Scope;
  /** Disposes this scope and all its children. Safe to call more than once. */
  dispose(): void;
};

/** Creates a standalone cleanup scope. */
export function createScope(): Scope {
  let isDisposed = false;
  const cleanups = new Set<Disposer>();

  const scope: Scope = {
    get disposed() {
      return isDisposed;
    },
    onCleanup(fn) {
      if (isDisposed) {
        fn();
        return () => {};
      }
      cleanups.add(fn);
      return () => {
        cleanups.delete(fn);
      };
    },
    listen(
      target: EventTarget,
      type: string,
      listener: ((event: never) => void) | EventListener,
      options?: boolean | AddEventListenerOptions,
    ): Disposer {
      if (isDisposed) return () => {};
      const wrapped = listener as EventListener;
      target.addEventListener(type, wrapped, options);
      const off = () => {
        cleanups.delete(off);
        target.removeEventListener(type, wrapped, options);
      };
      cleanups.add(off);
      return off;
    },
    subscribe(register, listener) {
      if (isDisposed) return () => {};
      const unsub = register(() => {
        if (!isDisposed) listener();
      });
      const off = () => {
        cleanups.delete(off);
        unsub();
      };
      cleanups.add(off);
      return off;
    },
    child() {
      if (isDisposed) {
        const already = createScope();
        already.dispose();
        return already;
      }
      const nested = createScope();
      const detachParent = scope.onCleanup(() => nested.dispose());
      nested.onCleanup(detachParent);
      return nested;
    },
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      const snapshot = [...cleanups];
      cleanups.clear();
      let firstError: unknown = undefined;
      for (let i = snapshot.length - 1; i >= 0; i -= 1) {
        try {
          snapshot[i]!();
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      if (firstError !== undefined) throw firstError;
    },
  };

  return scope;
}

let batchDepth = 0;
const pendingFlushers = new Set<() => void>();

/** Coalesces signal notifications inside `fn` so subscribers run once per signal at the outermost exit. */
export function batch(fn: () => void): void {
  batchDepth += 1;
  try {
    fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) {
      while (pendingFlushers.size > 0) {
        const wave = [...pendingFlushers];
        pendingFlushers.clear();
        for (const flush of wave) flush();
      }
    }
  }
}

export type Signal<T> = {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(listener: (value: T) => void): Disposer;
};

/** Minimal observable value cell. Notifies subscribers on `Object.is` change (batched inside `batch()`). */
export function createSignal<T>(initial: T): Signal<T> {
  let value = initial;
  const listeners = new Set<(v: T) => void>();
  const flushSignal = () => {
    const current = value;
    for (const listener of [...listeners]) listener(current);
  };
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      if (batchDepth > 0) pendingFlushers.add(flushSignal);
      else flushSignal();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type MountHandle = {
  readonly unmount: () => void;
};

/**
 * Mounts an imperative view into `container`. Disposing the returned handle tears down the root
 * scope (and all nested scopes, listeners, and subscriptions) and clears `container`.
 */
export function mount(container: Element, build: (scope: Scope) => Node): MountHandle {
  const scope = createScope();
  try {
    const rootNode = build(scope);
    container.replaceChildren(rootNode);
  } catch (error) {
    scope.dispose();
    container.replaceChildren();
    throw error;
  }
  return {
    unmount() {
      scope.dispose();
      container.replaceChildren();
    },
  };
}
