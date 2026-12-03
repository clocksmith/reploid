import type { ScopedReadView } from '../domain/services';

export type ScopedReadHandle<T> = {
  readonly sync: (scopeKey: string, refreshKey: string) => void;
  readonly setOpen: (open: boolean, scopeKey: string, refreshKey: string) => void;
  readonly snapshotFor: (scopeKey: string) => ScopedReadView<T>;
  readonly detach: () => void;
  readonly dispose: () => void;
};

const EMPTY: ScopedReadView<never> = Object.freeze({ data: null, error: '', loading: false });

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Scope-bound async reader for infrastructure stores: drops stale data and ignores late
 * responses whenever the owning session scope changes, closes, detaches, or is disposed.
 */
export function createScopedRead<T>({
  read,
  onChange,
  pollMs = 0,
}: {
  readonly read: () => Promise<T>;
  readonly onChange: () => void;
  readonly pollMs?: number;
}): ScopedReadHandle<T> {
  let open = false;
  let disposed = false;
  let activeScope = '';
  let lastRefreshKey = '';
  let hasLoaded = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let snapshot: ScopedReadView<T> = EMPTY;

  const clearTimer = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const resetScope = (nextScope: string) => {
    activeScope = nextScope;
    lastRefreshKey = '';
    hasLoaded = false;
    generation += 1;
    clearTimer();
    snapshot = EMPTY;
  };

  const schedulePoll = (expectedGen: number, expectedScope: string) => {
    clearTimer();
    if (!pollMs || disposed || !open || !expectedScope) return;
    if (expectedGen !== generation || expectedScope !== activeScope) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed || !open || expectedGen !== generation || expectedScope !== activeScope) return;
      startRead();
    }, pollMs);
  };

  const startRead = () => {
    if (disposed || !open || !activeScope) return;
    clearTimer();
    generation += 1;
    const gen = generation;
    const scope = activeScope;
    hasLoaded = true;
    snapshot = { data: snapshot.data, error: snapshot.error, loading: true };
    onChange();

    read().then(
      (data) => {
        if (disposed || gen !== generation || scope !== activeScope) return;
        snapshot = { data, error: '', loading: false };
        onChange();
        schedulePoll(gen, scope);
      },
      (cause: unknown) => {
        if (disposed || gen !== generation || scope !== activeScope) return;
        snapshot = { data: snapshot.data, error: messageOf(cause), loading: false };
        onChange();
        schedulePoll(gen, scope);
      },
    );
  };

  return {
    sync(scopeKey, refreshKey) {
      if (disposed) return;
      if (scopeKey !== activeScope) {
        const hadState = snapshot !== EMPTY;
        resetScope(scopeKey);
        if (open && scopeKey) {
          lastRefreshKey = refreshKey;
          startRead();
        } else if (hadState) {
          onChange();
        }
        return;
      }
      if (open && scopeKey && (!hasLoaded || refreshKey !== lastRefreshKey)) {
        lastRefreshKey = refreshKey;
        startRead();
      }
    },

    setOpen(nextOpen, scopeKey, refreshKey) {
      if (disposed) return;
      if (scopeKey !== activeScope) {
        resetScope(scopeKey);
      }
      if (nextOpen === open) {
        if (open && scopeKey && (!hasLoaded || refreshKey !== lastRefreshKey)) {
          lastRefreshKey = refreshKey;
          startRead();
        }
        return;
      }
      open = nextOpen;
      if (!open) {
        clearTimer();
        generation += 1;
        if (snapshot.loading) {
          snapshot = { data: snapshot.data, error: snapshot.error, loading: false };
          onChange();
        }
        return;
      }
      if (scopeKey) {
        lastRefreshKey = refreshKey;
        startRead();
      }
    },

    snapshotFor(scopeKey) {
      if (!scopeKey || scopeKey !== activeScope) return EMPTY;
      return snapshot;
    },

    detach() {
      clearTimer();
      generation += 1;
      hasLoaded = false;
      if (snapshot.loading) {
        snapshot = { data: snapshot.data, error: snapshot.error, loading: false };
      }
    },

    dispose() {
      disposed = true;
      open = false;
      resetScope('');
    },
  };
}
