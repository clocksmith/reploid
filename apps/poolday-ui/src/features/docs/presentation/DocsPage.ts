import type { Scope } from '@reploid/poolday-dom';
import {
  bindScrollSpy,
  Button,
  createNavigator,
  createPooldayRoot,
  createSingleChoice,
  Divider,
  Prose,
  Row,
  SidebarLayout,
  Stack,
  Text,
  Wordmark,
  type NavigatorItem,
  type Theme,
} from '@reploid/poolday-ui';
import { DOC_PAGE_COPY, DOC_SECTIONS, type DocSection } from '../domain/docsContent';

export type DocsPageProps = {
  readonly theme: Theme;
  readonly onTheme: (theme: Theme) => void;
};

const THEME_OPTIONS = [
  { value: 'dark' as const, title: DOC_PAGE_COPY.dark },
  { value: 'light' as const, title: DOC_PAGE_COPY.light },
];

const COPY_LABELS = {
  copy: DOC_PAGE_COPY.copy,
  copied: DOC_PAGE_COPY.copied,
};

function renderDocSection(scope: Scope, section: DocSection): HTMLElement {
  return Stack({
    gap: 'md',
    data: { 'data-doc-section': section.id },
    children: [
      Divider(),
      Text({ variant: 'title', as: 'h2', id: section.id, children: section.label }),
      Prose({ markdown: section.markdown, copyLabels: COPY_LABELS }, scope),
    ],
  });
}

function createDocsMasthead(initialTheme: Theme, onTheme: (theme: Theme) => void) {
  const themeChoice = createSingleChoice<Theme>({
    layout: 'segmented',
    label: DOC_PAGE_COPY.theme,
    value: initialTheme,
    onChange: onTheme,
    options: THEME_OPTIONS,
    data: { 'data-docs-theme': true },
  });

  const element = Stack({
    gap: 'md',
    children: [
      Wordmark(),
      Text({ variant: 'title', as: 'h1', children: DOC_PAGE_COPY.title }),
      Text({ muted: true, children: DOC_PAGE_COPY.lede }),
      Row({
        gap: 'sm',
        children: [
          Button({ variant: 'quiet', label: DOC_PAGE_COPY.openApp, href: '/', data: { 'data-docs-open-app': true } }),
          Button({
            variant: 'quiet',
            label: DOC_PAGE_COPY.openDesign,
            href: '/design',
            data: { 'data-docs-open-design': true },
          }),
          Button({
            variant: 'quiet',
            label: DOC_PAGE_COPY.openSource,
            href: 'https://github.com/clocksmith/reploid/tree/main/docs',
            external: true,
          }),
          themeChoice.element,
        ],
      }),
    ],
  });

  return {
    element,
    updateTheme(nextTheme: Theme) {
      themeChoice.update({
        layout: 'segmented',
        label: DOC_PAGE_COPY.theme,
        value: nextTheme,
        onChange: onTheme,
        options: THEME_OPTIONS,
        data: { 'data-docs-theme': true },
      });
    },
  };
}

/**
 * The developer documentation guide (/docs): traditional prose, copyable code blocks, tables, and
 * repository links with sticky scrollspy navigation.
 */
export function createDocsPage(
  scope: Scope,
  initialProps: DocsPageProps,
): { readonly element: HTMLElement; update(next: DocsPageProps): void } {
  let current = initialProps;
  const navItems: NavigatorItem[] = DOC_SECTIONS.map((section) => ({
    id: section.id,
    label: section.label,
  }));
  const navigator = createNavigator({
    items: navItems,
    current: navItems[0]?.id ?? null,
    onSelect: () => undefined,
  });
  const spy = bindScrollSpy(
    navItems,
    (active) => navigator.update({ items: navItems, current: active, onSelect: spy.select }),
    scope,
  );
  navigator.update({ items: navItems, current: spy.current, onSelect: spy.select });

  const masthead = createDocsMasthead(initialProps.theme, (next) => current.onTheme(next));
  const layout = SidebarLayout({
    navLabel: DOC_PAGE_COPY.navLabel,
    nav: navigator.element,
    children: [masthead.element, ...DOC_SECTIONS.map((section) => renderDocSection(scope, section))],
  });

  const root = createPooldayRoot(scope, {
    theme: initialProps.theme,
    data: { 'data-docs-page': true },
    children: layout,
  });

  return {
    element: root.element,
    update(next) {
      current = next;
      root.update({ theme: next.theme, data: { 'data-docs-page': true }, children: layout });
      masthead.updateTheme(next.theme);
    },
  };
}

/**
 * Renders the developer documentation guide root element for `/docs` and tests.
 */
export function DocsPage(props: DocsPageProps, scope: Scope): HTMLElement {
  return createDocsPage(scope, props).element;
}
