import { mount, type MountHandle } from './reconcile.js';
import type { Child } from './vnode.js';

export type Signal<T> = {
  readonly get: () => T;
  readonly set: (next: T | ((prev: T) => T)) => void;
  readonly subscribe: (listener: () => void) => () => void;
};

/** Minimal observable value; notifies listeners only on Object.is changes. */
export function createSignal<T>(initial: T): Signal<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type LightElementHandle<P> = HTMLElement & {
  props: P | null;
};

/**
 * Registers a Light-DOM Custom Element backed by the keyed patcher, preserving full
 * document CSS layering, native forms, and cross-element ARIA relationships.
 */
export function defineLightElement<P>(
  tagName: string,
  renderRoot: (props: P) => Child,
): CustomElementConstructor {
  const existing = customElements.get(tagName);
  if (existing) return existing;

  class LightHostElement extends HTMLElement {
    #props: P | null = null;
    #mounted: MountHandle | null = null;

    get props(): P | null {
      return this.#props;
    }

    set props(next: P | null) {
      this.#props = next;
      this.#sync();
    }

    connectedCallback(): void {
      this.#sync();
    }

    disconnectedCallback(): void {
      this.#mounted?.unmount();
      this.#mounted = null;
    }

    #sync(): void {
      if (!this.isConnected || this.#props === null) return;
      const view = renderRoot(this.#props);
      if (this.#mounted) this.#mounted.update(view);
      else this.#mounted = mount(this, view);
    }
  }

  customElements.define(tagName, LightHostElement);
  return LightHostElement;
}
