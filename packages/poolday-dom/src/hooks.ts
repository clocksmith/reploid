import {
  getActiveComponent,
  nextUniqueId,
  readContext,
  requestInvalidation,
  type EffectRecord,
} from './runtime.js';
import type { Context, RefObject } from './vnode.js';

function depsEqual(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return false;
  }
  return true;
}

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const instance = getActiveComponent();
  const idx = instance.hookCursor;
  instance.hookCursor += 1;
  if (idx >= instance.hooks.length) {
    const start = typeof initial === 'function' ? (initial as () => T)() : initial;
    const setter = (next: T | ((prev: T) => T)) => {
      if (instance.disposed) return;
      const cell = instance.hooks[idx] as { value: T };
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(cell.value) : next;
      if (Object.is(resolved, cell.value)) return;
      cell.value = resolved;
      requestInvalidation(instance);
    };
    instance.hooks.push({ value: start, setter });
  }
  const slot = instance.hooks[idx] as { value: T; setter: (next: T | ((prev: T) => T)) => void };
  return [slot.value, slot.setter];
}

export function useReducer<S, A>(
  reducer: (state: S, action: A) => S,
  initialArg: S,
  init?: (arg: S) => S,
): [S, (action: A) => void];
export function useReducer<S, I, A>(
  reducer: (state: S, action: A) => S,
  initialArg: I,
  init: (arg: I) => S,
): [S, (action: A) => void];
export function useReducer<S, A>(
  reducer: (state: S, action: A) => S,
  initialArg: unknown,
  init?: (arg: never) => S,
): [S, (action: A) => void] {
  const [state, setState] = useState<S>(() =>
    init ? init(initialArg as never) : (initialArg as S),
  );
  const dispatch = useCallback(
    (action: A) => {
      setState((prev) => reducer(prev, action));
    },
    [reducer],
  );
  return [state, dispatch];
}

export function useRef<T>(initialValue: T): RefObject<T>;
export function useRef<T>(initialValue: T | null): RefObject<T | null>;
export function useRef<T>(initialValue: T): RefObject<T> {
  const instance = getActiveComponent();
  const idx = instance.hookCursor;
  instance.hookCursor += 1;
  if (idx >= instance.hooks.length) {
    instance.hooks.push({ current: initialValue });
  }
  return instance.hooks[idx] as RefObject<T>;
}

export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
  const instance = getActiveComponent();
  const idx = instance.hookCursor;
  instance.hookCursor += 1;
  const existing = instance.hooks[idx] as { value: T; deps: readonly unknown[] } | undefined;
  if (existing && depsEqual(existing.deps, deps)) {
    return existing.value;
  }
  const value = factory();
  instance.hooks[idx] = { value, deps };
  return value;
}

export function useCallback<T extends Function>(fn: T, deps: readonly unknown[]): T {
  return useMemo(() => fn, deps);
}

export function useId(): string {
  const instance = getActiveComponent();
  const idx = instance.hookCursor;
  instance.hookCursor += 1;
  if (idx >= instance.hooks.length) {
    instance.hooks.push(nextUniqueId());
  }
  return instance.hooks[idx] as string;
}

function registerEffect(
  bucket: 'layoutEffects' | 'passiveEffects',
  create: () => void | (() => void),
  deps?: readonly unknown[],
): void {
  const instance = getActiveComponent();
  const idx = instance.hookCursor;
  instance.hookCursor += 1;
  const existing = instance.hooks[idx] as EffectRecord | undefined;
  if (!existing) {
    const record: EffectRecord = { deps, pending: true, create, cleanup: undefined };
    instance.hooks[idx] = record;
    instance[bucket].push(record);
    return;
  }
  existing.create = create;
  if (deps === undefined || !depsEqual(existing.deps, deps)) {
    existing.deps = deps;
    existing.pending = true;
  }
}

export function useEffect(create: () => void | (() => void), deps?: readonly unknown[]): void {
  registerEffect('passiveEffects', create, deps);
}

export function useLayoutEffect(
  create: () => void | (() => void),
  deps?: readonly unknown[],
): void {
  registerEffect('layoutEffects', create, deps);
}

type StoreSlot<T> = {
  getSnapshot: () => T;
  subscribe: (listener: () => void) => () => void;
  snapshot: T;
};

function attachStoreSubscription<T>(
  instance: ReturnType<typeof getActiveComponent>,
  cell: StoreSlot<T>,
): () => void {
  const unsub = cell.subscribe(() => {
    if (instance.disposed) return;
    const next = cell.getSnapshot();
    if (!Object.is(next, cell.snapshot)) {
      cell.snapshot = next;
      requestInvalidation(instance);
    }
  });
  const latest = cell.getSnapshot();
  if (!Object.is(latest, cell.snapshot)) {
    cell.snapshot = latest;
    requestInvalidation(instance);
  }
  return unsub;
}

export function useSyncExternalStore<T>(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => T,
  _getServerSnapshot?: () => T,
): T {
  const instance = getActiveComponent();
  const idx = instance.hookCursor;
  instance.hookCursor += 1;
  let slot = instance.hooks[idx] as StoreSlot<T> | undefined;
  const snapshot = getSnapshot();
  if (!slot) {
    slot = { getSnapshot, subscribe, snapshot };
    instance.hooks.push(slot);
  } else {
    slot.getSnapshot = getSnapshot;
    slot.subscribe = subscribe;
    slot.snapshot = snapshot;
  }
  const cell = slot;
  registerEffect('layoutEffects', () => attachStoreSubscription(instance, cell), [subscribe]);
  return snapshot;
}

export function useContext<T>(context: Context<T>): T {
  return readContext(getActiveComponent(), context);
}
