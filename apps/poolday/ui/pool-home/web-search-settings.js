import { BROWSER_SEARCH_COPY, BROWSER_TAB_SEARCH_COPY } from '../../config/browser-search-copy.js';

const contributors = Object.freeze({
  'contributor-bing': 'Bing',
  'contributor-google-browser': 'Google'
});

/** Only offers with a named query recipient can be enabled. */
export const knownBuiltInSearchProvider = provider => provider === 'brave' || Object.hasOwn(contributors, provider) ? provider : '';

export function webSearchRecipient({ personalRecipient, route, provider, browserService = null, browserMode = null }) {
  if (personalRecipient) return personalRecipient;
  if (route === 'browser-search') {
    if (!browserService) return null;
    const copy = browserMode === 'tab' ? BROWSER_TAB_SEARCH_COPY : BROWSER_SEARCH_COPY;
    return copy.composerRecipient(browserService);
  }
  if (route === 'device-search') return 'your configured search server';
  if (route === 'contributor-search' && Object.hasOwn(contributors, provider)) return `the search contributor and ${contributors[provider]}`;
  if (route === 'search' && provider === 'brave') return 'Brave Search';
  return null;
}

export const webSearchDisclosure = (state, search) => {
  if (!state.url) {
    if (!search?.available()) return 'Built-in search is unavailable.';
    const provider = search.state().provider;
    if (Object.hasOwn(contributors, provider)) {
      const browser = provider === 'contributor-google-browser' ? ' in a dedicated browser' : '';
      return `A contributor searches ${contributors[provider]}${browser} and fetches public pages. If the model searches, the contributor receives the current message.`;
    }
    return provider === 'brave' ? 'If the model searches, Brave receives the current message.'
      : 'Built-in search recipient is not identified.';
  }
  return `If the model searches, ${state.recipient} receives the current message.`;
};

/** The browser search switch: why it is off, or who receives the query and the pages when it is on. */
export function browserSearchSetting(state, { searchServerSet = false } = {}) {
  const isTab = state?.mode === 'tab';
  const copy = isTab ? BROWSER_TAB_SEARCH_COPY : BROWSER_SEARCH_COPY;
  const reasons = isTab
    ? [[state.storageUnavailable, copy.storageUnavailable], [searchServerSet, copy.searchServerSet]]
    : [[state.storageUnavailable, copy.storageUnavailable], [searchServerSet, copy.searchServerSet],
      [!state.attached, copy.notConnected], [!state.serviceMatches, copy.serviceChanged], [!state.granted, copy.notAllowed]];
  const reason = reasons.find(([applies]) => applies)?.[1] ?? '';
  return { title: copy.title, help: copy.help, disclosure: copy.disclosure(state.service.host), reason,
    requested: state.requested === true && !reason, enabled: state.enabled === true && !reason, disabled: Boolean(reason) && !state.requested };
}
