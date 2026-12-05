import { createSignal, createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Badge,
  createNavigator,
  createNotice,
  createPooldayRoot,
  createSingleChoice,
  createText,
  Disclosure,
  Frame,
  List,
  PooldayRoot,
  Row,
  Section,
  SidebarLayout,
  Spinner,
  Stack,
  Surface,
  Text,
  TokenSwatch,
  bindScrollSpy,
  Wordmark,
  type NavigatorItem,
  type Theme,
} from '@reploid/poolday-ui';
import { TOKEN_GROUP_ORDER, type DesignIndex, type DesignToken, type TokenValues } from '../domain/designIndex';
import { strings } from '../../../l10n/strings';
import { PrimitiveSpecimen } from './primitiveSpecimens';

const t = strings.design;

/** One composition as the page shows it: named states, each rendered by the composition layer. */
export type CompositionSpecimen = {
  readonly name: string;
  readonly states: ReadonlyArray<{ readonly id: string; readonly label: string; readonly render: (scope: Scope) => DomChild }>;
};

export type TokenValueState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly values: TokenValues };

export type DesignPageProps = {
  readonly index: DesignIndex;
  readonly tokenValues: TokenValueState;
  readonly compositions: ReadonlyArray<CompositionSpecimen>;
  readonly theme: Theme;
  readonly onTheme: (theme: Theme) => void;
};

const groupRank = (group: string) => {
  const index = TOKEN_GROUP_ORDER.indexOf(group);
  return index < 0 ? TOKEN_GROUP_ORDER.length : index;
};

function groupTokens(tokens: ReadonlyArray<DesignToken>) {
  const groups = new Map<string, DesignToken[]>();
  for (const token of tokens) groups.set(token.group, [...(groups.get(token.group) ?? []), token]);
  return [...groups.entries()].sort(([a], [b]) => groupRank(a) - groupRank(b));
}

function formatTokenValue(token: DesignToken, values: TokenValueState): string {
  const value = values.status === 'ready' ? values.values.get(token.name) : undefined;
  if (value === undefined) return '';
  return value.light === null ? value.dark : `${t.darkValue}: ${value.dark} · ${t.lightValue}: ${value.light}`;
}

function createTokenRow(token: DesignToken, initialValues: TokenValueState) {
  const valueText = createText(undefined, { variant: 'caption', muted: true, mono: true, children: formatTokenValue(token, initialValues) });
  const swatches =
    token.layer === 'semantic'
      ? [
          PooldayRoot({ theme: 'dark', inline: true, children: TokenSwatch({ name: token.name, kind: token.kind }) }),
          PooldayRoot({ theme: 'light', inline: true, children: TokenSwatch({ name: token.name, kind: token.kind }) }),
        ]
      : [TokenSwatch({ name: token.name, kind: token.kind })];

  const element = Stack({
    gap: 'xs',
    data: { 'data-token': token.name },
    children: [
      Row({
        gap: 'md',
        children: [...swatches, Stack({ gap: 'xs', children: [Text({ variant: 'small', mono: true, as: 'code', children: token.name }), valueText.element] })],
      }),
      Row({
        gap: 'sm',
        children: [
          token.uses === 0 ? Badge({ tone: 'pending', children: t.unused }) : Badge({ children: t.uses(token.uses) }),
          token.themed ? Badge({ children: t.themed }) : null,
          Text({ variant: 'caption', muted: true, children: `${t.usedBy}: ${token.primitives.length ? token.primitives.join(', ') : t.none}` }),
        ],
      }),
    ],
  });

  return {
    element,
    update(values: TokenValueState) {
      valueText.update({ variant: 'caption', muted: true, mono: true, children: formatTokenValue(token, values) });
    },
  };
}

function createTokenLayer(id: string, title: string, tokens: ReadonlyArray<DesignToken>, initialValues: TokenValueState) {
  const rows: Array<ReturnType<typeof createTokenRow>> = [];
  const sections = groupTokens(tokens).map(([group, members]) => {
    const memberRows = members.map((token) => {
      const row = createTokenRow(token, initialValues);
      rows.push(row);
      return row.element;
    });
    return Section({ title: `${group} (${members.length})`, children: List({ children: memberRows }) });
  });
  const element = Stack({
    gap: 'md',
    data: { 'data-design-anchor': id },
    children: [Text({ variant: 'subheading', as: 'h3', id, children: title }), ...sections],
  });
  return {
    element,
    update(values: TokenValueState) {
      for (const row of rows) row.update(values);
    },
  };
}

function createCompositionBlock(
  scope: Scope,
  specimen: CompositionSpecimen,
  initialWidth: 'wide' | 'narrow',
  primitives: ReadonlyArray<string>,
) {
  const state = createSignal(specimen.states[0]?.id ?? '');
  let currentWidth = initialWidth;
  const frameSlot = createSlot();
  let frameScope: Scope | null = null;
  const options = specimen.states.map((entry) => ({ value: entry.id, title: entry.label }));
  const choice =
    specimen.states.length > 1
      ? createSingleChoice({ label: `${specimen.name} ${t.state}`, value: state.get(), onChange: (next) => state.set(next), options })
      : null;

  const renderFrame = (): void => {
    frameScope?.dispose();
    frameScope = scope.child();
    const shown = specimen.states.find((entry) => entry.id === state.get()) ?? specimen.states[0];
    setChildren(frameSlot, Frame({ width: currentWidth, label: `${specimen.name}: ${shown?.label ?? ''}`, children: shown?.render(frameScope) ?? null }));
  };

  scope.onCleanup(
    state.subscribe((next) => {
      choice?.update({ label: `${specimen.name} ${t.state}`, value: next, onChange: (val) => state.set(val), options });
      renderFrame();
    }),
  );
  renderFrame();

  const element = Surface({
    variant: 'card',
    as: 'article',
    data: { 'data-composition': specimen.name },
    children: Stack({
      gap: 'md',
      children: [
        Text({ variant: 'heading', as: 'h3', id: `composition-${specimen.name}`, children: specimen.name }),
        Text({ variant: 'caption', muted: true, children: `${t.composedOf}: ${primitives.length ? primitives.join(', ') : t.none}` }),
        choice ? choice.element : null,
        frameSlot,
      ],
    }),
  });

  return {
    element,
    setWidth(nextWidth: 'wide' | 'narrow') {
      if (nextWidth === currentWidth) return;
      currentWidth = nextWidth;
      renderFrame();
    },
  };
}

function buildNavItems(index: DesignIndex): NavigatorItem[] {
  return [
    {
      id: 'tokens',
      label: t.tokens,
      children: [
        { id: 'tokens-raw', label: t.rawTokens },
        { id: 'tokens-semantic', label: t.semanticTokens },
      ],
    },
    { id: 'primitives', label: t.primitives, children: index.primitives.map((p) => ({ id: `primitive-${p.name}`, label: p.name })) },
    { id: 'compositions', label: t.compositions, children: index.compositions.map((c) => ({ id: `composition-${c.name}`, label: c.name })) },
  ];
}

function buildPrimitivesSection(scope: Scope, index: DesignIndex): HTMLElement {
  return Stack({
    gap: 'lg',
    children: [
      Text({ variant: 'title', as: 'h2', id: 'primitives', children: t.primitives }),
      Text({ variant: 'small', muted: true, children: t.primitivesNote }),
      ...index.primitives.map((primitive) =>
        Surface({
          variant: 'card',
          as: 'article',
          data: { 'data-primitive': primitive.name },
          children: Stack({
            gap: 'md',
            children: [
              Text({ variant: 'heading', as: 'h3', id: `primitive-${primitive.name}`, children: primitive.name }),
              Text({ variant: 'small', muted: true, children: t.purpose[primitive.name] ?? '' }),
              PrimitiveSpecimen({ name: primitive.name }, scope),
              Text({ variant: 'caption', muted: true, children: `${t.usedIn}: ${primitive.compositions.length ? primitive.compositions.join(', ') : t.none}` }),
              Disclosure({
                summary: `${t.usesTokens} (${primitive.tokens.length})`,
                children: Text({ variant: 'caption', mono: true, muted: true, children: primitive.tokens.join(' ') }),
              }),
            ],
          }),
        }),
      ),
    ],
  });
}

function createCompositionsSection(scope: Scope, index: DesignIndex, initialCompositions: ReadonlyArray<CompositionSpecimen>, width: 'wide' | 'narrow') {
  const slot = createSlot();
  let compScope: Scope | null = null;
  let blocks: Array<ReturnType<typeof createCompositionBlock>> = [];
  let currentWidth = width;

  const rebuild = (compositions: ReadonlyArray<CompositionSpecimen>): void => {
    compScope?.dispose();
    compScope = scope.child();
    const shown = index.compositions.flatMap((entry) => compositions.filter((s) => s.name === entry.name));
    blocks = shown.map((specimen) =>
      createCompositionBlock(compScope!, specimen, currentWidth, index.compositions.find((e) => e.name === specimen.name)?.primitives ?? []),
    );
    const items =
      shown.length === 0
        ? index.compositions.map((entry) =>
            Stack({
              gap: 'xs',
              children: [
                Text({ variant: 'heading', as: 'h3', id: `composition-${entry.name}`, children: entry.name }),
                Text({ variant: 'caption', muted: true, children: `${t.composedOf}: ${entry.primitives.join(', ') || t.none}` }),
              ],
            }),
          )
        : blocks.map((b) => b.element);
    setChildren(slot, items);
  };

  rebuild(initialCompositions);
  return {
    element: Stack({ gap: 'lg', children: [Text({ variant: 'title', as: 'h2', id: 'compositions', children: t.compositions }), slot] }),
    setWidth(nextWidth: 'wide' | 'narrow') {
      currentWidth = nextWidth;
      for (const b of blocks) b.setWidth(nextWidth);
    },
    rebuild,
  };
}

function createDesignControls(scope: Scope, props: DesignPageProps, getProps: () => DesignPageProps, onWidth: (w: 'wide' | 'narrow') => void) {
  const width = createSignal<'wide' | 'narrow'>('wide');
  const themeChoice = createSingleChoice<Theme>({
    layout: 'segmented',
    label: t.theme,
    value: props.theme,
    onChange: (next) => getProps().onTheme(next),
    options: [{ value: 'dark', title: t.dark }, { value: 'light', title: t.light }],
    data: { 'data-design-theme': true },
  });
  const hasCompositions = props.index.compositions.some((e) => props.compositions.some((s) => s.name === e.name));
  const widthOptions = [{ value: 'wide' as const, title: t.wide }, { value: 'narrow' as const, title: t.narrow }];
  const widthChoice = hasCompositions
    ? createSingleChoice<'wide' | 'narrow'>({ layout: 'segmented', label: t.width, value: width.get(), onChange: (n) => width.set(n), options: widthOptions, data: { 'data-design-width': true } })
    : null;
  scope.onCleanup(
    width.subscribe((next) => {
      widthChoice?.update({ layout: 'segmented', label: t.width, value: next, onChange: (w) => width.set(w), options: widthOptions, data: { 'data-design-width': true } });
      onWidth(next);
    }),
  );
  const header = Stack({
    gap: 'md',
    children: [Wordmark(), Text({ variant: 'title', as: 'h1', children: t.title }), Text({ muted: true, children: t.lede }), Row({ gap: 'md', children: [themeChoice.element, widthChoice?.element ?? null] })],
  });
  return {
    header,
    updateTheme(theme: Theme) {
      themeChoice.update({ layout: 'segmented', label: t.theme, value: theme, onChange: (v) => getProps().onTheme(v), options: [{ value: 'dark', title: t.dark }, { value: 'light', title: t.light }], data: { 'data-design-theme': true } });
    },
  };
}

/**
 * The design system page: tokens, then primitives, then compositions, each read from the
 * generated index and the live stylesheets. Built only from packages/poolday-ui.
 */
export function createDesignPage(scope: Scope, props: DesignPageProps): { readonly element: HTMLElement; update(next: DesignPageProps): void } {
  let currentProps = props;
  const navItems = buildNavItems(props.index);
  const navigator = createNavigator({ items: navItems, current: navItems[0]?.id ?? null, onSelect: () => undefined });
  const spy = bindScrollSpy(navItems, (current) => navigator.update({ items: navItems, current, onSelect: spy.select }), scope);
  navigator.update({ items: navItems, current: spy.current, onSelect: spy.select });

  const spinnerSlot = createSlot();
  const tokenNotice = createNotice({ tone: 'error', children: null });
  const rawLayer = createTokenLayer('tokens-raw', t.rawTokens, props.index.tokens.filter((tk) => tk.layer === 'raw'), props.tokenValues);
  const semanticLayer = createTokenLayer('tokens-semantic', t.semanticTokens, props.index.tokens.filter((tk) => tk.layer === 'semantic'), props.tokenValues);
  const compositionsSec = createCompositionsSection(scope, props.index, props.compositions, 'wide');
  const controls = createDesignControls(scope, props, () => currentProps, (w) => compositionsSec.setWidth(w));

  const layout = SidebarLayout({
    navLabel: t.navLabel,
    nav: navigator.element,
    children: [
      controls.header,
      Stack({ gap: 'lg', children: [Text({ variant: 'title', as: 'h2', id: 'tokens', children: t.tokens }), Text({ variant: 'small', muted: true, children: t.tokensNote }), spinnerSlot, tokenNotice.element, rawLayer.element, semanticLayer.element] }),
      buildPrimitivesSection(scope, props.index),
      compositionsSec.element,
    ],
  });

  const root = createPooldayRoot(scope, { theme: props.theme, data: { 'data-design-page': true }, children: layout });

  const apply = (next: DesignPageProps): void => {
    const prev = currentProps;
    currentProps = next;
    root.update({ theme: next.theme, data: { 'data-design-page': true }, children: layout });
    controls.updateTheme(next.theme);
    setChildren(spinnerSlot, next.tokenValues.status === 'loading' ? Spinner({ label: t.loadingTokens }) : null);
    tokenNotice.update({ tone: 'error', children: next.tokenValues.status === 'failed' ? t.tokensFailed : null });
    rawLayer.update(next.tokenValues);
    semanticLayer.update(next.tokenValues);
    if (next.compositions !== prev.compositions) compositionsSec.rebuild(next.compositions);
  };

  apply(props);
  return { element: root.element, update: apply };
}

/**
 * The design system page: tokens, then primitives, then compositions, each read from the
 * generated index and the live stylesheets. Built only from packages/poolday-ui.
 */
export function DesignPage(props: DesignPageProps, scope: Scope): HTMLElement {
  return createDesignPage(scope, props).element;
}
