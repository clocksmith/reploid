/** Poolday's choices. Each owner reads its existing format and enforces the choice at use time. */
import context from './chat-context-policy.json' with { type: 'json' };
import remote from './chat-remote-permission.json' with { type: 'json' };
import files from '../../../shared/config/chat-files.json' with { type: 'json' };
import computers from './computer-preferences.json' with { type: 'json' };
import { validateExecutionPolicy } from '../../../shared/vendor/reploid/chat/execution-policy.js';

const storage = 'settings.storage';
const advanced = 'settings.advanced';
const contribution = 'computers.contribution';
const details = 'chat.details.context';
const searchKey = 'reploid.web-search:v1';

const choices = {
  appearance: {
    label: 'Appearance', help: 'System follows your computer. Changes apply immediately.',
    location: 'settings.appearance', owner: 'theme', scope: 'browser', storageKey: 'reploid.appearance.v1',
    type: 'enum', options: ['system', 'light', 'dark'], defaultValue: 'system'
  },
  technicalDetails: {
    label: 'Show technical details', help: 'Open technical details by default on this browser.',
    location: 'settings.appearance', owner: 'display', scope: 'browser', storageKey: 'reploid.technical-details.v1',
    type: 'boolean', defaultValue: false
  },
  answerPreference: {
    label: 'Answer priority', help: 'Orders computers that can already answer within this conversation’s privacy settings.',
    location: 'settings.routing', owner: 'route-preference', scope: 'browser', storageKey: 'REPLOID_ROUTE_PREFERENCE',
    type: 'enum', defaultValue: 'balanced', options: [
      { id: 'balanced', label: 'Balanced' }, { id: 'faster', label: 'Faster' }, { id: 'more-reliable', label: 'More reliable' }
    ]
  },
  networkAnswers: {
    label: 'Network answers', help: 'Let other computers answer automatically. When off, you approve each remote send.',
    location: advanced, owner: 'chat-remote-permission', scope: 'network', storageKey: 'reploid.remote-access:v1',
    type: 'boolean', defaultValue: remote.enabledByDefault, migration: 'Honor earlier revocations on that network.'
  },
  publicNetwork: {
    label: 'Public network', help: 'Discover and reconnect to computers on the public network.',
    location: 'computers.public', owner: 'work-swarm', scope: 'browser', storageKey: 'REPLOID_NETWORK_ENABLED_V2',
    type: 'boolean', defaultValue: true
  },
  answerRequests: {
    label: 'Answer requests', help: 'Use a model already on this computer to answer for others while Reploid is open.',
    location: contribution, owner: 'work-swarm', scope: 'browser', storageKey: 'REPLOID_PRODUCER_COMPUTE_CHOICE',
    type: 'boolean', defaultValue: true
  },
  shareModelFiles: {
    label: 'Share model files', help: 'Offer cached model files to other computers while Reploid is open.',
    location: contribution, mirrors: [storage], owner: 'work-swarm', scope: 'browser', storageKey: 'REPLOID_PRODUCER_FILES_CHOICE',
    type: 'boolean', defaultValue: true
  },
  automaticDownloads: {
    label: 'Automatic model downloads', help: `Download a compatible model up to ${files.maxStoredBytes / 1048576 / 1024} GiB if no computer can answer.`,
    location: storage, mirrors: [contribution], owner: 'model-acquisition', scope: 'browser', storageKey: 'reploid.auto-download.v1',
    type: 'boolean', defaultValue: true, maximum: files.maxStoredBytes, migration: 'Keep the existing on or off choice.'
  },
  helpPeersConnect: {
    label: 'Help computers connect', help: 'Introduce reachable computers to each other while connected.',
    location: contribution, owner: 'work-swarm', scope: 'browser', storageKey: 'REPLOID_INTRODUCTIONS_ENABLED',
    type: 'boolean', defaultValue: true
  },
  downloadModel: {
    label: 'Model', help: 'Choose the model to review before downloading.',
    location: storage, owner: 'file-sharing', scope: 'draft', type: 'text', defaultValue: null
  },
  filesToShare: {
    label: 'Files to share', help: 'Choose which files to use before confirming a download.',
    location: storage, owner: 'file-sharing', scope: 'draft', type: 'enum', defaultValue: 'cached-only', options: [
      { value: 'cached-only', label: 'Already downloaded', allowsDownload: false },
      { value: 'bounded-acquisition', label: 'Download within a limit', allowsDownload: true },
      { value: 'full-model', label: 'Download the full model', allowsDownload: true }
    ]
  },
  downloadAllowance: {
    label: 'Download allowance (MiB)', help: 'Maximum MiB to download for file sharing.',
    location: storage, owner: 'file-sharing', scope: 'draft', type: 'positive-integer',
    defaultValue: files.defaultAcquisitionBytes / 1048576, maximum: files.maxAcquisitionBytes / 1048576
  },
  answerChoice: {
    label: 'Answer on', help: 'Remembers an explicit model and computer choice for new conversations on this browser.',
    location: 'chat.answer-on', owner: 'answer-choice', scope: 'browser', storageKey: 'reploid.answer-choice.v1',
    type: 'model-choice', defaultValue: null, migration: 'A record without a picked flag keeps the route and selects the model automatically.'
  },
  threadPrivacy: {
    label: 'Who can read it?', help: 'Applies to future messages in this conversation.',
    location: 'chat.privacy', owner: 'chat-session', scope: 'conversation', type: 'execution-policy', defaultValue: null
  },
  contextEnabled: {
    label: 'App context', help: 'Include Reploid context with future messages in this conversation.',
    location: details, owner: 'chat-context', scope: 'conversation', type: 'boolean', defaultValue: context.defaultEnabled
  },
  contextWords: {
    label: 'Context length', help: 'Maximum words of app context sent with a message.',
    location: details, owner: 'chat-context', scope: 'conversation', type: 'enum', options: context.wordLimits, defaultValue: context.defaultMaxWords
  },
  webSearch: {
    label: 'Web search', help: 'Let the model search through the selected service when it needs sources. On by default through the built-in search service, except for the smallest model; a search server you add starts off. Changing the recipient requires a new choice.',
    location: advanced, owner: 'web-search', scope: 'recipient', storageKey: searchKey,
    type: 'boolean', defaultValue: true, migration: 'Keep a saved off. Require a new choice when the saved recipient cannot be verified.'
  },
  searchServer: {
    label: 'Search server URL', help: 'Use HTTPS, or HTTP for a local server.',
    location: advanced, owner: 'web-search', scope: 'browser', storageKey: searchKey, type: 'url', defaultValue: ''
  },
  searchTool: {
    label: 'Search tool', help: 'Leave empty to discover a search tool on this server.',
    location: advanced, owner: 'web-search', scope: 'browser', storageKey: searchKey, type: 'text', defaultValue: ''
  },
  spendingLimit: {
    label: 'Credit limit per answer', help: 'Leave empty to decline answers that cost you credits.',
    location: 'settings.credits', owner: 'earning-account', scope: 'browser', storageKey: 'reploid.earning-spending-limit:v1',
    type: 'positive-integer', defaultValue: null
  },
  computerName: {
    label: 'Computer name', help: 'Shown in this browser. Leave empty to restore the original name.',
    location: 'computers.details', owner: 'computer-preferences', scope: 'computer', storageKey: computers.storageKey,
    type: 'text', maximumLength: computers.maxLabelLength, defaultValue: ''
  },
  blockedComputer: {
    label: 'Block computer', help: 'Exclude this computer from requests sent by this browser.',
    location: 'computers.details', owner: 'computer-preferences', scope: 'computer', storageKey: computers.storageKey,
    type: 'boolean', defaultValue: false
  }
};

function defineSetting([id, choice]) {
  const options = choice.options?.map(option => typeof option === 'object' ? Object.freeze(option) : option);
  const persistence = choice.storageKey ? 'browser-profile' : choice.scope === 'conversation' ? 'thread-record' : 'memory';
  return [id, Object.freeze({ ...choice, id, persistence, migration: choice.migration ?? 'Keep existing owner format.',
    surfaces: Object.freeze([choice.location, ...(choice.mirrors ?? [])]),
    ...(choice.mirrors && { mirrors: Object.freeze(choice.mirrors) }), ...(options && { options: Object.freeze(options) }) })];
}
export const WEB_SETTINGS = Object.freeze(Object.fromEntries(Object.entries(choices).map(defineSetting)));

/** Availability is supplied by the owner. Resolving a choice never persists it or authorizes work. */
export function resolveWebSetting(id, explicit, { available = true, reason = null } = {}) {
  if (!Object.hasOwn(WEB_SETTINGS, id)) throw new Error('Unknown web setting: ' + id);
  const setting = WEB_SETTINGS[id];
  if (!available && !reason) throw new Error('An unavailable setting needs a reason');
  const valid = validValue(setting, explicit);
  const requested = valid ? explicit : setting.defaultValue;
  return { requested, effective: available ? requested : null, reason: available ? null : reason };
}

function validValue(setting, value) {
  if (value === null || value === undefined) return false;
  switch (setting.type) {
    case 'enum': return setting.options.some(option => (option.id ?? option.value ?? option) === value);
    case 'boolean': return typeof value === 'boolean';
    case 'positive-integer': return Number.isSafeInteger(value) && value > 0 && value <= (setting.maximum ?? Number.MAX_SAFE_INTEGER);
    case 'text': return typeof value === 'string' && value.length <= (setting.maximumLength ?? Infinity);
    case 'url': return typeof value === 'string' && (value === '' || isSearchUrl(value));
    case 'model-choice': return isStoredAnswerChoice(value);
    case 'execution-policy':
      try { validateExecutionPolicy(value); return true; } catch { return false; }
    default: throw new Error('Unknown setting type: ' + setting.type);
  }
}

export function isStoredAnswerChoice(value) {
  const text = part => typeof part === 'string' && part.length > 0 && part.length <= 512;
  return value != null && text(value.selectionId) && (value.identity === null || text(value.identity));
}

export function isSearchUrl(value) {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
  } catch { return false; }
}

/** Keep the existing string format. If a saved opt-out cannot be read, wait for an explicit choice. */
export function readBrowserToggle(storage, setting) {
  try {
    const raw = storage?.getItem?.(setting.storageKey);
    if (setting === WEB_SETTINGS.automaticDownloads && (raw === 'on' || raw === 'off')) return raw === 'on';
    if (raw != null && raw !== 'true' && raw !== 'false') return false;
    return resolveWebSetting(setting.id, raw == null ? undefined : raw === 'true').requested;
  } catch { return false; }
}

export const fileModeAllowsDownload = mode => WEB_SETTINGS.filesToShare.options.some(option => option.value === mode && option.allowsDownload);
export const answerPreferenceAvailable = ({ canSet, remoteAnswersEnabled }) => !!(canSet && remoteAnswersEnabled);
export const webSearchAvailable = ({ url, builtInAvailable }) => !!(url || builtInAvailable);
export const fileSharingSelectionEditable = ({ sharing }) => !sharing;
