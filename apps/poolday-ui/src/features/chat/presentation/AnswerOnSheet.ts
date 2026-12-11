import { createSlot, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  createButton,
  createDisclosure,
  createSheet,
  createSingleChoice,
  createText,
  List,
  ListItem,
  Section,
  SingleChoice,
  Stack,
  Text,
  type ControlHandle,
  type DialogProps,
} from '@reploid/poolday-ui';
import type {
  ComposerView,
  ComputerChoice,
  ConversationCommands,
  ModelRow,
  ModelSection,
  SheetView,
} from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { createAdapterChoices } from './AdapterChoices';
import { modelFamilyGroups } from './modelFamilyGroups';

type OpenSheet = Extract<SheetView, { readonly open: true }>;

export type AnswerOnSheetProps = {
  /** `inline` shows the sheet in the page flow, for the design page. */
  readonly presentation?: 'modal' | 'inline';
  readonly sheet: SheetView;
  readonly commands: ConversationCommands;
  /** Opens the computers serving one model (Computers, narrowed to them). */
  readonly onInspectProviders: (key: string) => void;
  readonly localDownloadLabel?: string | undefined;
  readonly routeAlternatives?: ComposerView['routeAlternatives'];
};

function answerModelGroups(
  rows: readonly ModelRow[],
  sections: readonly ModelSection[],
  selected: string | null,
  onInspectProviders: (key: string) => void,
) {
  const families = modelFamilyGroups(
    rows.map((row) => ({
      family: row.family,
      usageTier: row.usageTier,
      readyNow: row.readyNow,
      featured: row.featured,
      value: row.value,
      title: row.title,
      status: row.status,
      disabled: row.disabled,
      data: { 'data-model-choice': row.value, 'data-choice-key': row.key },
      ...(row.providers
        ? {
            action: {
              label: row.providers.label,
              icon: 'peers' as const,
              onPress: () => onInspectProviders(row.value),
              data: { 'data-inspect-model-providers': row.value },
            },
          }
        : {}),
    })),
    selected,
  );
  const emptyGroups = sections
    .filter((section) => section.empty)
    .map((section) => ({ ...section, options: [] }));
  return [...families, ...emptyGroups];
}

function isReportedCount(value: string): boolean {
  return value !== 'Not reported' && value !== '0';
}

function hasReportedTokenCounts(
  outputTokens: NonNullable<OpenSheet['computers'][number]['outputTokens']>,
): boolean {
  return isReportedCount(outputTokens.consumed) || isReportedCount(outputTokens.provided);
}

function buildComputerOptions(open: OpenSheet) {
  return open.computers.map((computer) => ({
    value: computer.choice,
    title: computer.title,
    status:
      computer.outputTokens && hasReportedTokenCounts(computer.outputTokens)
        ? [
            computer.status,
            ' · ',
            Text({
              as: 'span',
              variant: 'caption',
              data: { 'data-computer-token-counts': true },
              children: t.sheet.tokenCounts(computer.outputTokens.consumed, computer.outputTokens.provided),
            }),
          ]
        : computer.status,
    disabled: computer.disabled,
    data: { 'data-execution-choice': computer.choice },
  }));
}

function buildDetailsNodes(open: OpenSheet, getCommands: () => ConversationCommands): DomChild[] {
  const routesNode: DomChild =
    open.routes.length > 1 || (open.routes.length === 1 && open.routes[0]?.selectionId !== open.selectedKey)
      ? SingleChoice<string>({
          label: t.sheet.routes,
          value: open.selectedKey,
          onChange: (value) => getCommands().pickModel(value),
          options: open.routes.map((route) => ({
            value: route.selectionId,
            title: route.type,
            status: route.status,
            data: { 'data-model-route-choice': route.selectionId },
          })),
        })
      : open.routes.map((route) =>
          Text({
            variant: 'small',
            muted: true,
            data: { 'data-model-route': route.selectionId },
            children: `${route.type} · ${route.status}`,
          }),
        );

  return [
    open.computers.some((computer) => computer.checked && computer.choice === 'network')
      ? Text({ variant: 'small', muted: true, data: { 'data-shared-answer-time-limit': true }, children: t.sharedAnswerTimeLimit })
      : null,
    open.adapter
      ? Stack({
          gap: 'xs',
          data: { 'data-model-adapter-details': true },
          children: [
            Text({ variant: 'small', children: open.adapter.title }),
            Text({ variant: 'small', data: { 'data-adapter-purpose': true }, children: open.adapter.purpose }),
            Text({ variant: 'small', data: { 'data-adapter-evidence': true, 'data-evidence-status': open.adapter.evidenceStatus }, children: open.adapter.evidence }),
            Text({ variant: 'small', data: { 'data-adapter-availability': true }, children: open.adapter.availability }),
            Text({ variant: 'caption', muted: true, children: open.adapter.identities }),
          ],
        })
      : null,
    open.facts !== '' ? Text({ variant: 'small', muted: true, data: { 'data-model-facts': true }, children: open.facts }) : null,
    open.localFit !== '' ? Text({ variant: 'small', muted: true, data: { 'data-local-fit': true }, children: open.localFit }) : null,
    Stack({
      gap: 'xs',
      data: { 'data-model-providers': true },
      children: [
        routesNode,
        Button({ variant: 'quiet', label: t.sheet.adapterGuide, href: open.adapterGuide, external: true, data: { 'data-adapter-guide': true } }),
      ],
    }),
  ];
}

function buildRouteAlternatives(
  routeAlternatives: NonNullable<ComposerView['routeAlternatives']>,
  getCommands: () => ConversationCommands,
): DomChild {
  if (routeAlternatives.length === 0) return null;
  return Section({
    title: t.alternativesHeading,
    data: { 'data-route-alternatives': true },
    children: List({
      children: routeAlternatives.map((offer) =>
        ListItem({
          title: offer.title,
          status: offer.reads,
          onPress: () => getCommands().takeRouteAlternative(offer.key),
          data: { 'data-route-alternative': offer.key },
        }),
      ),
    }),
  });
}

function toSheetShellProps(
  props: AnswerOnSheetProps,
  open: OpenSheet | null,
  footer: DomChild,
  body: DomChild,
  getCommands: () => ConversationCommands,
): DialogProps {
  return {
    title: open?.title ?? '',
    open: Boolean(open),
    onClose: () => getCommands().closeSheet(),
    closeLabel: t.close,
    presentation: props.presentation ?? 'modal',
    tall: true,
    footerStatus: open?.outcome.issue
      ? Text({
          as: 'span',
          variant: 'small',
          muted: true,
          data: { 'data-next-model-status': true },
          children: open.outcome.issue,
        })
      : undefined,
    headingData: { 'data-picker-title': true },
    closeData: { 'data-model-picker-close': true },
    data: { 'data-model-picker': true },
    footer,
    children: body,
  };
}

type SheetState = {
  current: AnswerOnSheetProps;
  rows: readonly ModelRow[];
  selectedRow: ModelRow | undefined;
  selectedModelKey: string | null;
  adapterAdvancedOpen: boolean;
};

function createModelControls(state: SheetState) {
  const modelNoteSlot = createSlot();
  const modelChoice = createSingleChoice<string>({
    label: t.sheet.model,
    labelHidden: true,
    density: 'compact',
    value: null,
    onChange: (value, input) => {
      const row = state.rows.find((item) => item.value === value);
      state.current.commands.pickModel(value, row?.adapterOptions?.length ? { browsing: true } : input);
    },
    onCommit: (value) =>
      value === state.selectedRow?.value ? state.current.commands.commitSheet() : state.current.commands.pickModel(value),
    groups: [],
    data: { 'data-next-model': true },
  });
  const optionalDownloadSlot = createSlot();
  const adapterSlot = createSlot();
  const adapterChoices = createAdapterChoices({
    options: undefined,
    value: null,
    onChange: (value) => state.current.commands.pickModel(value, { browsing: true }),
  });
  const adapterAdvanced = createDisclosure({
    summary: t.privacy.advanced,
    quiet: true,
    open: false,
    onToggle: (isOpen) => {
      state.adapterAdvancedOpen = isOpen;
    },
    data: { 'data-adapter-advanced': true },
    children: adapterChoices.element,
  });
  return { modelNoteSlot, modelChoice, optionalDownloadSlot, adapterSlot, adapterChoices, adapterAdvanced };
}

function createSheetControls(scope: Scope | undefined, state: SheetState) {
  const footerBtn = createButton({ variant: 'primary', label: '' });
  const computerNote = createText(scope, {
    as: 'span',
    variant: 'small',
    muted: true,
    data: { 'data-sheet-disclosure': true },
    children: '',
  });
  const computerChoice = createSingleChoice<ComputerChoice>({
    label: t.sheet.computer,
    labelHidden: true,
    density: 'compact',
    value: null,
    onChange: (choice) => state.current.commands.pickComputer(choice),
    options: [],
    data: { 'data-execution-location': true },
  });
  const model = createModelControls(state);
  const routeAltSlot = createSlot();
  const detailsContent = Stack({ gap: 'sm' });
  const detailsDisclosure = createDisclosure({
    summary: t.sheet.details,
    onToggle: (isOpen) => state.current.commands.setSheetDetails(isOpen),
    data: { 'data-model-details': true },
    children: detailsContent,
  });
  const browseCatalogLink = Button({
    variant: 'quiet',
    icon: 'model',
    label: t.sheet.browseCatalog,
    href: '/models',
    data: { 'data-open-models-catalog': true },
  });
  const bodyStack = Stack({
    gap: 'md',
    children: [
      Section({ title: t.sheet.computer, note: computerNote.element, children: computerChoice.element }),
      Section({
        title: t.sheet.model,
        note: model.modelNoteSlot,
        children: [model.modelChoice.element, model.optionalDownloadSlot, browseCatalogLink],
      }),
      model.adapterSlot,
      routeAltSlot,
      detailsDisclosure.element,
    ],
  });
  return { footerBtn, computerNote, computerChoice, ...model, routeAltSlot, detailsContent, bodyStack };
}

function updateAdapterSlot(
  controls: ReturnType<typeof createSheetControls>,
  state: SheetState,
  open: OpenSheet,
): void {
  const adapterOptions = state.selectedRow?.adapterOptions;
  const modelKey = state.selectedRow?.key ?? null;
  const activeAdapter = Boolean(open.selectedKey && state.selectedRow && open.selectedKey !== state.selectedRow.value);
  if (modelKey !== state.selectedModelKey) {
    state.selectedModelKey = modelKey;
    state.adapterAdvancedOpen = activeAdapter;
  } else if (activeAdapter) {
    state.adapterAdvancedOpen = true;
  }
  controls.adapterChoices.update({
    options: adapterOptions,
    value: open.selectedKey,
    disabled: state.selectedRow?.disabled,
    onChange: (value) => state.current.commands.pickModel(value, { browsing: true }),
  });
  if (!adapterOptions?.length) {
    setChildren(controls.adapterSlot, null);
  } else if (adapterOptions.some((option) => option.value.startsWith('private:'))) {
    setChildren(controls.adapterSlot, controls.adapterChoices.element);
  } else {
    controls.adapterAdvanced.update({
      summary: t.privacy.advanced,
      quiet: true,
      open: state.adapterAdvancedOpen,
      data: { 'data-adapter-advanced': true },
      children: controls.adapterChoices.element,
    });
    setChildren(controls.adapterSlot, controls.adapterAdvanced.element);
  }
}

function updateModelControls(
  controls: ReturnType<typeof createSheetControls>,
  state: SheetState,
  next: AnswerOnSheetProps,
  open: OpenSheet,
  selected: string | null,
  groups: ReturnType<typeof answerModelGroups>,
): void {
  setChildren(
    controls.modelNoteSlot,
    open.threadNote
      ? Text({ as: 'span', variant: 'small', muted: true, data: { 'data-picker-thread-note': true }, children: t.sheet.threadNote })
      : null,
  );
  controls.modelChoice.update({
    label: t.sheet.model,
    labelHidden: true,
    density: 'compact',
    value: selected,
    onChange: (value, input) => {
      const row = state.rows.find((item) => item.value === value);
      state.current.commands.pickModel(value, row?.adapterOptions?.length ? { browsing: true } : input);
    },
    onCommit: (value) =>
      value === state.selectedRow?.value ? state.current.commands.commitSheet() : state.current.commands.pickModel(value),
    groups,
    autoFocusChecked: (next.presentation ?? 'modal') !== 'inline',
    data: { 'data-next-model': true },
  });
  setChildren(
    controls.optionalDownloadSlot,
    next.localDownloadLabel && open.outcome.action !== 'download'
      ? Button({
          variant: 'quiet',
          label: next.localDownloadLabel,
          hasPopup: 'dialog',
          onPress: () => state.current.commands.downloadLocal(),
          data: { 'data-optional-download': true },
        })
      : null,
  );
  updateAdapterSlot(controls, state, open);
}

function updateOpenSheetControls(
  controls: ReturnType<typeof createSheetControls>,
  state: SheetState,
  next: AnswerOnSheetProps,
  open: OpenSheet,
): void {
  const sections = open.sections ?? [];
  state.rows = sections.flatMap((section) => section.rows);
  state.selectedRow = state.rows.find((row) => row.checked);
  const selected = state.selectedRow?.value ?? null;
  const groups = answerModelGroups(state.rows, sections, selected, (key) => state.current.onInspectProviders(key));

  controls.computerNote.update({
    as: 'span',
    variant: 'small',
    muted: true,
    data: { 'data-sheet-disclosure': true },
    children: open.disclosure,
  });
  controls.computerChoice.update({
    label: t.sheet.computer,
    labelHidden: true,
    density: 'compact',
    value: open.computers.find((computer) => computer.checked)?.choice ?? null,
    onChange: (choice) => state.current.commands.pickComputer(choice),
    options: buildComputerOptions(open),
    data: { 'data-execution-location': true },
  });
  updateModelControls(controls, state, next, open, selected, groups);
  setChildren(controls.routeAltSlot, buildRouteAlternatives(next.routeAlternatives ?? [], () => state.current.commands));
  setChildren(controls.detailsContent, ...buildDetailsNodes(open, () => state.current.commands));
}

function shouldSkipSheetUpdate(prev: AnswerOnSheetProps | null, next: AnswerOnSheetProps, wasOpen: boolean): boolean {
  if (!prev) return false;
  if (!next.sheet.open && !wasOpen) return true;
  return (
    next.sheet === prev.sheet &&
    next.routeAlternatives === prev.routeAlternatives &&
    next.localDownloadLabel === prev.localDownloadLabel &&
    next.commands === prev.commands
  );
}

/**
 * Creates an updatable "Answer on" sheet handle keeping the dialog, choices, and disclosures alive in place.
 */
export function createAnswerOnSheet(
  scope: Scope | undefined,
  initialProps: AnswerOnSheetProps,
): ControlHandle<HTMLElement, AnswerOnSheetProps> {
  const state: SheetState = { current: initialProps, rows: [], selectedRow: undefined, selectedModelKey: null, adapterAdvancedOpen: false };
  const controls = createSheetControls(scope, state);
  const sheetHandle = createSheet(
    scope,
    toSheetShellProps(initialProps, null, controls.footerBtn.element, null, () => state.current.commands),
  );

  let prev: AnswerOnSheetProps | null = null;
  let wasOpen = false;

  const apply = (next: AnswerOnSheetProps) => {
    if (shouldSkipSheetUpdate(prev, next, wasOpen)) return;
    prev = next;
    wasOpen = next.sheet.open;
    const open = next.sheet.open ? (next.sheet as OpenSheet) : null;
    controls.footerBtn.update({
      variant: 'primary',
      label: open?.outcome.label ?? '',
      onPress: open && !open.outcome.disabled ? () => state.current.commands.runSheetAction() : undefined,
      data: { 'data-change-model': true, 'data-answer-action': open?.outcome.action ?? '' },
    });
    if (open) updateOpenSheetControls(controls, state, next, open);
    sheetHandle.update(
      toSheetShellProps(next, open, controls.footerBtn.element, open ? controls.bodyStack : null, () => state.current.commands),
    );
  };

  apply(initialProps);

  return {
    element: sheetHandle.element,
    update(next) {
      state.current = next;
      apply(next);
    },
  };
}

/**
 * "Answer on": one computer and one model, judged together. A computer tap applies at once and keeps the sheet
 * open on that computer; models with adapters stay open for the adapter choice.
 * The reason the selection cannot answer sits at the start of the footer and the primary says what it does.
 */
export function AnswerOnSheet(props: AnswerOnSheetProps, scope?: Scope): HTMLElement {
  return createAnswerOnSheet(scope, props).element;
}
