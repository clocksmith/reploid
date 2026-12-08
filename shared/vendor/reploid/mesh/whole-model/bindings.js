/** The exact model and adapters a whole-model request names, and whether an advertisement or an answer is of them. */
import { isDigest } from '../../contracts/identifiers.js';

/** At most one adapter, named by digest; throws otherwise. Returns a copy. */
export const adapterSet = value => {
  if (!Array.isArray(value) || value.length > 1 || value.some(id => !isDigest(id))) {
    throw new Error('Invalid adapter selection');
  }
  return [...value];
};
/** Up to 32 distinct adapter digests advertised by one provider. */
export const advertisedAdapterSet = value => {
  if (!Array.isArray(value) || value.length > 32 || value.some(id => !isDigest(id)) || new Set(value).size !== value.length) {
    throw new Error('Invalid advertised adapter set');
  }
  return [...value];
};
/** Only currently loaded, verified cached or governed fetchable adapters qualify a whole-model provider. */
export const adapterCost = (peer, identity) => {
  if (!identity || peer.activeAdapterIdentity === identity) return 0;
  if (peer.adapterIdentities?.includes(identity)) return 1;
  const entry = peer.adapterAvailability?.find(row => row.identity === identity);
  return entry?.state === 'cached' ? 1 : entry?.state === 'fetchable' ? 2 : Infinity;
};
export const supportsAdapters = (peer, selected) => selected.every(id => Number.isFinite(adapterCost(peer, id)));
export function adapterAvailability(value) {
  if (!Array.isArray(value) || value.length > 32 || value.some(row => !isDigest(row?.identity)
    || !['cached', 'fetchable'].includes(row.state)) || new Set(value.map(row => row.identity)).size !== value.length) {
    throw new Error('Invalid adapter availability');
  }
  return value.map(({ identity, state }) => ({ identity, state }));
}
export const modelBinding = (model, modelIdentity = null) => Object.freeze({ model, modelIdentity });
/** True unless `requested` names a model or an identity that `actual` is not. */
export const matchesRequestedModel = (actual, requested) => (!requested.model || actual.model === requested.model)
  && (!requested.modelIdentity || actual.modelIdentity === requested.modelIdentity);
export const sameModelBinding = (actual, expected) => actual.model === expected.model
  && actual.modelIdentity === expected.modelIdentity;
