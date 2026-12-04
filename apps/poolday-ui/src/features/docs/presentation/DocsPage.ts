import type { Child, Scope } from '@reploid/poolday-dom';
import {
  Badge,
  bindScrollSpy,
  Button,
  Card,
  CodeBlock,
  createNavigator,
  createPooldayRoot,
  createSingleChoice,
  DataTable,
  Facts,
  List,
  ListItem,
  Notice,
  Row,
  Section,
  SidebarLayout,
  Stack,
  Text,
  Wordmark,
  type NavigatorItem,
  type Theme,
} from '@reploid/poolday-ui';
import {
  DOC_PAGE_COPY,
  DOC_REFERENCES,
  DOC_SECTIONS,
  type DocSectionContent,
} from '../domain/docsContent';

export type DocsPageProps = {
  readonly theme: Theme;
  readonly onTheme: (theme: Theme) => void;
};

function renderDocSection(section: DocSectionContent): HTMLElement {
  const bodyNodes: Child[] = [
    Row({ gap: 'sm', children: Badge({ children: section.badge }) }),
    Text({ variant: 'body', children: section.summary }),
    ...section.paragraphs.map((paragraph) => Text({ variant: 'small', muted: true, children: paragraph })),
  ];

  if (section.facts?.length) {
    bodyNodes.push(Facts({ items: section.facts }));
  }
  if (section.table) {
    bodyNodes.push(
      DataTable({
        label: section.table.label,
        columns: section.table.columns,
        rows: section.table.rows,
        rowHeaders: true,
      }),
    );
  }
  if (section.codeSamples?.length) {
    for (const sample of section.codeSamples) {
      bodyNodes.push(
        Stack({
          gap: 'xs',
          children: [
            Text({ variant: 'label', muted: true, children: sample.label }),
            CodeBlock({ label: sample.label, children: sample.code }),
          ],
        }),
      );
    }
  }
  if (section.callout) {
    bodyNodes.push(Notice({ tone: section.callout.tone, children: section.callout.text }));
  }

  return Stack({
    gap: 'md',
    data: { 'data-doc-section': section.id },
    children: [
      Text({ variant: 'title', as: 'h2', id: section.id, children: section.label }),
      Card({ children: bodyNodes }),
    ],
  });
}

function buildReferencesSection(): HTMLElement {
  return Stack({
    gap: 'md',
    data: { 'data-doc-section': 'references' },
    children: [
      Text({ variant: 'title', as: 'h2', id: 'references', children: DOC_PAGE_COPY.referencesTitle }),
      Section({
        title: DOC_PAGE_COPY.referencesTitle,
        children: List({
          children: DOC_REFERENCES.map((doc) =>
            ListItem({
              icon: 'docs',
              title: doc.title,
              status: doc.status,
              href: doc.href,
            }),
          ),
        }),
      }),
    ],
  });
}

const THEME_OPTIONS = [
  { value: 'dark' as const, title: DOC_PAGE_COPY.dark },
  { value: 'light' as const, title: DOC_PAGE_COPY.light },
];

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
          Button({ variant: 'primary', label: DOC_PAGE_COPY.openApp, href: '/', data: { 'data-docs-open-app': true } }),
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
 * The developer documentation guide (/docs): architecture, APIs, privacy scopes, and local workflows,
 * built strictly from @reploid/poolday-ui primitives with live scrollspy navigation.
 */
export function createDocsPage(
  scope: Scope,
  initialProps: DocsPageProps,
): { readonly element: HTMLElement; update(next: DocsPageProps): void } {
  let current = initialProps;
  const navItems: NavigatorItem[] = [
    ...DOC_SECTIONS.map((section) => ({ id: section.id, label: section.label })),
    { id: 'references', label: DOC_PAGE_COPY.referencesTitle },
  ];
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
    children: [masthead.element, ...DOC_SECTIONS.map(renderDocSection), buildReferencesSection()],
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
