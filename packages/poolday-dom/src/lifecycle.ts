/**
 * Deterministic lifecycle scopes, minimal reactive signals with cycle-guarded drain, and root mounting.
 * Cleanup is explicit and hierarchical: disposing a parent scope disposes every child scope,
 * store subscription, timer, animation frame, abort signal, and DOM listener owned inside it, while
 * disposing a child detaches it from its parent immediately so dynamic UI never leaks dead closures.
 */

export type Disposer = () => void;

/** Anything with a current value and change notifications: a `Signal`, or an app's own store. */
export type Readable<S> = {
  get(): S;
  subscribe(listener: () => void): Disposer;
};

/** True when two arrays, or two plain objects, hold the same entries (`Object.is` per entry). */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
      return false;
    }
  }
  return true;
}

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
  /**
   * Subscribes to an external source (`(listener) => unsubscribe`) and unsubscribes on dispose.
   * The listener receives whatever the source passes: nothing, a value, or a typed change event.
   */
  subscribe<A extends unknown[]>(
    register: (listener: (...args: A) => void) => Disposer,
    listener: (...args: A) => void,
  ): Disposer;
  /**
   * Keeps existing DOM in step with one slice of a store. Calls `apply` once now with the selected
   * value, then again only when the selection changes, and stops when the scope disposes. Several
   * views can each bind the slice they show, so no central function has to remember them all.
   * `previous` is `undefined` on the first call. Pass `shallowEqual` when `select` builds a new
   * array or object each time.
   */
  bind<S, V>(
    source: Readable<S>,
    select: (state: S) => V,
    apply: (value: V, previous: V | undefined) => void,
    equals?: (a: V, b: V) => boolean,
  ): Disposer;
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
    subscribe<A extends unknown[]>(
      register: (listener: (...args: A) => void) => Disposer,
      listener: (...args: A) => void,
    ): Disposer {
      if (isDisposed) return () => {};
      let active = true;
      const unsub = register((...args: A) => {
        if (!isDisposed && active) listener(...args);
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
    bind<S, V>(
      source: Readable<S>,
      select: (state: S) => V,
      apply: (value: V, previous: V | undefined) => void,
      equals: (a: V, b: V) => boolean = Object.is,
    ): Disposer {
      if (isDisposed) return () => {};
      let current = select(source.get());
      let applied = false;
      const off = scope.subscribe(
        (listener: () => void) => source.subscribe(listener),
        () => {
          const next = select(source.get());
          if (equals(current, next)) return;
          const previous = current;
          current = next;
          // A source may notify while it is being subscribed to (for example to start loading).
          // The first apply below then already sees the newest value.
          if (applied) apply(next, previous);
        },
      );
      applied = true;
      apply(current, undefined);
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

export type Emitter<T> = {
  emit(event: T): void;
  subscribe(listener: (event: T) => void): Disposer;
};

/**
 * Typed event channel for changes that are not a single value: "row 7 changed", "message ended".
 * Every listener registered when `emit` starts is called, even if an earlier one throws; the first
 * error is rethrown afterwards.
 */
export function createEmitter<T = void>(): Emitter<T> {
  const listeners = new Set<(event: T) => void>();
  return {
    emit(event) {
      let firstError: unknown = undefined;
      for (const listener of [...listeners]) {
        if (!listeners.has(listener)) continue;
        try {
          listener(event);
        } catch (error) {
          if (firstError === undefined) firstError = error;
        }
      }
      if (firstError !== undefined) throw firstError;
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
