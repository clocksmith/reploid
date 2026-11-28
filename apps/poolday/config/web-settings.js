/** Web product setting contract. Keep storage formats and authorization with their owners. */
import context from './chat-context-policy.json' with { type: 'json' };
import remote from './chat-remote-permission.json' with { type: 'json' };

const setting = (scope, surfaces, defaultValue, extra = {}) =>
  Object.freeze({ scope, surfaces: Object.freeze(surfaces), defaultValue, ...extra });
const toggle = (surfaces, storageKey) => setting('browser', surfaces, true, { storageKey });
const storage = 'settings.storage';
const advanced = 'settings.advanced';
const contribution = 'computers.contribution';

export const WEB_SETTINGS = Object.freeze({
  appearance: setting('browser', ['settings.appearance'], 'system', {
    storageKey: 'reploid.appearance.v1', options: Object.freeze(['system', 'light', 'dark'])
  }),
  answerPreference: setting('browser', ['settings.routing'], 'balanced', {
    storageKey: 'REPLOID_ROUTE_PREFERENCE',
    options: Object.freeze([
      Object.freeze({ id: 'balanced', label: 'Balanced' }),
      Object.freeze({ id: 'faster', label: 'Faster' }),
      Object.freeze({ id: 'more-reliable', label: 'More reliable' })
    ])
  }),
  networkAnswers: setting('network', [advanced], remote.enabledByDefault, { storageKey: 'reploid.remote-access:v1' }),
  webSearch: setting('browser', [advanced, 'chat.composer'], false, { storageKey: 'reploid.web-search:v1' }),
  publicNetwork: toggle(['computers.public'], 'REPLOID_NETWORK_ENABLED_V2'),
  answerRequests: toggle([contribution], 'REPLOID_PRODUCER_COMPUTE_CHOICE'),
  shareModelFiles: toggle([storage, contribution], 'REPLOID_PRODUCER_FILES_CHOICE'),
  helpPeersConnect: toggle([contribution], 'REPLOID_INTRODUCTIONS_ENABLED'),
  filesToShare: setting('draft', [storage], 'cached-only', {
    options: Object.freeze([
      Object.freeze({ value: 'cached-only', allowsDownload: false }),
      Object.freeze({ value: 'bounded-acquisition', allowsDownload: true }),
      Object.freeze({ value: 'full-model', allowsDownload: true })
    ])
  }),
  contextEnabled: setting('conversation', ['chat.details.context'], context.defaultEnabled),
  contextWords: setting('conversation', ['chat.details.context'], context.defaultMaxWords, {
    options: Object.freeze([...context.wordLimits])
  })
});

/** An explicit stored opt-out beats the product default. This is not a permission or a serving offer. */
export function readBrowserToggle(storage, { storageKey, defaultValue }) {
  const value = storage?.getItem?.(storageKey);
  if (value === 'true') return true;
  if (value === 'false') return false;
  return defaultValue;
}

export const fileModeAllowsDownload = mode => WEB_SETTINGS.filesToShare.options.some(
  option => option.value === mode && option.allowsDownload
);

/** Control availability, not dispatch authorization. Owners still validate at use time. */
export const answerPreferenceAvailable = ({ canSet, remoteAnswersEnabled }) => !!(canSet && remoteAnswersEnabled);
export const webSearchAvailable = ({ url, builtInAvailable }) => !!(url || builtInAvailable);
export const fileSharingSelectionEditable = ({ sharing }) => !sharing;
