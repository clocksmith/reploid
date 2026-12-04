import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import type { Theme } from '@reploid/poolday-ui';
import { loadTokenValues } from '../features/design/infrastructure/tokenSource';
import { DesignPage, type TokenValueState } from '../features/design/presentation/DesignPage';
import { designIndex } from './designIndex.generated';

const THEME_KEY = 'poolday-design:theme';

function initialTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // Storage is optional.
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function persistTheme(theme: Theme): void {
  document.documentElement.dataset.reploidTheme = theme;
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage is optional.
  }
}

/** Composition root of /design: theme on the page root, token values from the served stylesheet. */
export function DesignApp(scope: Scope): HTMLDivElement {
  let theme: Theme = initialTheme();
  let tokenValues: TokenValueState = { status: 'loading' };
  let pageScope: Scope | null = null;
  const slot = createSlot();

  const renderPage = (): void => {
    pageScope?.dispose();
    if (scope.disposed) return;
    pageScope = scope.child();
    setChildren(
      slot,
      DesignPage(
        {
          index: designIndex,
          tokenValues,
          compositions: [],
          theme,
          onTheme: (next) => {
            theme = next;
            persistTheme(next);
            renderPage();
          },
        },
        pageScope,
      ),
    );
  };

  persistTheme(theme);
  renderPage();

  let live = true;
  scope.onCleanup(() => {
    live = false;
  });
  loadTokenValues().then(
    (values) => {
      if (!live) return;
      tokenValues = { status: 'ready', values };
      renderPage();
    },
    () => {
      if (!live) return;
      tokenValues = { status: 'failed' };
      renderPage();
    },
  );

  return slot;
}
