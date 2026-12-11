import enginePackage from '../../../../shared/config/doppler-package.json' with { type: 'json' };
/**
 * Settings as records, for any shell: answer preference, stored downloads, file sharing, credits, sign-in, network
 * answers and web search. Framework-free and pure. Each line is the vanilla Settings pane's own wording, built from
 * the host's choice and wording functions (choice-availability.js, web-search-settings.js, remote-permission.js);
 * nothing here stores a preference, grants a permission or decides a price.
 */
import { routePreferenceChoices, fileModeChoices, webSearchAvailability } from '../../ui/pool-home/choice-availability.js';
import { webSearchDisclosure, knownBuiltInSearchProvider, browserSearchSetting } from '../../ui/pool-home/web-search-settings.js';
import { DEFAULT_ROUTE_PREFERENCE, ROUTE_PREFERENCES } from '../route-preference.js';
import { fileModeAllowsDownload, resolveWebSetting, WEB_SETTINGS } from '../../config/web-settings.js';
import { formatByteSize } from './byte-size.js';
import { modelDownloadKey, modelKey } from './model-state.js';

export const bundledEngine = Object.freeze({ version: enginePackage.version, integrity: enginePackage.integrity });
export const WEB_APPEARANCE = WEB_SETTINGS.appearance;
export const DEFAULT_FILE_SHARING_MODE = WEB_SETTINGS.filesToShare.defaultValue;

export { WEB_SETTINGS, ROUTE_PREFERENCES, DEFAULT_ROUTE_PREFERENCE, routePreferenceChoices, fileModeChoices, webSearchAvailability, webSearchDisclosure };

/** "When several computers can answer": the options, why they are off, and the fix. */
export function projectRoutePreference(state, session) {
  return routePreferenceChoices({ remoteAnswersEnabled: state.remoteAnswersEnabled === true, canSet: !!session?.setRoutePreference,
    value: session?.getRoutePreference?.() ?? DEFAULT_ROUTE_PREFERENCE });
}

/** One stored download as the Storage list shows it. */
export const storedModelLabel = row => `${row.name} · ${formatByteSize(row.sizeBytes)}`;

/** The summary shown where this page has no storage port: the catalog's own downloaded models. */
export function storageSummary(state) {
  const stored = (state.models || []).filter(model => model.localCached);
  return stored.length ? stored.map(model => model.name || model.id).join(' · ') : 'No downloaded models';
}

/**
 * "Share model files" and its download options (network-controls.js): the switch, its status line, progress, the
 * model and mode choices with their availability, the allowance field and the limits line.
 * `selection` is { modelId, mode, allowance } as staged in the options; the host owns the effect.
 */
/** The file-sharing switch's status, read the same way in Settings and in Computers (one state, two places). */
export function fileSharingStatus(network = {}) {
  const files = network.files;
  if (network.paused && files?.enabled) return 'Waiting for Public network';
  return files?.error || (files?.stopping ? 'Stopping' : files?.preparing ? 'Preparing' : files?.sharing ? 'Sharing'
    : files?.enabled ? 'On · waiting for cached files' : 'Not sharing');
}

export function projectFileSharing(state, selection = {}) {
  const network = state.network || {}, catalogModels = (state.models || []).filter(model => !model.partition);
  const sharingFiles = !!(network.files?.sharing || network.files?.preparing || network.files?.stopping);
  const enabled = network.files?.enabled ?? sharingFiles;
  const downloading = !!(network.files?.preparing || network.files?.stopping || (network.files?.sharing && network.files.mode !== 'cached-only'));
  const stored = (state.models || []).filter(model => model.localCached).length;
  const mode = resolveWebSetting('filesToShare', (downloading && network.files?.mode) || selection.mode).requested;
  const activeModel = downloading && network.files?.model;
  const modelId = (activeModel && modelKey(catalogModels.find(row => row.id === activeModel.id && row.name === activeModel.name)))
    || (activeModel ? modelKey(activeModel) : selection.modelId) || WEB_SETTINGS.downloadModel.defaultValue;
  const availableModels = catalogModels.filter(row => row.identity);
  const model = availableModels.find(row => modelKey(row) === modelId);
  const fileLimits = network.files?.limits;
  const budget = network.files?.acquisitionBudget;
  const allowanceMax = fileLimits?.maxDownloadBytes ? fileLimits.maxDownloadBytes / 1048576 : WEB_SETTINGS.downloadAllowance.maximum;
  const allowance = budget ? String(budget.maxBytes / 1048576)
    : selection.allowance ?? String(fileLimits?.downloadBytes ? fileLimits.downloadBytes / 1048576 : WEB_SETTINGS.downloadAllowance.defaultValue);
  const downloadBytes = Number(allowance) * 1048576;
  const seeding = mode === 'full-model' && model ? network.files?.seedingBytes?.[modelId] : null;
  const fullMiB = Number.isSafeInteger(seeding) ? Math.ceil(seeding / 1048576) : null;
  const overStorage = fullMiB !== null && Number.isFinite(fileLimits?.storedBytes) && seeding > fileLimits.storedBytes;
  const suggestedAllowance = fullMiB !== null && !overStorage && !budget && !downloading && fullMiB <= allowanceMax && fullMiB > Number(allowance) ? fullMiB : null;
  const limits = [
    fileLimits && `Store up to ${formatByteSize(fileLimits.storedBytes, { exact: true })} · Send up to ${formatByteSize(fileLimits.supplyBytes, { exact: true })}`,
    fullMiB !== null && `Full model: ${formatByteSize(seeding)}. Cached files are reused.`,
    budget && `Download allowance used: ${formatByteSize(budget.reservedBytes)} of ${formatByteSize(budget.maxBytes, { exact: true })}`
  ].filter(Boolean).join(' · ');
  const downloadIssue = state.zeroRequesterWeights ? 'Model downloads are disabled on this computer.'
    : downloading ? 'A file transfer is active.'
    : !enabled ? 'Turn on Share model files to download for sharing.'
    : network.paused ? 'Turn on Public network in Computers to download for sharing.'
    : !availableModels.length ? 'No models are available to download.'
    : modelId && !model ? 'This model is unavailable. Choose another model.'
    : !model ? 'Choose a model to download.'
    : overStorage ? 'This model exceeds the storage limit. Choose another model or download within a limit.'
    : !Number.isSafeInteger(downloadBytes) || downloadBytes <= 0 || !Number.isSafeInteger(Number(allowance)) || Number(allowance) > allowanceMax
      ? `Enter a whole number from 1 to ${allowanceMax.toLocaleString()} MiB.` : '';
  return {
    enabled,
    toggleDisabled: !!network.files?.stopping || !!state.zeroRequesterWeights && !enabled,
    status: state.zeroRequesterWeights ? 'Model files are unavailable on this computer.' : fileSharingStatus(network),
    progress: network.files?.progress?.message || '',
    models: availableModels.map(model => ({ id: modelKey(model), name: model.name || model.id })),
    modelId,
    modelDisabled: downloading,
    modes: fileModeChoices({ storedModels: stored, sharing: downloading, value: mode }),
    mode,
    allowanceShown: fileModeAllowsDownload(mode),
    downloadIssue,
    download: fileModeAllowsDownload(mode) && !downloadIssue ? { modelId, modelIdentity: model.identity, downloadKey: modelDownloadKey(model), name: model.name || model.id, mode, downloadBytes, limitLabel: formatByteSize(downloadBytes, { exact: true }) } : null,
    allowance,
    allowanceDisabled: downloading || !!budget,
    allowanceMax, suggestedAllowance,
    limits,
    paused: !!network.paused
  };
}

/** How many self-improvement candidates wait for the person's approval (the Changes link's count). */
export const changesAwaitingReview = candidates => (candidates || []).filter(item => item?.status === 'awaiting-approval').length;

/** "Allow network answers": on or off and what it means. */
export function remoteAnswersText(state) {
  return state.remoteAnswersEnabled === true
    ? 'Answering computers can read the messages you send.'
    : 'Ask before sending to a contributor.';
}

/** The browser search switch names the extension or Wikipedia and discloses the recipient. */
export const projectBrowserSearch = (state, webSearch = null) => browserSearchSetting(state, { searchServerSet: Boolean(webSearch?.url) });

/** Web search: the switch, why it is off, its fix, who receives the query and the status line. */
export function projectWebSearch(state, search) {
  const provider = search?.available() ? knownBuiltInSearchProvider(search.state().provider) : '';
  const availability = webSearchAvailability({ url: state.url, builtInAvailable: Boolean(provider) });
  const requested = state.url || !provider || provider === state.builtInProvider ? (state.requested ?? state.enabled) : false;
  const reason = state.storageUnavailable ? 'Browser storage is unavailable.' : state.needsToken ? 'Enter the access token for this tab.' : availability.reason;
  const resolved = resolveWebSetting('webSearch', requested, { available: !reason, reason });
  return {
    requested: resolved.requested, effective: resolved.effective, enabled: resolved.effective === true,
    disabled: resolved.effective === null && !resolved.requested, reason,
    recipientKey: state.url ? JSON.stringify([state.url, state.tool || '', state.credentialId || '']) : provider, builtInProvider: provider,
    credentialId: state.credentialId ?? '',
    fix: state.needsToken ? 'Add token' : availability.fix?.label ?? null,
    disclosure: webSearchDisclosure({ ...state, enabled: resolved.effective === true }, search),
    url: state.url || '',
    tool: state.tool || '',
    tokenPlaceholder: state.hasToken ? 'Set for this tab' : '',
    status: state.status?.message || (state.enabled && !state.url ? search?.state().message || '' : '')
  };
}

const number = value => Number.isFinite(value) ? value.toLocaleString('en-US') : '—';
const price = ({ amountMinor, currency }) => `${(amountMinor / 100).toFixed(2)} ${currency}`;
const time = value => { const at = Date.parse(value); return Number.isFinite(at) ? new Date(at).toLocaleString() : ''; };
const ISSUED = { earned: 'Earned', purchased: 'Bought', community_access: 'Community Access', subsidized: 'Reward (subsidized)', donated: 'Donated' };
const ENTRY = { reserve: 'Held for an answer', charge: 'Charged for an answer', release: 'Released', refund: 'Refunded', reverse: 'Reversed' };
const CHECKOUT = { creating: 'starting', open: 'waiting for payment', awaiting_issuance: 'paid, crediting', issued: 'credited', awaiting_reversal: 'reversing',
  reversed: 'reversed', failed: 'failed', expired: 'expired' };
const entryLabel = entry => entry.type === 'issue' ? (ISSUED[entry.lots?.[0]?.provenance] || 'Issued') : (ENTRY[entry.type] || entry.type);
const signed = entry => ['issue', 'release', 'refund'].includes(entry.type) ? `+${number(entry.amount)}` : `−${number(entry.amount)}`;

const balanceText = balance => {
  if (!balance) return '';
  const parts = [`Balance: ${number(balance.available)} credits`];
  if (balance.held) parts.push(`${number(balance.held)} held for answers in progress`);
  const earned = balance.byProvenance?.earned?.available ?? 0, bought = balance.byProvenance?.purchased?.available ?? 0;
  if (earned || bought) parts.push(`earned ${number(earned)}, bought ${number(bought)}`);
  return parts.join(' · ');
};

const quoteText = (quote, limit) => {
  if (!quote) return limit ? '' : 'No spending limit is set, so answers that cost credits are not sent.';
  const head = `Last quote: up to ${number(quote.maxCharge)} credits${quote.deadline ? `, answer by ${new Date(quote.deadline).toLocaleTimeString()}` : ''}.`;
  if (quote.funding === 'community_access') return `${head} Asked for Community Access, which the pool pays.`;
  if (quote.accepted) return `${head} Accepted.`;
  return `${head} Not sent: ${limit ? `above your limit of ${number(limit)}` : 'no spending limit is set'}.`;
};

/** The credits account (account-panel.js): balance, top-ups, the last checkout, the limit, the last quote and the journal. */
export function projectCreditAccount(state) {
  const ready = state.phase === 'ready';
  return {
    ready,
    balance: ready ? balanceText(state.balance) : '',
    topUps: (state.topUps || []).map(topUp => ({ id: topUp.topUpId, label: `Top up ${price(topUp.price)}` })),
    checkout: state.checkout ? `Last top-up: ${number(state.checkout.credits)} credits, ${CHECKOUT[state.checkout.phase] || state.checkout.phase}.` : null,
    spendingLimit: state.spendingLimit ?? null,
    quote: quoteText(state.lastQuote, state.spendingLimit),
    journal: (state.journal || []).map((entry, index) => ({ id: `${index}:${entry.type}:${entry.at}`, type: entry.type,
      text: `${entryLabel(entry)} ${signed(entry)} credits · ${time(entry.at)}` })),
    status: state.phase === 'signing_in' ? 'Signing in…' : state.message || ''
  };
}

/** Email sign-in (account-sign-in.js): what shows, and the summary line. */
export function projectSignIn(state) {
  return {
    formShown: state.phase !== 'signed_in' && state.phase !== 'unavailable',
    signedIn: state.phase === 'signed_in',
    sendDisabled: state.phase === 'idle' || state.phase === 'sending',
    summary: state.phase === 'signed_in'
      ? (state.email ? `Signed in as ${state.email}.` : 'Signed in.')
      : state.phase === 'unavailable'
        ? 'Sign-in is not available on this server.'
        : 'Sign in with a one-time link sent to your email. Supabase receives your address to send it.',
    message: state.message || ''
  };
}

/** The local test sign-in's signed-in line. */
export const localSignInText = state => state.subject ? `Signed in as ${state.subject} (local test).` : '';
