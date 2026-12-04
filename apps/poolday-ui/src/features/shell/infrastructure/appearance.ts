// Appearance: System, Light or Dark, stored for this browser as the vanilla shell stores it
// (reploid.appearance.v1). System follows the operating system and changes with it.
import { safeLocalStorage } from '../../../../../poolday/host/decisions/browser-utils.js';
import { createProjectedStore } from '../../../../../poolday/host/decisions/projected-store.js';
import type { Appearance, ResolvedTheme } from '../domain/appearance';

import { WEB_APPEARANCE } from '../../../../../poolday/host/decisions/settings.js';

export { safeLocalStorage };

const { storageKey: KEY, defaultValue, options } = WEB_APPEARANCE;
const CHOICES: ReadonlySet<string> = new Set(options);

export type AppearanceStore = {
  readonly choices: ReadonlyArray<Appearance>;
  readonly getChoice: () => Appearance;
  readonly getTheme: () => ResolvedTheme;
  readonly setChoice: (choice: Appearance) => void;
  readonly subscribe: (listener: () => void) => () => void;
  /** Stops following the system scheme. */
  readonly dispose: () => void;
};

export function createAppearanceStore(storage: Storage | null = safeLocalStorage()): AppearanceStore {
  const read = (): Appearance => {
    try {
      const value = storage?.getItem(KEY) ?? defaultValue;
      return CHOICES.has(value) ? (value as Appearance) : defaultValue;
    } catch {
      return defaultValue;
    }
  };
  let choice = read();
  const media = window.matchMedia?.('(prefers-color-scheme: light)');
  const resolve = (): ResolvedTheme => (choice !== 'system' ? choice : media && !media.matches ? 'dark' : 'light');
  let theme = resolve();
  // The system scheme is followed only while someone shows the theme; a new reader catches up on any change missed.
  const store = createProjectedStore({
    attach: () => {
      const onChange = () => {
        if (choice === 'system') publish();
      };
      media?.addEventListener?.('change', onChange);
      if (resolve() !== theme) queueMicrotask(publish);
      return () => media?.removeEventListener?.('change', onChange);
    },
    project: () => theme,
  });
  const publish = () => {
    theme = resolve();
    // The page root carries the theme too, for the page material outside the Poolday scope.
    document.documentElement.dataset.reploidTheme = theme;
    store.changed();
  };
  const onStorage = (event: StorageEvent) => {
    if ((event.storageArea && event.storageArea !== storage) || (event.key !== KEY && event.key !== null)) return;
    const next = read();
    if (next === choice) return;
    choice = next;
    publish();
  };
  if (storage) window.addEventListener('storage', onStorage);
  document.documentElement.dataset.reploidTheme = theme;
  return {
    choices: options,
    getChoice: () => choice,
    getTheme: () => theme,
    setChoice(next) {
      if (!CHOICES.has(next)) throw new Error('Unknown appearance');
      choice = next;
      try {
        storage?.setItem(KEY, next);
      } catch {
        // Appearance persistence is optional.
      }
      publish();
    },
    subscribe: store.subscribe,
    dispose() {
      if (storage) window.removeEventListener('storage', onStorage);
      store.dispose();
    },
  };
}
