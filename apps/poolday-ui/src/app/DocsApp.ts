import type { Scope } from '@reploid/poolday-dom';
import { createStoreBinding, type Theme } from '@reploid/poolday-ui';
import { createAppearanceStore } from '../features/shell/infrastructure/appearance';
import { createDocsPage } from '../features/docs/presentation/DocsPage';

/** Composition root of /docs: syncs theme with workspace appearance and keeps the guide alive in place. */
export function DocsApp(scope: Scope): HTMLElement {
  const appearance = createAppearanceStore();
  scope.onCleanup(() => appearance.dispose());

  const propsFor = (theme: Theme) => ({
    theme,
    onTheme: (next: Theme) => appearance.setChoice(next),
  });

  const page = createDocsPage(scope, propsFor(appearance.getTheme()));
  const bindAppearance = createStoreBinding(scope, () => {
    page.update(propsFor(appearance.getTheme()));
  });
  bindAppearance(appearance);
  return page.element;
}
