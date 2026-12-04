import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  createSingleChoice,
  createText,
  createToggle,
  List,
  Section,
  Stack,
  Text,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { ContextSelection, ContextView, DetailsServices, DetailsView } from '../../domain/services';
import { detailsStrings as t } from '../../../../l10n/details';

export type ContextSectionProps = {
  readonly services: DetailsServices;
  readonly view: DetailsView;
  readonly draft: ContextSelection | null;
  readonly onDraft: ((selection: ContextSelection) => void) | undefined;
  readonly act: (work: () => Promise<unknown>) => void;
};

function createContextControls(
  scope: Scope | undefined,
  initialProps: ContextSectionProps,
  onToggle: (enabled: boolean) => void,
  onCap: (maxWords: number) => void,
) {
  const detailSlot = createSlot();
  const controlsSlot = createSlot();
  const toggleHandle = createToggle({
    title: initialProps.services.choices.contextEnabled.label,
    help: initialProps.services.choices.contextEnabled.help,
    checked: false,
    onChange: onToggle,
    data: { 'data-context-enabled': true },
  });
  const capsHandle = createSingleChoice({
    layout: 'segmented',
    label: initialProps.services.choices.contextWords.label,
    value: null,
    onChange: (value) => onCap(Number(value)),
    options: [],
    data: { 'data-context-caps': true },
  });
  const countText = createText(scope, {
    variant: 'caption',
    muted: true,
    data: { 'data-context-count': true },
    children: '',
  });
  const previewText = createText(scope, {
    variant: 'caption',
    muted: true,
    wrapAnywhere: true,
    data: { 'data-context-preview': true },
    children: '',
  });
  const controlsList = List({
    gap: 'sm',
    data: { 'data-context-controls': true },
    children: [
      toggleHandle.element,
      Section({
        title: initialProps.services.choices.contextWords.label,
        help: initialProps.services.choices.contextWords.help,
        children: capsHandle.element,
      }),
      Stack({ gap: 'xs', children: [countText.element, previewText.element] }),
    ],
  });
  const section = Section({
    title: t.context,
    data: { 'data-conversation-context': true },
    children: [detailSlot, controlsSlot],
  });
  return { detailSlot, controlsSlot, toggleHandle, capsHandle, countText, previewText, controlsList, section };
}

function updateContextControls(
  h: ReturnType<typeof createContextControls>,
  next: ContextSectionProps,
  context: ContextView | null,
  onToggle: (enabled: boolean) => void,
  onCap: (maxWords: number) => void,
): void {
  const { services, view } = next;
  const locked = view.busy || view.closed;
  setChildren(
    h.detailSlot,
    view.contextDetail
      ? Text({ variant: 'caption', muted: true, data: { 'data-inspector-context-detail': true }, children: view.contextDetail })
      : null,
  );
  if (!context) {
    setChildren(h.controlsSlot);
    return;
  }
  h.toggleHandle.update({
    title: services.choices.contextEnabled.label,
    help: services.choices.contextEnabled.help,
    checked: context.enabled,
    disabled: locked,
    onChange: onToggle,
    data: { 'data-context-enabled': true },
  });
  h.capsHandle.update({
    layout: 'segmented',
    label: services.choices.contextWords.label,
    value: String(context.maxWords),
    disabled: locked || !context.enabled,
    onChange: (value) => onCap(Number(value)),
    options: services.wordLimits.map((limit) => ({
      value: String(limit),
      title: String(limit),
      data: { 'data-context-cap': limit },
    })),
    data: { 'data-context-caps': true },
  });
  h.countText.update({
    variant: 'caption',
    muted: true,
    data: { 'data-context-count': true },
    children: t.contextCount(context.wordCount, context.maxWords),
  });
  h.previewText.update({
    variant: 'caption',
    muted: true,
    wrapAnywhere: true,
    data: { 'data-context-preview': true },
    children: context.content || t.contextOff,
  });
  if (h.controlsList.parentElement !== h.controlsSlot) setChildren(h.controlsSlot, h.controlsList);
}

/** Creates an updatable ContextSection handle preserving context controls and local draft fallback. */
export function createContextSection(
  scope: Scope | undefined,
  initialProps: ContextSectionProps,
): ControlHandle<HTMLDivElement, ContextSectionProps> {
  let current = initialProps;
  let ownDraft: ContextSelection | null = null;
  let latestContext: ContextView | null = null;
  const slot = createSlot();

  const change = (nextSelection: ContextSelection) => {
    if (current.view.threadId) current.act(() => current.services.setContext(current.view.threadId as string, nextSelection));
    else if (current.onDraft) current.onDraft(nextSelection);
    else {
      ownDraft = nextSelection;
      apply(current);
    }
  };

  const h = createContextControls(
    scope,
    initialProps,
    (enabled) => latestContext && change({ enabled, maxWords: latestContext.maxWords }),
    (maxWords) => latestContext && change({ enabled: latestContext.enabled, maxWords }),
  );

  const apply = (next: ContextSectionProps) => {
    const selection = next.draft ?? ownDraft;
    latestContext = next.services.context(selection);
    if (!next.view.contextDetail && !latestContext) {
      setChildren(slot);
      return;
    }
    updateContextControls(
      h,
      next,
      latestContext,
      (enabled) => latestContext && change({ enabled, maxWords: latestContext.maxWords }),
      (maxWords) => latestContext && change({ enabled: latestContext.enabled, maxWords }),
    );
    if (h.section.parentElement !== slot) setChildren(slot, h.section);
  };

  apply(initialProps);

  return {
    element: slot,
    update(next) {
      current = next;
      apply(next);
    },
  };
}

/** Renders the conversation context settings section. */
export function ContextSection(props: ContextSectionProps, scope?: Scope): HTMLDivElement {
  return createContextSection(scope, props).element;
}
