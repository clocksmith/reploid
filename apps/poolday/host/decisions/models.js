/**
 * Permanent model directory, per-checkpoint pages (/models/:id), live provider status,
 * honest unknown/unqualified bounds, and local Hugging Face request/vote drafts.
 * Pure decision logic with zero DOM or markup references.
 */
import { adapterEvidence } from '../../ui/pool-home/model-adapters.js';
import { compatibleAdapters, storedHere } from '../chat-view.js';
import { writeAnswerChoice } from '../../ui/pool-home/answer-choice.js';
import { computerCountLabel, modelServingComputers } from '../../ui/components/model-select.js';

export const MODEL_REQUESTS_DRAFT_KEY = 'reploid.model-requests.draft.v1';
export const MODEL_VOTES_DRAFT_KEY = 'reploid.model-votes.draft.v1';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXECUTION_MODE_LABELS = {
  'whole-model': 'Whole model',
  partition: 'Split across peers',
  local: 'On this computer',
};

const AVAILABILITY_TONES = {
  Ready: 'ready',
  Preparing: 'pending',
  Queued: 'pending',
  Unavailable: 'unavailable',
};

function readJsonList(storage, key) {
  try {
    const parsed = JSON.parse(storage?.getItem?.(key) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeJson(storage, key, value) {
  try {
    storage?.setItem?.(key, JSON.stringify(value));
  } catch {
    /* Storage full or blocked; keep in-memory state for this tab. */
  }
}

/** Validate a Hugging Face model URL and normalize org/repo identity for deduplication. */
export function parseHuggingFaceModelUrl(raw) {
  const input = typeof raw === 'string' ? raw.trim() : '';
  if (!input) throw new Error('Enter a Hugging Face model link.');
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Enter a valid https://huggingface.co/<owner>/<model> link.');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || (host !== 'huggingface.co' && host !== 'www.huggingface.co')) {
    throw new Error('Link must start with https://huggingface.co/.');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2 || ['datasets', 'spaces', 'models', 'collections', 'papers'].includes(parts[0])) {
    throw new Error('Link must point to a Hugging Face model repository (huggingface.co/<owner>/<model>).');
  }
  const repo = `${parts[0]}/${parts[1]}`;
  return {
    url: `https://huggingface.co/${parts.slice(0, 2).join('/')}`,
    repo,
    repoKey: repo.toLowerCase(),
  };
}

function modelAvailability(model) {
  const net = model.networkAvailability || model.availability;
  if (net === 'ready' || model.localReady) return 'Ready';
  if (net === 'busy') return 'Queued';
  if (net === 'loading' || net === 'preparing') return 'Preparing';
  if (storedHere(model)) return 'Ready';
  return 'Unavailable';
}

function formatExecutionModes(model) {
  const modes = Array.isArray(model.executionModes) && model.executionModes.length
    ? model.executionModes : ['whole-model'];
  return modes.map((mode) => EXECUTION_MODE_LABELS[mode] || mode).join(', ');
}

function formatDeclaredContext(contextLength) {
  if (!Number.isSafeInteger(contextLength) || contextLength <= 0) return 'Unknown';
  return `${contextLength.toLocaleString()} tokens (declared catalog value; not a qualified envelope)`;
}

function matchingPeers(model, peers = []) {
  return peers.filter(
    (peer) => peer?.model === model.id && (!model.identity || peer.modelIdentity === model.identity),
  );
}

function collectFriendlyPeerNames(peers) {
  const names = [];
  const seen = new Set();
  for (const peer of peers) {
    const label = String(peer.name || peer.label || '').trim();
    if (!label || label === peer.peerId || UUID_PATTERN.test(label) || seen.has(label)) continue;
    seen.add(label);
    names.push(label);
  }
  return names;
}

function collectProviders(model, peers = []) {
  const matched = matchingPeers(model, peers);
  const rawIds = Array.isArray(model.providerIds) ? model.providerIds.filter((id) => typeof id === 'string' && id) : [];
  const peerIds = matched.map((peer) => peer.peerId).filter((id) => typeof id === 'string' && id);
  const providerCount = Math.max(modelServingComputers(model), new Set([...rawIds, ...peerIds]).size);
  return {
    providerCount,
    providers: collectFriendlyPeerNames(matched),
    providerLabel: providerCount > 0 ? `${computerCountLabel(providerCount)} ready` : 'None ready right now',
  };
}

function resolveAskTarget(chatModels, modelId, adapterId) {
  const rawModel = baseCatalogModels(chatModels).find((m) => m.id === modelId);
  if (!rawModel) return null;
  if (!adapterId) return rawModel;
  const variant = chatModels.find(
    (m) => m.id === modelId && !m.partition && m.adapters?.some((a) => a.id === adapterId),
  );
  if (variant) return variant;
  const adapter = compatibleAdapters(rawModel).find((a) => a.id === adapterId);
  if (!adapter) return rawModel;
  return {
    ...rawModel,
    selectionId: `${rawModel.id}/${adapter.id}`,
    name: adapter.name || rawModel.name,
    adapters: [adapter],
  };
}

function projectAdapterRow(adapter, chatState) {
  const evidence = adapterEvidence(chatState, adapter);
  return {
    id: adapter.id,
    name: adapter.name || adapter.id,
    identity: adapter.identity || 'Not recorded',
    purpose: adapter.purpose?.statement || 'No stated purpose',
    evaluationLabel: evidence.text,
    hasReceipt: evidence.status === 'passed',
  };
}

function baseCatalogModels(models = []) {
  const seen = new Set();
  const base = [];
  for (const model of models) {
    if (!model?.id || model.partition || (model.adapters?.length ?? 0) > 0) continue;
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    base.push(model);
  }
  return base;
}

function projectModelEntry(model, peers, votesSet, chatState) {
  const availability = modelAvailability(model);
  const { providerCount, providers, providerLabel } = collectProviders(model, peers);
  const localCached = storedHere(model);
  return {
    id: model.id,
    name: model.name || model.id,
    family: model.family || 'Other',
    identity: model.identity || 'Unidentified',
    quantization: model.quantization || 'Unspecified',
    size: model.size || 'Size not reported',
    runtime: model.provider === 'doppler' ? 'Doppler' : (model.provider || 'Doppler'),
    executionModes: formatExecutionModes(model),
    declaredContext: formatDeclaredContext(model.contextLength),
    availability,
    tone: AVAILABILITY_TONES[availability] || 'neutral',
    providerCount,
    providers,
    providerLabel,
    localCached,
    expectedLatency: 'Unknown (not measured on this route)',
    qualityEvidence: 'Unqualified (no frozen held-out quality receipt linked)',
    disclosure: 'Plaintext route: the answering computer can read your prompt and answer. Shown again before Send.',
    adapters: compatibleAdapters(model).map(adapter => projectAdapterRow(adapter, chatState)),
    voteKey: `model:${model.id}`,
    voted: votesSet.has(`model:${model.id}`),
    href: `/models/${encodeURIComponent(model.id)}`,
  };
}

/** Project the live catalog, per-model page selection, and local request/vote drafts. */
export function projectModelDirectory(chatState = {}, { selectedId = null, requests = [], votes = [] } = {}) {
  const votesSet = new Set(Array.isArray(votes) ? votes : []);
  const peers = Array.isArray(chatState.peers) ? chatState.peers : [];
  const models = baseCatalogModels(chatState.models || []).map((model) => projectModelEntry(model, peers, votesSet, chatState));
  const selected = selectedId ? (models.find((entry) => entry.id === selectedId) ?? null) : null;
  const notFoundId = selectedId && !selected ? selectedId : null;
  const projectedRequests = (Array.isArray(requests) ? requests : []).map((req) => ({
    ...req,
    voteKey: `request:${req.repoKey}`,
    voted: votesSet.has(`request:${req.repoKey}`),
    sharedDemand: false,
  }));
  return {
    models,
    selected,
    notFoundId,
    requests: projectedRequests,
  };
}

function validateDraftInput(draft = {}) {
  const parsed = parseHuggingFaceModelUrl(draft.url);
  const task = typeof draft.task === 'string' ? draft.task.trim() : '';
  const alternative = typeof draft.alternative === 'string' ? draft.alternative.trim() : '';
  const acceptableWait = typeof draft.acceptableWait === 'string' ? draft.acceptableWait.trim() : '';
  const willingness = ['serve', 'pay', 'either', 'free-only'].includes(draft.willingness) ? draft.willingness : 'either';
  if (!task) throw new Error('Describe the recurring task this model is needed for.');
  return {
    ...parsed,
    task,
    alternative: alternative || 'Not specified',
    acceptableWait: acceptableWait || 'Not specified',
    willingness,
    createdAt: new Date().toISOString(),
  };
}

/** Host controller managing the permanent /models directory and local request/vote drafts. */
export function createModelsController(host, {
  storage = null,
  initialSlug = null,
  onNavigateModel = () => {},
  onOpenChat = () => {},
  onOpenComputers = () => {},
} = {}) {
  const listeners = new Set();
  let selectedId = initialSlug || null;
  let requests = readJsonList(storage, MODEL_REQUESTS_DRAFT_KEY);
  let votes = new Set(readJsonList(storage, MODEL_VOTES_DRAFT_KEY).filter((item) => typeof item === 'string'));
  let formError = '';
  let snapshot = null;

  const project = () => ({
    ...projectModelDirectory(host?.chat?.getState?.() || {}, { selectedId, requests, votes: [...votes] }),
    formError,
  });
  const notify = () => {
    snapshot = project();
    for (const listener of listeners) listener();
  };
  const unsubscribe = host?.chat?.subscribe?.(() => notify()) ?? (() => {});
  snapshot = project();

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      unsubscribe();
      listeners.clear();
    },
    syncSlug(slug) {
      const next = slug || null;
      if (next === selectedId) return;
      selectedId = next;
      formError = '';
      notify();
    },
    selectModel(slug) {
      const next = slug || null;
      if (next !== selectedId) {
        selectedId = next;
        formError = '';
        notify();
      }
      onNavigateModel(next);
    },
    askModel(modelId, adapterId = null) {
      const chatState = host?.chat?.getState?.() || {};
      const targetModel = resolveAskTarget(chatState.models || [], modelId, adapterId);
      if (!targetModel) return;
      const route = targetModel.networkAvailability === 'ready' || !storedHere(targetModel) ? 'contributors' : 'device';
      writeAnswerChoice(storage, targetModel, route, true);
      onOpenChat();
    },
    shareModel() {
      onOpenComputers();
    },
    toggleVote(voteKey) {
      if (typeof voteKey !== 'string' || !voteKey) return;
      if (votes.has(voteKey)) votes.delete(voteKey);
      else votes.add(voteKey);
      writeJson(storage, MODEL_VOTES_DRAFT_KEY, [...votes]);
      notify();
    },
    submitRequest(draft) {
      try {
        const record = validateDraftInput(draft);
        const existingIndex = requests.findIndex((item) => item.repoKey === record.repoKey);
        requests = existingIndex >= 0
          ? requests.map((item, idx) => (idx === existingIndex ? record : item))
          : [record, ...requests];
        votes.add(`request:${record.repoKey}`);
        writeJson(storage, MODEL_REQUESTS_DRAFT_KEY, requests);
        writeJson(storage, MODEL_VOTES_DRAFT_KEY, [...votes]);
        formError = '';
        notify();
        return { ok: true, request: record };
      } catch (error) {
        formError = error?.message || String(error);
        notify();
        return { ok: false, error: formError };
      }
    },
    removeRequest(repoKey) {
      requests = requests.filter((item) => item.repoKey !== repoKey);
      votes.delete(`request:${repoKey}`);
      writeJson(storage, MODEL_REQUESTS_DRAFT_KEY, requests);
      writeJson(storage, MODEL_VOTES_DRAFT_KEY, [...votes]);
      notify();
    },
  };
}
