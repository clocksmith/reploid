/** The model and computer a person last chose in "Answer on", kept per browser so New thread and a reload start
 * from it. It names a catalog choice and a route; it grants nothing.
 *
 * `picked` says whether the person chose that model themselves. A pick is kept as a pick: a later visit starts on
 * it, and when nothing serves or stores it the page says so and sends to no other model. A record without it (the
 * model came with the computer, or the record predates the field) carries only the route; the model is chosen
 * again from what is available.
 *
 * `name` is the label the pick was shown under. A pick can be read back before its model is listed (a private pool
 * loads after the page; a split route comes and goes), and the page then still names it, as unavailable. */
import { isStoredAnswerChoice, WEB_SETTINGS } from '../../config/web-settings.js';
import { validateExecutionPolicy } from '../../../../packages/reploid/src/execution/index.js';
import { modelKey } from '../../host/decisions/model-state.js';

export const ANSWER_CHOICE_STORAGE_KEY = WEB_SETTINGS.answerChoice.storageKey;
const ROUTES = new Set(['contributors', 'device']);
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const labelOf = model => [...new Set([model?.name, ...(model?.adapters || []).map(adapter => adapter.name || adapter.id)].filter(Boolean))].join(' + ');

export const answerChoiceOf = (model, route = null, picked = false) => {
  const selectionId = modelKey(model);
  const adapterIdentities = (model?.adapters || []).map(adapter => adapter.identity);
  return text(selectionId) ? { selectionId, ...(adapterIdentities.length ? { adapterIdentities } : {}), identity: text(model.identity) ? model.identity : null, route: ROUTES.has(route) ? route : null,
    picked: picked === true, name: text(labelOf(model)) ? labelOf(model) : null } : null;
};

export function readAnswerChoice(storage) {
  try {
    const value = JSON.parse(storage?.getItem(ANSWER_CHOICE_STORAGE_KEY) ?? 'null');
    if (!isStoredAnswerChoice(value)) return null;
    let route = ROUTES.has(value.route) ? value.route : 'device', privacy;
    if (value.route === 'named') {
      try {
        const policy = validateExecutionPolicy(value.privacy);
        if (policy.recipients.kind === 'named') { route = 'named'; privacy = policy; }
      } catch { /* A saved restriction with unreadable recipients can only run here. */ }
    }
    const adapters = Array.isArray(value.adapterIdentities) && value.adapterIdentities.length && value.adapterIdentities.every(text)
      ? { adapterIdentities: value.adapterIdentities } : {};
    return { selectionId: value.selectionId, identity: value.identity, ...adapters, route, ...(privacy ? { privacy } : {}),
      picked: value.picked === true, name: text(value.name) ? value.name : null };
  } catch { return null; }
}

/** Store the identity-bound policy when the destination is restricted. Older records without recipients reopen locally. */
export function writeAnswerChoice(storage, model, route, picked = false, privacy = null) {
  const choice = answerChoiceOf(model, route, picked);
  if (!choice) return;
  if (privacy?.recipients?.kind === 'named') { choice.route = 'named'; choice.privacy = validateExecutionPolicy(privacy); }
  try { storage?.setItem(ANSWER_CHOICE_STORAGE_KEY, JSON.stringify(choice)); } catch { /* The choice still applies until this page closes. */ }
}

/** Whether the catalog says this model replaced the one chosen: the same model rebuilt, or reissued under a new name.
 * An adapter belongs to one build, so a choice with an adapter is not carried over. */
const replacesChoice = (item, choice) => !item.adapters?.length && !choice.adapterIdentities?.length
  && modelKey(item) === item.id && (item.supersedes ?? []).some(row => row.id === choice.selectionId && row.identity === choice.identity);

/** The catalog entry for a remembered choice: the same selection and, when one was recorded, the same identity. When
 * the catalog no longer lists that pair, the model it names as the replacement. */
export function findAnswerChoice(choice, models = []) {
  if (!choice) return null;
  return models.find(item => modelKey(item) === choice.selectionId
    && (choice.identity === null || item.identity === choice.identity)
    && JSON.stringify(choice.adapterIdentities ?? []) === JSON.stringify((item.adapters || []).map(adapter => adapter.identity)))
    ?? models.find(item => replacesChoice(item, choice)) ?? null;
}
