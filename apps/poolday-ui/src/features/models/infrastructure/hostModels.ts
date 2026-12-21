// Adapts the host's model directory controller (apps/poolday/host/decisions/models.js) to /models and /models/:id.
import { technicalDetailsPreference } from '../../../../../poolday/host/decisions/display-preferences.js';
import { safeLocalStorage } from '../../../../../poolday/host/decisions/browser-utils.js';
import { createModelsController, type ModelsController } from '../../../../../poolday/host/decisions/models.js';
import type { ModelDirectorySnapshot, ModelsServices } from '../domain/models';

type Product = { readonly host: Parameters<typeof createModelsController>[0]; readonly server?: string | null };
type ModelsOptions = { readonly readSlug?: (pathname: string) => string | null };

function roomUrlFor(pathname: string): string {
  const url = new URL(pathname, window.location.origin);
  const currentParams = new URL(window.location.href).searchParams;
  for (const key of ['swarm', 'swarmToken', 'server']) {
    const value = currentParams.get(key);
    if (value) url.searchParams.set(key, value);
  }
  return url.pathname + url.search;
}

const modelHref = (slug: string | null): string => (
  roomUrlFor(slug ? `/models/${encodeURIComponent(slug)}` : '/models')
);

/** Adapts host catalog discovery state, URL slug routing, and local draft persistence. */
export function createModelsServices(product: Product, { readSlug = () => null }: ModelsOptions = {}): ModelsServices {
  let controller: ModelsController;
  const navigateModel = (slug: string | null) => {
    const href = modelHref(slug);
    if (href !== window.location.pathname + window.location.search) {
      window.history.pushState(window.history.state, '', href);
    }
  };
  controller = createModelsController(product.host, {
    storage: safeLocalStorage(),
    initialSlug: readSlug(window.location.pathname),
    onNavigateModel: navigateModel,
    onOpenChat: () => window.location.assign(roomUrlFor('/')),
    onOpenComputers: () => {
      const target = new URL(roomUrlFor('/'), window.location.origin);
      target.searchParams.set('view', 'computers');
      target.searchParams.set('tab', 'contribute');
      window.location.assign(target.pathname + target.search);
    },
  });

  const onPopState = () => controller.syncSlug(readSlug(window.location.pathname));
  window.addEventListener('popstate', onPopState);

  return {
    technicalDetails: technicalDetailsPreference,
    // A page asking a Node server (?server=) cannot share a model: that needs the network.
    peerNetwork: !product.server,
    getSnapshot: (): ModelDirectorySnapshot => controller.getSnapshot(),
    subscribe: (listener) => controller.subscribe(listener),
    dispose: () => {
      window.removeEventListener('popstate', onPopState);
      controller.dispose();
    },
    selectModel: (slug) => controller.selectModel(slug),
    askModel: (modelId, adapterId) => controller.askModel(modelId, adapterId),
    shareModel: (modelId) => controller.shareModel(modelId),
    copyLink: async (modelId) => {
      if (typeof navigator?.clipboard?.writeText !== 'function') return false;
      try {
        await navigator.clipboard.writeText(new URL(modelHref(modelId), window.location.origin).href);
        return true;
      } catch {
        return false;
      }
    },
    toggleVote: (voteKey) => controller.toggleVote(voteKey),
    submitRequest: (draft) => controller.submitRequest(draft),
    removeRequest: (repoKey) => controller.removeRequest(repoKey),
    hrefForModel: modelHref,
  };
}
