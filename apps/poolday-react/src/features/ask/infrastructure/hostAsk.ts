// Adapts the host's run controller (apps/poolday/host/decisions/ask.js) to "Run a model". The host's peer run
// session signs, routes, verifies and saves; the wording comes from the same decisions the vanilla page used.
import * as controllerModule from '../../../../../poolday/host/decisions/ask.js';
import type { AskServices } from '../domain/ask';

type Controller = Omit<AskServices, 'copyEmbedding'> & { readonly copyEmbedding: () => Promise<void> };
const { getAskController } = controllerModule as unknown as { readonly getAskController: () => Controller };

/** This page's run controller; it lives as long as the page. */
export function createAskServices(): AskServices {
  const controller = getAskController();
  return { ...controller, copyEmbedding: () => void controller.copyEmbedding() };
}
