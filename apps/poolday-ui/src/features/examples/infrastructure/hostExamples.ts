// Adapts the host's examples decisions (apps/poolday/host/decisions/examples.js) to the Examples page. The peer run
// session and the page's document assistant (host.documents) own execution; this file supplies this browser's
// storage and the clipboard.
import { safeLocalStorage } from '../../../../../poolday/host/decisions/browser-utils.js';
import * as decisions from '../../../../../poolday/host/decisions/examples.js';
import type { DocumentServices, ExamplesServices, RunServices } from '../domain/examples';

type Disposable<T> = T & { readonly dispose: () => void };
const { createExamplesRun, createDocumentSearch, createPrismEnhancer, examplesPageCopy } = decisions as unknown as {
  readonly createExamplesRun: (options: object) => Disposable<RunServices>;
  readonly createDocumentSearch: (assistant: unknown, options: object) => Disposable<DocumentServices> | null;
  readonly createPrismEnhancer: (run: RunServices) => (shell: HTMLElement) => () => void;
  readonly examplesPageCopy: () => ExamplesServices['copy'] & { readonly recordsHref: string };
};

const hasSessionStorage = () => {
  try {
    return Boolean(window.sessionStorage);
  } catch {
    return false;
  }
};

/** Opening the document assistant fails once the session has closed; the page then offers sequences only. */
const documentAssistant = (host: { readonly documents?: unknown }) => {
  try {
    return host.documents ?? null;
  } catch {
    return null;
  }
};

export function createExamplesServices(product: { readonly host: object; readonly server?: string | null }): ExamplesServices {
  const run = createExamplesRun({ storage: safeLocalStorage(), sessionStorageAvailable: hasSessionStorage() });
  const documents = createDocumentSearch(documentAssistant(product.host as { readonly documents?: unknown }), {});
  const { recordsHref, ...copy } = examplesPageCopy();
  // A fresh suggestion every four seconds while the sequence field is empty and not being edited.
  const rotation = window.setInterval(() => {
    if (!document.activeElement?.matches('[data-pool-sequence-input]')) run.rotateSuggestion();
  }, 4000);
  const copyVector = async () => {
    const embedding = run.getSnapshot().result?.embedding;
    if (!embedding?.permitted) return 'The raw embedding is withheld because publication consent was not granted.';
    if (!embedding.vector) return 'The embedding is not available to copy.';
    if (typeof navigator.clipboard?.writeText !== 'function') return 'Clipboard access is unavailable. Open View embedding vector and copy it manually.';
    try {
      await navigator.clipboard.writeText(embedding.vector);
      return 'Embedding vector copied.';
    } catch {
      return 'Copy failed. Open View embedding vector and copy it manually.';
    }
  };
  return {
    // A page asking a Node server (?server=) has no network to share a document task over.
    peerNetwork: !product.server,
    copy,
    run,
    documents,
    enhancePrism: createPrismEnhancer(run),
    copyVector,
    readFileText: (file: File) => file.text(),
    recordsHref,
    dispose: () => {
      window.clearInterval(rotation);
      run.dispose();
      documents?.dispose();
    },
  };
}
