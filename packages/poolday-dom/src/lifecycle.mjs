/**
 * Deterministic lifecycle scopes, minimal reactive signals with cycle-guarded drain, and root mounting.
 * Cleanup is explicit and hierarchical: disposing a parent scope disposes every child scope,
 * store subscription, timer, animation frame, abort signal, and DOM listener owned inside it, while
 * disposing a child detaches it from its parent immediately so dynamic UI never leaks dead closures.
 */

/** Anything with a current value and change notifications: a `Signal`, or an app's own store. */

/** True when two arrays, or two plain objects, hold the same entries (`Object.is` per entry). */
export function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!Object.is((a)[key], (b)[key])) {
      return false;
    }
  }
  return true;
}

/** Creates a standalone cleanup scope. */
export function createScope() {
  let isDisposed = false;
  let abortController                         = null;
  const cleanups = new Set          ();

  const scope        = {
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
      target,
      type,
      listener,
      options,
    ) {
      if (isDisposed) return () => {};
      const wrapped = listener;
      target.addEventListener(type, wrapped, options);
      const off = () => {
        cleanups.delete(off);
        target.removeEventListener(type, wrapped, options);
      };
      cleanups.add(off);
      return off;
    },
    subscribe                     (
      register,
      listener,
    ) {
      if (isDisposed) return () => {};
      let active = true;
      const unsub = register((...args) => {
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
    bind      (
      source,
      select,
      apply,
      equals                          = Object.is,
    ) {
      if (isDisposed) return () => {};
      let current = select(source.get());
      if (isDisposed) return () => {};
      let applied = false;
      const off = scope.subscribe(
        (listener) => source.subscribe(listener),
        () => {
          const next = select(source.get());
          if (isDisposed) return;
          if (equals(current, next)) return;
          const previous = current;
          current = next;
          // A source may notify while it is being subscribed to (for example to start loading).
          // The first apply below then already sees the newest value.
          if (applied) apply(next, previous);
        },
      );
      if (isDisposed) return off;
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
        if (useRaf) cancelAnimationFrame(handle);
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
      let firstError          = undefined;
      for (let i = snapshot.length - 1; i >= 0; i -= 1) {
        try {
          snapshot[i] ();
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
const pendingFlushers = new Set            ();

function drainFlushers() {
  if (isDraining) return;
  isDraining = true;
  let waves = 0;
  let firstError          = undefined;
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
export function batch(fn) {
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

/** Minimal observable value cell. Notifies subscribers on `Object.is` change via guarded drain. */
export function createSignal   (initial) {
  let value = initial;
  const listeners = new Set                ();
  const flushSignal = () => {
    const current = value;
    let firstError          = undefined;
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
      const resolved = typeof next === 'function' ? (next)(value) : next;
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

/**
 * Typed event channel for changes that are not a single value: "row 7 changed", "message ended".
 * Every listener registered when `emit` starts is called, even if an earlier one throws; the first
 * error is rethrown afterwards.
 */
export function createEmitter          () {
  const listeners = new Set                    ();
  return {
    emit(event) {
      let firstError          = undefined;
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

const activeMounts = new WeakMap();

/**
 * Mounts an imperative view into `container`. Remounting onto the same container disposes any
 * prior mount first, and disposing the returned handle clears `container` even if a disposer throws.
 */
export function mount(container, build) {
  const previous = activeMounts.get(container);
  if (previous) previous.unmount();

  const scope = createScope();
  try {
    const rootNode = build(scope);
    if (scope.disposed) {
      container.replaceChildren();
      return { unmount() {} };
    }
    if (rootNode === null || rootNode === undefined) {
      container.replaceChildren();
    } else {
      container.replaceChildren(rootNode);
    }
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

  let unmounted = false;
  const handle = {
    unmount() {
      if (unmounted) return;
      unmounted = true;
      const ownsContainer = activeMounts.get(container) === handle;
      if (ownsContainer) activeMounts.delete(container);
      try {
        scope.dispose();
      } finally {
        if (ownsContainer) container.replaceChildren();
      }
    },
  };
  activeMounts.set(container, handle);
  return handle;
}
