/**
 * Deterministic lifecycle scopes, minimal reactive signals with cycle-guarded drain, and root mounting.
 * Cleanup is explicit and hierarchical: disposing a parent scope disposes every child scope,
 * store subscription, timer, animation frame, abort signal, and DOM listener owned inside it, while
 * disposing a child detaches it from its parent immediately so dynamic UI never leaks dead closures.
 */

export type Disposer = () => void;

export type Scope = {
  readonly disposed: boolean;
  /** Lazily created AbortSignal aborted immediately when this scope begins disposing. */
  readonly signal: AbortSignal;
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
  /** Schedules a one-shot timeout cancelled on dispose and detached once it fires. */
  timeout(fn: () => void, ms: number): Disposer;
  /** Schedules a repeating interval cancelled automatically on dispose. */
  interval(fn: () => void, ms: number): Disposer;
  /** Schedules a one-shot animation frame cancelled on dispose and detached once it fires. */
  raf(fn: (timestamp: number) => void): Disposer;
  /** Creates a nested child scope that disposes on parent disposal and detaches on its own disposal. */
  child(): Scope;
  /** Disposes this scope and all its children. Safe to call more than once. */
  dispose(): void;
};

/** Creates a standalone cleanup scope. */
export function createScope(): Scope {
  let isDisposed = false;
  let abortController: AbortController | null = null;
  const cleanups = new Set<Disposer>();

  const scope: Scope = {
    get disposed() {
      return isDisposed;
    },
    get signal() {
      if (!abortController) {
        abortController = new AbortController();
        if (isDisposed) abortController.abort();
      }
      return abortController.signal;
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
      let active = true;
      const unsub = register(() => {
        if (!isDisposed && active) listener();
      });
      if (isDisposed) {
        active = false;
        unsub();
        return () => {};
      }
      const off = () => {
        if (!active) return;
        active = false;
        cleanups.delete(off);
        unsub();
      };
      cleanups.add(off);
      return off;
    },
    timeout(fn, ms) {
      if (isDisposed) return () => {};
      let active = true;
      const id = setTimeout(() => {
        if (!active || isDisposed) return;
        active = false;
        cleanups.delete(off);
        fn();
      }, ms);
      const off = () => {
        if (!active) return;
        active = false;
        cleanups.delete(off);
        clearTimeout(id);
      };
      cleanups.add(off);
      return off;
    },
    interval(fn, ms) {
      if (isDisposed) return () => {};
      let active = true;
      const id = setInterval(() => {
        if (active && !isDisposed) fn();
      }, ms);
      const off = () => {
        if (!active) return;
        active = false;
        cleanups.delete(off);
        clearInterval(id);
      };
      cleanups.add(off);
      return off;
    },
    raf(fn) {
      if (isDisposed) return () => {};
      let active = true;
      const useRaf = typeof requestAnimationFrame === 'function';
      const handle = useRaf
        ? requestAnimationFrame((ts) => {
            if (!active || isDisposed) return;
            active = false;
            cleanups.delete(off);
            fn(ts);
          })
        : setTimeout(() => {
            if (!active || isDisposed) return;
            active = false;
            cleanups.delete(off);
            fn(Date.now());
          }, 16);
      const off = () => {
        if (!active) return;
        active = false;
        cleanups.delete(off);
        if (useRaf) cancelAnimationFrame(handle as number);
        else clearTimeout(handle);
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
      abortController?.abort();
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

const MAX_FLUSH_WAVES = 100;
let batchDepth = 0;
let isDraining = false;
const pendingFlushers = new Set<() => void>();

function drainFlushers(): void {
  if (isDraining) return;
  isDraining = true;
  let waves = 0;
  let firstError: unknown = undefined;
  try {
    while (pendingFlushers.size > 0) {
      if (waves >= MAX_FLUSH_WAVES) {
        throw new Error('Reactive signal cycle detected');
      }
      waves += 1;
      const wave = [...pendingFlushers];
      pendingFlushers.clear();
      for (const flush of wave) {
        try {
          flush();
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
    }
    if (firstError !== undefined) throw firstError;
  } finally {
    pendingFlushers.clear();
    isDraining = false;
  }
}

/** Coalesces signal notifications inside `fn` so subscribers run once per signal at the outermost exit. */
export function batch(fn: () => void): void {
  batchDepth += 1;
  let bodyFailed = false;
  try {
    fn();
  } catch (error) {
    bodyFailed = true;
    throw error;
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0 && !isDraining) {
      try {
        drainFlushers();
      } catch (drainError) {
        if (!bodyFailed) throw drainError;
      }
    }
  }
}

export type Signal<T> = {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(listener: (value: T) => void): Disposer;
};

/** Minimal observable value cell. Notifies subscribers on `Object.is` change via guarded drain. */
export function createSignal<T>(initial: T): Signal<T> {
  let value = initial;
  const listeners = new Set<(v: T) => void>();
  const flushSignal = () => {
    const current = value;
    let firstError: unknown = undefined;
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch (error) {
        if (firstError === undefined) firstError = error;
      }
    }
    if (firstError !== undefined) throw firstError;
  };
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      pendingFlushers.add(flushSignal);
      if (batchDepth === 0 && !isDraining) drainFlushers();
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
 * scope (and all nested scopes, listeners, and subscriptions) and clears `container` even if a disposer throws.
 */
export function mount(container: Element, build: (scope: Scope) => Node): MountHandle {
  const scope = createScope();
  try {
    const rootNode = build(scope);
    container.replaceChildren(rootNode);
  } catch (error) {
    try {
      scope.dispose();
    } catch {
      // Preserve the build failure after best-effort scope teardown and DOM clearing.
    } finally {
      container.replaceChildren();
    }
    throw error;
  }
  return {
    unmount() {
      try {
        scope.dispose();
      } finally {
        container.replaceChildren();
      }
    },
  };
}
