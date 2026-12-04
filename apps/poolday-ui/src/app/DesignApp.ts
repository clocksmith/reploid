import type { Scope } from '@reploid/poolday-dom';
import type { Theme } from '@reploid/poolday-ui';
import { loadTokenValues } from '../features/design/infrastructure/tokenSource';
import { safeLocalStorage } from '../features/shell/infrastructure/appearance';
import { createDesignPage, type TokenValueState } from '../features/design/presentation/DesignPage';
import { designIndex } from './designIndex.generated';

const THEME_KEY = 'poolday-design:theme';

function initialTheme(): Theme {
  try {
    const stored = safeLocalStorage()?.getItem(THEME_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // Storage is optional.
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function persistTheme(theme: Theme): void {
  document.documentElement.dataset.reploidTheme = theme;
  try {
    safeLocalStorage()?.setItem(THEME_KEY, theme);
  } catch {
    // Storage is optional.
  }
}

/** Composition root of /design: theme on the page root, token values from the served stylesheet. */
export function DesignApp(scope: Scope): HTMLElement {
  let theme: Theme = initialTheme();
  let tokenValues: TokenValueState = { status: 'loading' };

  const currentProps = () => ({
    index: designIndex,
    tokenValues,
    compositions: [] as const,
    theme,
    onTheme: (next: Theme) => {
      theme = next;
      persistTheme(next);
      page.update(currentProps());
    },
  });

  persistTheme(theme);
  const page = createDesignPage(scope, currentProps());

  loadTokenValues().then(
    (values) => {
      if (scope.disposed) return;
      tokenValues = { status: 'ready', values };
      page.update(currentProps());
    },
    () => {
      if (scope.disposed) return;
      tokenValues = { status: 'failed' };
      page.update(currentProps());
    },
  );

  return page.element;
}
