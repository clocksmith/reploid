import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Button,
  CodeBlock,
  Disclosure,
  List,
  Row,
  Section,
  Stack,
  Text,
  type ControlHandle,
} from '@reploid/poolday-ui';
import type { ContextSelection, DetailsServices, DetailsView } from '../domain/services';
import { detailsStrings as t } from '../../../l10n/details';
import { createContextSection } from './sections/DetailsContextSection';
import { createLastAnswer } from './sections/DetailsLastAnswer';

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export type ConversationDetailsPanelProps = {
  readonly services: DetailsServices;
  /** An answer selected from its receipt; null inspects the last answer. */
  readonly attemptId?: string | null;
  /** The context selection a new conversation will start with, held by the composition root for the composer. */
  readonly draftContext?: ContextSelection | null;
  readonly onDraftContext?: (selection: ContextSelection) => void;
  readonly onOpenThread?: () => void;
  readonly onRetry?: () => void;
};

function buildGrantsSection(
  view: DetailsView,
  services: DetailsServices,
  act: (work: () => Promise<unknown>) => void,
) {
  if (view.grants.length === 0 || !view.threadId) return null;
  const threadId = view.threadId;
  return Section({
    title: t.permissions,
    note: t.permissionsNote,
    data: { 'data-thread-permissions': true },
    children: List({
      data: { 'data-thread-grants': true },
      children: view.grants.map((grant) =>
        Stack({
          gap: 'xs',
          children: [
            Row({
              justify: 'between',
              gap: 'sm',
              children: [
                Stack({
                  gap: 'xs',
                  children: [
                    Text({ variant: 'small', children: grant.title }),
                    Text({ variant: 'caption', muted: true, children: grant.status }),
                  ],
                }),
                Button({
                  label: t.revoke,
                  onPress: () => act(() => services.revokeGrant(threadId, grant.id)),
                  data: { 'data-revoke-grant': grant.id },
                }),
              ],
            }),
            Disclosure({
              quiet: true,
              summary: t.permissionRecord,
              children: CodeBlock({ children: grant.record }),
            }),
          ],
        }),
      ),
    }),
  });
}

type DetailsHandles = {
  readonly lastAnswer: ReturnType<typeof createLastAnswer>;
  readonly grantsSlot: HTMLDivElement;
  readonly contextSection: ReturnType<typeof createContextSection>;
  readonly downloadSlot: HTMLDivElement;
  readonly errorSlot: HTMLDivElement;
};

function renderDetailsPanel(
  h: DetailsHandles,
  props: ConversationDetailsPanelProps,
  error: string | null,
  act: (work: () => Promise<unknown>) => void,
): void {
  const view = props.services.project(props.attemptId ?? null);
  h.lastAnswer.update({ services: props.services, view, act });
  setChildren(h.grantsSlot, buildGrantsSection(view, props.services, act));
  h.contextSection.update({
    services: props.services,
    view,
    draft: props.draftContext ?? null,
    onDraft: props.onDraftContext,
    act,
  });
  setChildren(
    h.downloadSlot,
    view.canDownload && view.threadId
      ? Row({
          children: Button({
            variant: 'quiet',
            icon: 'download',
            label: t.downloadConversation,
            onPress: () => act(async () => props.services.downloadConversation(view.threadId as string)),
            data: { 'data-conversation-download': true },
          }),
        })
      : null,
  );
  setChildren(
    h.errorSlot,
    error !== null ? Text({ variant: 'small', data: { 'data-inspector-error': true }, children: error }) : null,
  );
}

/**
 * Creates an updatable ConversationDetailsPanel handle subscribed to `props.services` on `scope`,
 * preserving answer disclosures and context controls across updates.
 */
export function createConversationDetailsPanel(
  scope: Scope | undefined,
  initialProps: ConversationDetailsPanelProps,
): ControlHandle<HTMLDivElement, ConversationDetailsPanelProps> {
  let current = initialProps;
  let error: string | null = null;
  let unsub: (() => void) | null = null;

  const setError = (nextError: string | null) => {
    if (error === nextError) return;
    error = nextError;
    render();
  };

  const act = (work: () => Promise<unknown>) => {
    setError(null);
    work().catch((cause: unknown) => {
      if (!scope?.disposed) setError(message(cause));
    });
  };

  const initialView = initialProps.services.project(initialProps.attemptId ?? null);
  const h: DetailsHandles = {
    lastAnswer: createLastAnswer(scope, { services: initialProps.services, view: initialView, act }),
    grantsSlot: createSlot(),
    contextSection: createContextSection(scope, {
      services: initialProps.services,
      view: initialView,
      draft: initialProps.draftContext ?? null,
      onDraft: initialProps.onDraftContext,
      act,
    }),
    downloadSlot: createSlot(),
    errorSlot: createSlot(),
  };

  const root = Stack({
    gap: 'xl',
    data: { 'data-conversation-details': true },
    children: [h.lastAnswer.element, h.grantsSlot, h.contextSection.element, h.downloadSlot, h.errorSlot],
  });

  const render = () => renderDetailsPanel(h, current, error, act);
  const bindServices = (services: DetailsServices) => {
    unsub?.();
    unsub = scope && !scope.disposed ? scope.subscribe(services.subscribe, render) : null;
  };

  bindServices(initialProps.services);
  render();

  return {
    element: root,
    update(next) {
      const servicesChanged = next.services !== current.services;
      current = next;
      if (servicesChanged) bindServices(next.services);
      render();
    },
  };
}

/**
 * The Conversation details drawer: the last answer of the current thread (or the one selected from its receipt),
 * its route, activity, execution facts and timeline; the thread's permissions; its context; and its download.
 * Everything shown is the attempt's own record; nothing here changes how an answer ran.
 */
export function ConversationDetailsPanel(
  props: ConversationDetailsPanelProps,
  scope?: Scope,
): HTMLDivElement {
  return createConversationDetailsPanel(scope, props).element;
}
