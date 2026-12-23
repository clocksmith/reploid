import { WEB_SETTINGS, readBrowserToggle } from '../../config/web-settings.js';
import profile from '../../../../shared/config/work-profile.json' with { type: 'json' };
import { findAnswerChoice, readAnswerChoice } from '../../ui/pool-home/answer-choice.js';
import { isDownloadableBaseModel } from '../../ui/components/model-select.js';
import { servesPublicAnswers, storedHere } from './model-state.js';
import { storageEventAffectsKey } from '../../../../shared/instance.js';
import { graphicsAccepts, graphicsPending } from '../../../../shared/host/local-graphics.js';

// One automatic model transfer per browser profile. Keep the reservation even
// if the transfer fails or cache storage is evicted. A person can explicitly retry.
const reservationKey = 'reploid.automatic-download-reservation.v1';
// Named page instances still share the origin's OPFS and Web Lock.
const profileStore = storage => storage && Object.hasOwn(storage, 'raw') ? storage.raw : storage;
const setting = WEB_SETTINGS.automaticDownloads;

export function automaticDownloadsEnabled(storage) {
  // A profile opt-out covers new and existing page instances. Preserve an older instance's opt-out as well.
  const store = profileStore(storage);
  return readBrowserToggle(store, setting) && (store === storage || readBrowserToggle(storage, setting));
}

export function setAutomaticDownloadsEnabled(storage, enabled) {
  const store = profileStore(storage), value = enabled ? 'on' : 'off';
  store?.setItem(setting.storageKey, value);
  if (store?.getItem(setting.storageKey) !== value) throw Error('Browser download preferences could not be saved.');
  // Once this person changes the choice here, the instance follows the profile as well.
  if (storage?.prefix) storage.removeItem(setting.storageKey);
}

export const automaticDownloadsChanged = (storage, event) => storageEventAffectsKey(profileStore(storage), event, setting.storageKey)
  || storageEventAffectsKey(storage, event, setting.storageKey);

export function automaticDownloadAvailable(storage) {
  try {
    const store = profileStore(storage);
    return !!store?.setItem && automaticDownloadsEnabled(storage) && store.getItem(reservationKey) === null;
  } catch { return false; }
}

/** Called under the shared acquisition Web Lock, immediately before the first artifact transfer. */
export function reserveAutomaticDownload(storage, model, sizeBytes) {
  if (!automaticDownloadAvailable(storage)) throw Error('Automatic download allowance is unavailable.');
  profileStore(storage).setItem(reservationKey, JSON.stringify({ modelId: model.id, identity: model.identity, sizeBytes }));
}

/** The model to download without being asked, or null. A model this GPU refuses gives way to the next preference; while
 * its limit is not known yet, the model is still returned and the session checks the GPU before it starts. */
export function automaticDownloadModel(state, pinnedCatalog, storage) {
  if (!state.automaticDownloads || state.localDownloadIssue || state.zeroRequesterWeights || state.storageError || !readBrowserToggle(storage, WEB_SETTINGS.publicNetwork)
    || state.network.paused || state.network.discoveryScope !== 'public' || state.history.mode === 'refused' || state.discoveryPhase !== 'observed' || !state.peerDiscoveryTimedOut
    || state.ownerPairing.hostParticipantId || state.guestAccess.hostParticipantId) return null;
  const thread = state.activeThread;
  const choice = !thread && readAnswerChoice(storage);
  if (choice?.route === 'contributors' || choice?.route === 'named' || thread?.closed
    || thread?.permissions.executionLocation === 'network' || thread?.privacy?.recipients?.kind === 'named') return null;
  const threadPinned = thread && (!thread.automaticModel || thread.messages.length || thread.attempts.length || thread.grants.length);
  const pickedModel = choice?.picked && findAnswerChoice(choice, pinnedCatalog);
  const pinned = threadPinned ? thread.model : pickedModel;
  if (choice?.picked && !pinned) return null;
  const same = model => !pinned || model.id === pinned.id && model.identity === pinned.identity;
  const localOnly = !state.remoteAnswersEnabled || choice?.route === 'device' || thread?.permissions.executionLocation === 'local'
    || thread?.privacy?.placement === 'local-only';
  if (state.models.some(model => same(model) && (storedHere(model) || !localOnly && servesPublicAnswers(model)))) return null;
  const accepted = model => graphicsAccepts(model, state.localGraphics) ?? graphicsPending(state.localGraphics);
  const candidates = pinnedCatalog.filter(model => same(model) && !model.fleet && isDownloadableBaseModel(model) && accepted(model));
  if (pinned) return !pinned.fleet && !pinned.partition && !pinned.adapters?.length ? candidates[0] ?? null : null;
  return profile.chatModelPreference.map(id => candidates.find(model => model.id === id)).find(Boolean) ?? null;
}
