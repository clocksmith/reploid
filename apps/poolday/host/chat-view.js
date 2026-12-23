// Projections import only the pure provider projection (no runtime owner); this syntax check does not verify an artifact.
import { SERVING_STATUSES, USABLE_STATUSES } from '../../../shared/host/model-providers.js';
/** Which computers can serve a model is decided for a browser tab and a Node server alike (shared/host/model-providers.js). */
export { SERVING_STATUSES, USABLE_STATUSES, compatibleAdapters, ownPeers, projectProviderEligibility, reachablePeerIds, projectChatCatalog } from '../../../shared/host/model-providers.js';
// The model checks the session's projections read. This file imports no runtime owner (scripts/verify-layers.js); every
// other reader takes them from decisions/model-state.js, which re-exports them.
/**
 * Stored on this computer, so a request for it can stay here: loaded, downloaded, or reported cached. A split route
 * and a private pool's model never run here, whatever their flags: the session sends them on
 * (host/chat-execution.js, `staysHere` and the private-pool branch of execute).
 */
export const storedHere = model => !!model && !model.partition && !model.fleet
  && !!(model.localReady || model.localCached || model.availability === 'cached');
/**
 * Whether a public computer can answer with this whole model now. It is one predicate for two decisions that must
 * agree: the evidence that ends "Finding computers…" early (chat-session.js) and the capacity a visitor who chose
 * nothing is sent to (decisions/conversation-controller.js). A private pool's model and a split route are neither.
 */
/**
 * Whether a computer the page can reach would take a request for this model now: one it can see, or, for a model a
 * Node server serves (`served`, chat-session.js), that server, which reaches its own computers and refuses for them.
 */
export const reachableNow = model => !!model && (model.served === true || model.reachableProviderIds?.length > 0);
export const servesPublicAnswers = model => !model.fleet && !model.partition && SERVING_STATUSES.includes(model.networkAvailability);

/**
 * A model's place among the featured families (shared/config/work-profile.json `featuredChatModelFamilies`), or -1.
 * A family is a model id prefix, so every precision build of it (`inkling-2-mini-text-bf16-af32`, a later `-af16`)
 * counts as the same featured model.
 */
export function featuredRank(model, families = []) {
  const id = model?.id;
  return typeof id === 'string' ? families.findIndex(family => id === family || id.startsWith(family + '-')) : -1;
}

/**
 * The model a request nobody chose a model for goes to. A ready featured model comes first: a whole base model (no
 * adapter, no split route) of the earliest featured family that is ready at `location`. With none ready, the
 * preference order and availability decide as before. A model the person picked never comes through here.
 */
export function selectAvailableChatModel(models, preference, location = 'auto', featured = []) {
  // Application preference, not a quality claim or a priority advertised by peers.
  const rank = model => { const index = preference.indexOf(model.id); return index < 0 ? preference.length : index; };
  const candidates = models.slice().sort((a, b) => rank(a) - rank(b)
    || Number(!!a.adapters?.length) - Number(!!b.adapters?.length) || Number(!!a.partition) - Number(!!b.partition));
  const readyAt = model => location === 'network' ? model.networkAvailability === 'ready'
    : location === 'local' ? storedHere(model) && !!model.localReady
    : !!model.localReady || model.networkAvailability === 'ready';
  const readyFeatured = candidates.filter(model => !model.adapters?.length && !model.partition
    && featuredRank(model, featured) >= 0 && readyAt(model))
    .sort((a, b) => featuredRank(a, featured) - featuredRank(b, featured))[0];
  if (readyFeatured) return readyFeatured;
  const availability = model => location === 'network' ? model.networkAvailability ?? model.availability
    : location === 'local' ? !storedHere(model) ? 'unavailable' : model.localReady ? 'ready' : 'cached'
    : model.localReady || model.networkAvailability === 'ready' ? 'ready' : model.availability;
  // A fresh automatic choice follows ready shared capacity before requiring local preparation.
  if (location === 'auto') {
    const shared = candidates.find(model => model.networkAvailability === 'ready');
    if (shared) return shared;
  }
  for (const status of USABLE_STATUSES) {
    if (location === 'network' && status === 'cached') continue;
    const model = candidates.find(model => availability(model) === status);
    if (model) return model;
  }
  return null;
}

export function projectChatPlacements(threads) {
  return Object.fromEntries(threads.flatMap(thread => {
    const completed = thread.attempts.findLast(attempt => attempt.status === 'completed' && attempt.execution);
    return completed ? [[thread.id, completed.execution]] : [];
  }));
}
