/** The exact model and adapters a whole-model request names, and whether an advertisement or an answer is of them. */
import { isDigest } from '../../contracts/identifiers.js';

/** At most one adapter, named by digest; throws otherwise. Returns a copy. */
export const adapterSet = value => {
  if (!Array.isArray(value) || value.length > 1 || value.some(id => !isDigest(id))) {
    throw new Error('Invalid adapter selection');
  }
  return [...value];
};
export const supportsAdapters = (peer, selected) => selected.every(id => (peer.adapterIdentities || []).includes(id));
export const modelBinding = (model, modelIdentity = null) => Object.freeze({ model, modelIdentity });
/** True unless `requested` names a model or an identity that `actual` is not. */
export const matchesRequestedModel = (actual, requested) => (!requested.model || actual.model === requested.model)
  && (!requested.modelIdentity || actual.modelIdentity === requested.modelIdentity);
export const sameModelBinding = (actual, expected) => actual.model === expected.model
  && actual.modelIdentity === expected.modelIdentity;
