// Adapts the host's chat session to Conversation details. The projections are
// apps/poolday/host/decisions/conversation-details.js, shared with the vanilla inspector's wording; the session
// records, revokes and exports, and the paired host's ledger issues receipts.
import { technicalDetailsPreference } from '../../../../../poolday/host/decisions/display-preferences.js';
import { saveDownloadFile } from '../../../../../poolday/host/decisions/browser-utils.js';
import { projectConversationDetails, ledgerOutcomeText, CONTEXT_WORD_LIMITS } from '../../../../../poolday/host/decisions/conversation-details.js';
import { WEB_SETTINGS } from '../../../../../poolday/host/decisions/settings.js';
import { createProjectedStore } from '../../../../../poolday/host/decisions/projected-store.js';
import type { ContextSelection, ContextView, DetailsServices, DetailsView } from '../domain/services';

type Attempt = { readonly id: string; readonly error?: string };
type Thread = { readonly id: string; readonly model?: unknown; readonly attempts?: ReadonlyArray<Attempt>;
  readonly systemContext?: { readonly content: string; readonly metadata: { enabled: boolean; maxWords: number; wordCount: number } } };
type State = { readonly selectedId?: string | null; readonly activeThread?: Thread | null; readonly defaultModel?: unknown };
type Context = { readonly content: string; readonly metadata: { readonly enabled: boolean; readonly maxWords: number; readonly wordCount: number } };
type Session = {
  readonly getState: () => State;
  readonly subscribe: (listener: (state: State) => void) => () => void;
  readonly previewContextPrompt?: (selection: Partial<ContextSelection>, model?: unknown) => Context;
  readonly setContextPrompt?: (threadId: string, selection: ContextSelection) => unknown;
  readonly revokeGrant?: (threadId: string, grantId: string) => unknown;
  readonly exportConversation?: (threadId: string) => string;
  readonly privateComputers?: {
    readonly receipt?: (id: string) => Promise<unknown>;
    readonly tradeRecords?: (id: string, options?: { readonly format?: 'receipt' | 'records' }) => Promise<unknown>;
    readonly statement?: () => Promise<unknown>;
  } | null;
};


const asView = (context: Context): ContextView => ({ enabled: context.metadata.enabled, maxWords: context.metadata.maxWords, wordCount: context.metadata.wordCount, content: context.content });

export function createDetailsServices(product: { readonly host: object }): DetailsServices {
  const session = (product.host as { readonly chat: Session }).chat;
  // One snapshot per notification: the host builds a new state on every getState call.
  let state: State = session.getState();
  // Every notification is a change, even when a host (or a fixture) delivers the same state object again.
  let revision = 0;
  const cache = new Map<string | null, { revision: number; view: DetailsView }>();
  const store = createProjectedStore({
    attach: (changed) =>
      session.subscribe((next) => {
        state = next;
        revision += 1;
        changed();
      }),
    project: () => revision,
  });
  return {
    technicalDetails: technicalDetailsPreference,
    dispose: store.dispose,
    subscribe: store.subscribe,
    project(attemptId) {
      const cached = cache.get(attemptId);
      if (cached?.revision === revision) return cached.view;
      const view = projectConversationDetails(state, { labels: session, inspected: attemptId ? { threadId: state.selectedId ?? null, attemptId } : null });
      cache.clear();
      cache.set(attemptId, { revision, view });
      return view;
    },
    choices: WEB_SETTINGS,
    wordLimits: CONTEXT_WORD_LIMITS,
    context(draft) {
      if (!session.previewContextPrompt) return null;
      const thread = state.activeThread;
      if (thread?.systemContext) return asView(thread.systemContext);
      return asView(session.previewContextPrompt(thread ? {} : draft ?? {}, thread?.model ?? state.defaultModel));
    },
    setContext: async (threadId, selection) => session.setContextPrompt?.(threadId, selection),
    revokeGrant: async (threadId, grantId) => session.revokeGrant?.(threadId, grantId),
    copyError: async (attemptId) => {
      const error = state.activeThread?.attempts?.find((attempt) => attempt.id === attemptId)?.error || '';
      await navigator.clipboard.writeText(error);
    },
    saveReceipt: async (requestId) => {
      const signedExport = await session.privateComputers?.tradeRecords?.(requestId, { format: 'records' }).catch(() => null) as { schema?: string; attempts?: ReadonlyArray<unknown> } | null;
      const verifiable = Boolean(signedExport && (signedExport.schema === 'reploid.settlement-records-export/v1' || (signedExport.attempts?.length ?? 0) > 0));
      const receipt = await session.privateComputers?.receipt?.(requestId) as { binding?: { model?: { adapterIdentities?: ReadonlyArray<string> } }; evidence?: unknown } | null;
      let payload: unknown = verifiable ? signedExport : receipt;
      if (!verifiable && receipt?.binding?.model?.adapterIdentities?.length && typeof session.privateComputers?.statement === 'function') {
        const statement = await session.privateComputers.statement().catch(() => null);
        if (statement) payload = { schema: 'reploid.paid-adapter-service-receipt/v1', receipt, statement };
      }
      saveDownloadFile({ text: JSON.stringify(payload, null, 2), name: 'reploid-service-receipt.json', type: 'application/json' });
      return ledgerOutcomeText(receipt, 'Saved');
    },
    ledgerNow: async (requestId) => {
      if (!session.privateComputers?.receipt) return null;
      try {
        return ledgerOutcomeText(await session.privateComputers.receipt(requestId), 'Ledger now');
      } catch {
        return null;
      }
    },
    downloadConversation(threadId) {
      const text = session.exportConversation?.(threadId);
      if (typeof text === 'string') saveDownloadFile({ text, name: 'reploid-conversation.md', type: 'text/markdown;charset=utf-8' });
    },
  };
}
