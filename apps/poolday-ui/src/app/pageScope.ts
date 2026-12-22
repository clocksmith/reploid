import type { Scope } from '@reploid/poolday-dom';

export type PageScope = {
  readonly scope: Scope;
  /** While paused, each subscription keeps only its latest notification. Resuming delivers those once. */
  readonly setPaused: (paused: boolean) => void;
};

/**
 * A scope for a page that stays mounted while another page shows. Everything its screens subscribe to through this
 * scope, or a child of it, waits while the page is hidden, so an answer streaming into Chat costs nothing on Mesh.
 */
export function createPageScope(parent: Scope): PageScope {
  let paused = false;
  const held = new Map<symbol, () => void>();

  const gate = (inner: Scope): Scope => {
    const subscribe: Scope['subscribe'] = (register, listener) => {
      const id = Symbol('subscription');
      const off = inner.subscribe(register, (...args) => {
        if (paused) held.set(id, () => { if (!inner.disposed) listener(...args); });
        else listener(...args);
      });
      return () => {
        held.delete(id);
        off();
      };
    };
    return {
      get disposed() { return inner.disposed; },
      get signal() { return inner.signal; },
      onCleanup: inner.onCleanup,
      listen: inner.listen,
      subscribe,
      bind(source, select, apply, equals = Object.is) {
        let current = select(source.get());
        const off = subscribe<[]>((listener) => source.subscribe(listener), () => {
          const next = select(source.get());
          if (equals(current, next)) return;
          const previous = current;
          current = next;
          apply(next, previous);
        });
        apply(current, undefined);
        return off;
      },
      timeout: inner.timeout,
      interval: inner.interval,
      raf: inner.raf,
      child: () => gate(inner.child()),
      dispose: inner.dispose,
    };
  };

  return {
    scope: gate(parent.child()),
    setPaused(next) {
      paused = next;
      if (paused) return;
      const due = [...held.values()];
      held.clear();
      for (const deliver of due) deliver();
    },
  };
}
