/**
 * @fileoverview Unified X / Zero boot shell over the Poolday design system.
 * Defaults to the Reploid network while preserving saved user configs and optional API-key overrides.
 */

import { buildZeroProxyConfig, getProxyHealthEndpoint, getProxyChatEndpoint } from '../../config/zero-inference.js';
import { INPUT_GROUP_CLASS, shouldSubmitComposer, toneClass } from '../../../shared/ui/poolday-control-contract.js';
import { createRunReplayPanel } from '../zero/replay-panel.js';
import { getLabUpgradeLevel, LAB_UPGRADE_LEVELS, LAB_UPGRADE_STORAGE_KEY } from '../../config/lab-upgrades.js';
import { normalizeVfsProgress, getCurrentFullSeedProgress, createVfsProgressBinding } from '../components/vfs-progress.js';
import {
  DEFAULT_ZERO_GOAL,
  formatGoalPacket,
  getRandomZeroGoal,
  normalizeZeroGoal
} from '../../config/zero-goals.js';
import {
  DEFAULT_DOPPLER_MODEL_ID,
  LOCAL_DOPPLER_MODELS,
  buildLocalDopplerModelConfig,
  getLocalDopplerModel
} from '../../../shared/config/doppler-local-models.js';
import {
  getBootSeedProfile,
  getBootSourceManifest,
  getOptionalBootSource,
  pickBootSeedFiles
} from '../../config/boot-seed.js';
import {
  loadVfsManifest,
  seedVfsFromManifest,
  writeVfsFile,
  readVfsFile,
  deleteVfsFile,
  listVfsKeys
} from '../../boot-helpers/vfs-bootstrap.js';
import {
  getCurrentReploidSessionStorage as getReploidSessionStorage,
  getCurrentReploidStorage as getReploidStorage
} from '../../../shared/instance.js';
import { MAX_CYCLE_INTERVAL_SECONDS, normalizeCycleIntervalSeconds } from '../../core/agent-loop-policies.js';
import {
  REPLOID_NETWORK_MODELS,
  buildDefaultReploidNetworkModelConfig,
  describeInferenceAudience
} from '../../providers/reploid-mesh.js';
import { resolveSwarmJoin } from '../../../shared/capabilities/communication/swarm-join-policy.js';
import swarmBootstrapPolicy from '../../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { mapReadinessState } from '../../../shared/ui/poolday-primitives.js';

const { setVfsProgress, attachVfsProgressListener } = createVfsProgressBinding((progress) => setState({ vfsProgress: progress }));

const VERIFY_STATE = Object.freeze({
  UNVERIFIED: 'unverified',
  TESTING: 'testing',
  VERIFIED: 'verified',
  FAILED: 'failed'
});
const PROBE_TIMEOUT_MS = 3000;
const DIRECT_DEFAULT_MODELS = Object.freeze({
  openai: 'gpt-4o-mini',
  gemini: 'gemini-3.5-flash',
  anthropic: 'claude-3-5-sonnet-latest',
  other: ''
});

let container = null;
let listenersAttached = false;
let renderScheduled = false;

let state = null;
let replayPanel = null;
const pauseRecordings = () => replayPanel?.pause();

const escapeText = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const getStoredGoal = () => {
  const storage = getReploidStorage();
  const stored = String(storage.getItem('REPLOID_GOAL') || '').trim();
  const normalized = normalizeZeroGoal(stored);
  if (stored && normalized !== stored) {
    storage.setItem('REPLOID_GOAL', normalized);
  }
  return normalized;
};

const getStoredCycleIntervalSeconds = () =>
  normalizeCycleIntervalSeconds(getReploidStorage().getItem('REPLOID_CYCLE_INTERVAL_SECONDS'));

const withProxyState = (current = {}) => ({
  ...buildZeroProxyConfig(current),
  verifyState: current.verifyState || VERIFY_STATE.UNVERIFIED,
  verifyError: current.verifyError || null,
  modelVerifyState: current.modelVerifyState || VERIFY_STATE.UNVERIFIED,
  modelVerifyError: current.modelVerifyError || null
});

const getMode = () => (window.getReploidMode?.() === 'x' ? 'x' : 'zero');
const getModeLabel = () => (getMode() === 'x' ? 'X' : 'Zero');
const externalAvailable = () => getMode() === 'x' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const readSavedPrimaryModel = () => {
  try {
    const parsed = JSON.parse(getReploidStorage().getItem('SELECTED_MODELS') || '[]');
    return Array.isArray(parsed) && parsed.length > 0 && parsed[0] && typeof parsed[0] === 'object'
      ? parsed[0]
      : null;
  } catch {
    return null;
  }
};

const hasStoredDirectApiKey = (provider) => {
  const upper = String(provider || '').trim().toUpperCase();
  if (!upper) return false;
  const sessionStore = getReploidSessionStorage();
  const localStore = getReploidStorage();
  return !!(
    sessionStore.getItem(`REPLOID_KEY_${upper}`)
    || localStore.getItem(`REPLOID_KEY_${upper}`)
    || localStore.getItem(`${upper}_API_KEY`)
  );
};

const isMeshOptedOut = () => {
  try {
    const join = resolveSwarmJoin({
      location: globalThis.location,
      storage: getReploidStorage(),
      policy: swarmBootstrapPolicy
    });
    return join.autoConnect === false;
  } catch {
    return false;
  }
};

const resolveInitialConnection = () => {
  const saved = readSavedPrimaryModel();
  if (!saved) {
    return {
      connectionType: 'reploid',
      savedLegacyType: null,
      reploidModel: 'auto',
      directConfig: {
        provider: 'openai',
        model: DIRECT_DEFAULT_MODELS.openai,
        apiKey: '',
        baseUrl: '',
        hasSavedKey: hasStoredDirectApiKey('openai')
      },
      proxyConfig: withProxyState(),
      dopplerConfig: {
        model: DEFAULT_DOPPLER_MODEL_ID,
        verifyState: VERIFY_STATE.UNVERIFIED
      }
    };
  }

  if (saved.provider === 'reploid' || saved.hostType === 'reploid-mesh') {
    const matched = REPLOID_NETWORK_MODELS.find((item) => item.id === saved.id);
    const reploidModel = !saved.autoModel && matched ? matched.id : 'auto';
    return {
      connectionType: 'reploid',
      savedLegacyType: null,
      reploidModel,
      directConfig: {
        provider: 'openai',
        model: DIRECT_DEFAULT_MODELS.openai,
        apiKey: '',
        baseUrl: '',
        hasSavedKey: hasStoredDirectApiKey('openai')
      },
      proxyConfig: withProxyState(),
      dopplerConfig: {
        model: DEFAULT_DOPPLER_MODEL_ID,
        verifyState: VERIFY_STATE.UNVERIFIED
      }
    };
  }

  if (saved.hostType === 'browser-cloud') {
    const provider = String(saved.provider || 'openai').toLowerCase();
    return {
      connectionType: 'direct',
      savedLegacyType: null,
      reploidModel: 'auto',
      directConfig: {
        provider,
        model: saved.id || DIRECT_DEFAULT_MODELS[provider] || '',
        apiKey: '',
        baseUrl: saved.baseUrl || '',
        hasSavedKey: hasStoredDirectApiKey(provider) || !!saved.apiKey
      },
      proxyConfig: withProxyState(),
      dopplerConfig: {
        model: DEFAULT_DOPPLER_MODEL_ID,
        verifyState: VERIFY_STATE.UNVERIFIED
      }
    };
  }

  if (saved.provider === 'external' && externalAvailable()) {
    return {
      connectionType: 'external',
      savedLegacyType: 'external',
      reploidModel: 'auto',
      directConfig: {
        provider: 'openai',
        model: DIRECT_DEFAULT_MODELS.openai,
        apiKey: '',
        baseUrl: '',
        hasSavedKey: hasStoredDirectApiKey('openai')
      },
      proxyConfig: withProxyState(),
      dopplerConfig: {
        model: DEFAULT_DOPPLER_MODEL_ID,
        verifyState: VERIFY_STATE.UNVERIFIED
      }
    };
  }

  if (saved.provider === 'doppler' || saved.queryMethod === 'browser') {
    return {
      connectionType: 'browser',
      savedLegacyType: 'browser',
      reploidModel: 'auto',
      directConfig: {
        provider: 'openai',
        model: DIRECT_DEFAULT_MODELS.openai,
        apiKey: '',
        baseUrl: '',
        hasSavedKey: hasStoredDirectApiKey('openai')
      },
      proxyConfig: withProxyState(),
      dopplerConfig: {
        model: saved.id || DEFAULT_DOPPLER_MODEL_ID,
        verifyState: VERIFY_STATE.UNVERIFIED
      }
    };
  }

  if (saved.hostType === 'proxy-cloud' || saved.proxyUrl || saved.endpoint) {
    return {
      connectionType: 'proxy',
      savedLegacyType: 'proxy',
      reploidModel: 'auto',
      directConfig: {
        provider: 'openai',
        model: DIRECT_DEFAULT_MODELS.openai,
        apiKey: '',
        baseUrl: '',
        hasSavedKey: hasStoredDirectApiKey('openai')
      },
      proxyConfig: withProxyState({
        url: saved.proxyUrl || saved.endpoint,
        endpoint: saved.endpoint || saved.proxyUrl,
        serverType: saved.serverType,
        provider: saved.provider,
        model: saved.id || saved.name,
        agentThrottle: saved.agentThrottle
      }),
      dopplerConfig: {
        model: DEFAULT_DOPPLER_MODEL_ID,
        verifyState: VERIFY_STATE.UNVERIFIED
      }
    };
  }

  return {
    connectionType: 'reploid',
    savedLegacyType: null,
    reploidModel: 'auto',
    directConfig: {
      provider: 'openai',
      model: DIRECT_DEFAULT_MODELS.openai,
      apiKey: '',
      baseUrl: '',
      hasSavedKey: hasStoredDirectApiKey('openai')
    },
    proxyConfig: withProxyState(),
    dopplerConfig: {
      model: DEFAULT_DOPPLER_MODEL_ID,
      verifyState: VERIFY_STATE.UNVERIFIED
    }
  };
};

const createInitialState = () => {
  const initial = resolveInitialConnection();
  return {
    connectionType: initial.connectionType,
    savedLegacyType: initial.savedLegacyType,
    reploidModel: initial.reploidModel,
    directConfig: initial.directConfig,
    meshOptedOut: isMeshOptedOut(),
    externalReady: false,
    upgradeLevel: getLabUpgradeLevel(getMode()),
    detection: {
      webgpu: { supported: false, checked: false }
    },
    proxyConfig: initial.proxyConfig,
    dopplerConfig: initial.dopplerConfig,
    goal: getStoredGoal(),
    goalGenerator: { status: 'idle', error: null },
    cycleIntervalSeconds: getStoredCycleIntervalSeconds(),
    isAwakening: false,
    error: null,
    vfsProgress: getCurrentFullSeedProgress()
  };
};

const setState = (updates, { render = true } = {}) => {
  state = {
    ...state,
    ...updates
  };
  if (render) scheduleRender();
};

const setProxyConfig = (updates, options = {}) => {
  setState({
    proxyConfig: {
      ...state.proxyConfig,
      ...updates
    }
  }, options);
};

const setDopplerConfig = (updates, options = {}) => {
  setState({
    dopplerConfig: {
      ...state.dopplerConfig,
      ...updates
    }
  }, options);
};

const setDirectConfig = (updates, options = {}) => {
  setState({
    directConfig: {
      ...state.directConfig,
      ...updates
    }
  }, options);
};

const canAwaken = () => {
  if (state.connectionType === 'reploid') return !state.meshOptedOut;
  if (state.connectionType === 'direct') {
    const { provider, model, apiKey, baseUrl, hasSavedKey } = state.directConfig;
    const hasKey = !!(String(apiKey || '').trim() || hasSavedKey);
    const hasModel = !!String(model || '').trim();
    const hasBaseUrl = provider !== 'other' || !!String(baseUrl || '').trim();
    return hasKey && hasModel && hasBaseUrl;
  }
  if (state.connectionType === 'external') return externalAvailable() && state.externalReady;
  if (state.connectionType === 'proxy') {
    return !!(state.proxyConfig.url && state.proxyConfig.model);
  }
  if (state.connectionType === 'browser') {
    return !!getLocalDopplerModel(state.dopplerConfig.model);
  }
  return false;
};

const getActiveConnectionBadge = () => {
  if (state.connectionType === 'reploid') {
    const modelLabel = state.reploidModel === 'auto' ? 'Auto model' : state.reploidModel;
    return `Reploid network · ${modelLabel}`;
  }
  if (state.connectionType === 'direct') {
    return `${state.directConfig.provider} override · ${state.directConfig.model || 'Unset model'}`;
  }
  if (state.connectionType === 'external') return 'Connected agent';
  if (state.connectionType === 'browser') return `Saved local Doppler · ${state.dopplerConfig.model}`;
  return `Saved server proxy · ${state.proxyConfig.model}`;
};

const getActiveAudienceText = () => describeInferenceAudience(state.connectionType, {
  provider: state.connectionType === 'direct' ? state.directConfig.provider : state.connectionType,
  hostType: state.connectionType === 'direct' ? 'browser-cloud' : undefined
});

const renderAwakenButton = () => {
  const ready = canAwaken();
  const hasGoal = !!String(state.goal || '').trim();
  return `
    <button class="btn btn-lg btn-primary pool-button goal-action-button${state.isAwakening ? ' loading' : ''}"
            data-action="awaken"
            id="awaken-btn"
            ${state.isAwakening || !hasGoal || !ready ? 'disabled' : ''}
            aria-busy="${state.isAwakening ? 'true' : 'false'}">
      ${state.isAwakening ? 'Awakening...' : 'Awaken'}
    </button>
  `;
};

const getConnectionReadiness = () => {
  if (state.error) return mapReadinessState('error');
  if (state.isAwakening) return mapReadinessState('loading', 'connecting');
  if (state.connectionType === 'reploid' && state.meshOptedOut) {
    return mapReadinessState('idle', 'opted-out');
  }
  if (!canAwaken()) return mapReadinessState('idle', 'unavailable');
  return mapReadinessState('idle', 'ready');
};

const renderReploidNetworkPanel = () => {
  const readiness = getConnectionReadiness();
  const dotClasses = [
    'pool-dot',
    readiness.availability === 'unavailable' ? 'pool-dot-open' : '',
    readiness.availability === 'waiting' ? 'pool-dot-pulse' : '',
    readiness.phase ? `pool-dot-phase-${readiness.phase}` : ''
  ].filter(Boolean).join(' ');
  return `
  <div class="pool-stack pool-gap-sm" data-zero-reploid-network>
    <div class="pool-row pool-row-between">
      <span class="pool-row pool-gap-xs">
        <span class="${dotClasses}" data-availability="${readiness.availability}" aria-hidden="true"></span>
        <span class="pool-badge ${toneClass(readiness.tone)}" data-zero-connection>${escapeText(getActiveConnectionBadge())}</span>
      </span>
      <span class="pool-caption pool-muted">Default connection</span>
    </div>
    <p class="pool-caption pool-muted">Other computers answer. This one never answers for others.</p>
    <p class="zero-audience pool-caption pool-muted">${escapeText(getActiveAudienceText())}</p>
    ${state.meshOptedOut ? `
      <div role="alert" data-zero-mesh-opted-out>
        <div class="pool-well pool-row pool-row-between pool-gap-sm">
          <p class="pool-small pool-tone-unavailable">
            The Reploid mesh is turned off in this browser. Your saved opt-out is preserved; re-enable the network or use an Advanced API key override below.
          </p>
        </div>
      </div>
    ` : ''}
    <div class="pool-stack pool-gap-xs">
      <label class="pool-small" for="reploid-model-select">Model preference</label>
      <select id="reploid-model-select" class="pool-input">
        <option value="auto" ${state.reploidModel === 'auto' ? 'selected' : ''}>Auto (best ready model on Reploid network)</option>
        ${REPLOID_NETWORK_MODELS.map((model) => `
          <option value="${escapeText(model.id)}" ${state.reploidModel === model.id ? 'selected' : ''}>${escapeText(model.id)}</option>
        `).join('')}
      </select>
    </div>
  </div>
`;
};

const renderSavedLegacyPanel = () => {
  if (state.connectionType === 'proxy') {
    const proxy = state.proxyConfig;
    return `
      <div class="wizard-step wizard-proxy-config pool-well pool-stack pool-gap-sm">
        <div class="pool-row pool-row-between">
          <h3 class="pool-subheading">Saved server proxy</h3>
          <button class="pool-button" type="button" data-action="choose-reploid">Use Reploid network</button>
        </div>
        <p class="zero-audience pool-caption pool-muted">${escapeText(getActiveAudienceText())}</p>
        <div class="pool-stack pool-gap-xs">
          <label class="pool-caption pool-muted" for="proxy-url">Server URL</label>
          <div class="pool-row pool-gap-sm">
            <input type="text" id="proxy-url" class="pool-input pool-grow" placeholder="/zero/gemini" value="${escapeText(proxy.url || '')}" />
            <button class="pool-button" type="button" data-action="test-proxy">
              ${proxy.verifyState === VERIFY_STATE.TESTING ? 'Testing...' : 'Test'}
            </button>
          </div>
          ${proxy.verifyState === VERIFY_STATE.VERIFIED ? '<span class="pool-caption">Server proxy connected</span>' : ''}
          ${proxy.verifyState === VERIFY_STATE.FAILED ? `<span class="pool-caption" role="alert">${escapeText(proxy.verifyError || 'Connection failed')}</span>` : ''}
        </div>
        <div class="pool-stack pool-gap-xs">
          <label class="pool-caption pool-muted" for="proxy-model">Model</label>
          <input type="text" id="proxy-model" class="pool-input" value="${escapeText(proxy.model || '')}" />
          <span class="pool-caption pool-muted">${escapeText(proxy.provider)} through your proxy</span>
        </div>
      </div>
    `;
  }
  if (state.connectionType === 'browser') {
    return `
      <div class="wizard-step wizard-doppler-config pool-well pool-stack pool-gap-sm">
        <div class="pool-row pool-row-between">
          <h3 class="pool-subheading">Saved local Doppler</h3>
          <button class="pool-button" type="button" data-action="choose-reploid">Use Reploid network</button>
        </div>
        <p class="zero-audience pool-caption pool-muted">${escapeText(getActiveAudienceText())}</p>
        <div class="pool-stack pool-gap-xs">
          ${LOCAL_DOPPLER_MODELS.map((model) => {
            const selected = state.dopplerConfig.model === model.id;
            return `
              <button class="pool-button ${selected ? 'btn-primary' : ''}"
                      type="button"
                      data-action="select-doppler-model"
                      data-model="${escapeText(model.id)}"
                      aria-pressed="${selected ? 'true' : 'false'}">
                ${escapeText(model.name)} (${escapeText(model.size)})
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }
  if (state.connectionType === 'external') {
    return `
      <div class="pool-well pool-stack pool-gap-sm">
        <div class="pool-row pool-row-between">
          <h3 class="pool-subheading">Connected agent</h3>
          <button class="pool-button" type="button" data-action="choose-reploid">Use Reploid network</button>
        </div>
        <p class="zero-audience pool-caption pool-muted">${escapeText(getActiveAudienceText())}</p>
        <p class="pool-caption pool-muted">${state.externalReady ? 'Local mailbox ready. Approval controls still apply.' : 'Checking local mailbox. Start it with REPLOID_EXTERNAL_BRAIN=true.'}</p>
      </div>
    `;
  }
  return '';
};

const renderAdvancedOverride = () => {
  const { provider, model, apiKey, baseUrl, hasSavedKey } = state.directConfig;
  const isDirect = state.connectionType === 'direct';
  const placeholder = DIRECT_DEFAULT_MODELS[provider] || 'model-id';
  return `
    <details class="pool-disclosure zero-advanced" data-zero-advanced ${isDirect ? 'open' : ''}>
      <summary>Advanced: Custom API key override</summary>
      <div class="pool-stack pool-gap-sm">
        <p class="pool-caption pool-muted">
          Reploid network is used by default. Use an API key only if you want this browser session to call your own provider directly. Keys stay in session storage and are never written into saved models or exports.
        </p>
        ${isDirect ? `<p class="zero-audience pool-caption pool-muted">${escapeText(getActiveAudienceText())}</p>` : ''}
        <div class="pool-stack pool-gap-xs">
          <label class="pool-caption pool-muted" for="direct-provider">Provider</label>
          <select id="direct-provider" class="pool-input">
            <option value="openai" ${provider === 'openai' ? 'selected' : ''}>OpenAI</option>
            <option value="gemini" ${provider === 'gemini' ? 'selected' : ''}>Gemini</option>
            <option value="anthropic" ${provider === 'anthropic' ? 'selected' : ''}>Anthropic</option>
            <option value="other" ${provider === 'other' ? 'selected' : ''}>Custom OpenAI-compatible</option>
          </select>
        </div>
        <div class="pool-stack pool-gap-xs">
          <label class="pool-caption pool-muted" for="direct-model">Model</label>
          <input type="text" id="direct-model" class="pool-input" placeholder="${escapeText(placeholder)}" value="${escapeText(model || '')}" />
        </div>
        <div class="pool-stack pool-gap-xs">
          <label class="pool-caption pool-muted" for="direct-key">API key</label>
          <input type="password" id="direct-key" class="pool-input" autocomplete="off"
                 placeholder="${hasSavedKey ? 'Saved API key active (enter to replace)' : 'Enter API key for this session'}"
                 value="${escapeText(apiKey || '')}" />
        </div>
        <div class="pool-stack pool-gap-xs">
          <label class="pool-caption pool-muted" for="direct-base-url">Base URL (optional)</label>
          <input type="url" id="direct-base-url" class="pool-input"
                 placeholder="Optional endpoint (required for Custom)"
                 value="${escapeText(baseUrl || '')}" />
        </div>
        <div class="pool-row pool-gap-sm">
          <button class="pool-button btn-primary" type="button" data-action="apply-direct-override">Use API key</button>
          <button class="pool-button" type="button" data-action="choose-reploid" ${state.connectionType === 'reploid' ? 'disabled' : ''}>Use Reploid network</button>
          ${externalAvailable() && state.connectionType !== 'external' ? '<button class="pool-button" type="button" data-action="choose-external">Connected agent</button>' : ''}
        </div>
      </div>
    </details>
  `;
};

const renderConnectionSection = () => `
  <section class="wizard-step wizard-home-provider pool-card pool-stack pool-gap-md">
    <div class="pool-row pool-row-between">
      <div class="pool-stack pool-gap-xs">
        <h1 class="pool-title">${escapeText(getModeLabel())}</h1>
        <p class="pool-caption pool-muted">Same Reploid network model connection across Poolday, Zero, and X.</p>
      </div>
      <span class="pool-badge" data-zero-active-connection>${escapeText(getActiveConnectionBadge())}</span>
    </div>
    ${state.connectionType === 'reploid' ? renderReploidNetworkPanel() : renderSavedLegacyPanel()}
    ${renderAdvancedOverride()}
  </section>
`;

const renderGoalStep = () => {
  const ready = canAwaken();
  const generating = state.goalGenerator.status === 'generating';
  return `
    <section class="wizard-step wizard-goal pool-card pool-stack pool-gap-md">
      <div class="pool-row pool-row-between">
        <label class="pool-heading" for="goal-input">What should ${escapeText(getModeLabel())} build?</label>
        <button class="pool-button" type="button" data-action="shuffle-goal">Shuffle</button>
      </div>
      <div class="${INPUT_GROUP_CLASS}" data-activity="${state.isAwakening ? 'executing' : 'idle'}">
        <textarea id="goal-input"
                  class="goal-input pool-bare pool-body"
                  rows="4"
                  spellcheck="true"
                  placeholder="${escapeText(DEFAULT_ZERO_GOAL)}">${escapeText(state.goal)}</textarea>
      </div>
      ${state.goalGenerator.error ? `<span class="pool-caption" role="alert">${escapeText(state.goalGenerator.error)}</span>` : ''}
      <div class="pool-columns zero-objective-settings">
        <div class="pool-stack pool-gap-xs zero-cycle-setting">
          <label class="pool-caption pool-muted" for="cycle-interval-seconds">Cycle interval (s)</label>
          <input type="number"
                 id="cycle-interval-seconds"
                 class="pool-input"
                 min="0"
                 max="${MAX_CYCLE_INTERVAL_SECONDS}"
                 step="0.1"
                 value="${escapeText(state.cycleIntervalSeconds)}" />
        </div>
        ${getMode() === 'x' ? `
          <div class="pool-stack pool-gap-xs zero-upgrade-setting">
            <label class="pool-caption pool-muted" for="zero-upgrade-level">Optional upgrades</label>
            <select id="zero-upgrade-level" class="pool-input">
              ${LAB_UPGRADE_LEVELS.map((level) => `<option value="${level}">${level === 'spark' ? 'None: Zero core' : level}</option>`).join('')}
            </select>
            <span class="pool-caption pool-muted">Only the selected source closure is installed on Awaken. Existing work is kept.</span>
          </div>
        ` : ''}
      </div>
      <div class="pool-row pool-row-between">
        <span class="pool-caption pool-muted">${escapeText(getActiveAudienceText())}</span>
        ${ready ? renderAwakenButton() : '<button class="pool-button btn-primary" type="button" id="awaken-btn" disabled>Awaken</button>'}
      </div>
      ${generating ? '<span class="pool-caption pool-muted">Generating...</span>' : ''}
    </section>
  `;
};

const renderVfsProgress = () => {
  const progress = normalizeVfsProgress(state.vfsProgress || getCurrentFullSeedProgress());
  if (!progress) return '';
  const shouldShow = state.isAwakening || (progress.scope === 'full' && progress.phase !== 'done');
  if (!shouldShow) return '';
  const label = progress.label || 'Preparing VFS.';
  const detail = progress.total > 0
    ? `${progress.current}/${progress.total} files`
    : 'Preparing files';
  return `
    <div class="vfs-hydration-status pool-well pool-stack pool-gap-xs" aria-live="polite">
      <div class="pool-row pool-row-between">
        <span class="pool-row pool-gap-xs">
          <span class="pool-spinner-host" role="status">
            <span class="pool-spinner" aria-hidden="true"></span>
            <span class="pool-visually-hidden">Preparing files</span>
          </span>
          <span class="pool-label pool-muted">VFS</span>
        </span>
        <span class="pool-caption pool-muted">${escapeText(detail)}</span>
      </div>
      <progress class="pool-progress pool-progress-line" aria-label="VFS hydration progress" value="${progress.percent}" max="100"></progress>
      <p class="pool-status-line pool-muted" role="status">${escapeText(label)}</p>
    </div>
  `;
};

const renderError = () => {
  if (!state.error) return '';
  const retryAllowed = canAwaken() && Boolean(String(state.goal || '').trim()) && !state.isAwakening;
  return `
    <div class="wizard-step pool-notice" role="alert" data-zero-home-error>
      <div class="pool-well pool-row pool-row-between pool-gap-sm">
        <div class="pool-stack pool-gap-xs">
          <h2 class="pool-subheading">Boot preparation failed</h2>
          <p class="pool-small pool-tone-error">${escapeText(state.error)}</p>
        </div>
        ${retryAllowed ? '<button class="pool-button btn-ghost" type="button" data-action="awaken" data-zero-retry>Retry</button>' : ''}
      </div>
    </div>
  `;
};

function render() {
  if (!container || !state) return;

  const activeEl = document.activeElement;
  const focusId = activeEl?.id || null;
  const focusSelStart = activeEl?.selectionStart;
  const focusSelEnd = activeEl?.selectionEnd;
  const scrollTop = container.scrollTop;
  const recordings = container.querySelector('[data-boot-recordings]');

  let html = '<div class="pool-home wizard-sections wizard-sections-home zero-boot-home">';
  html += '<div class="zero-home-column pool-conversation"><div class="pool-conversation-composer pool-stack pool-gap-lg">';
  html += renderConnectionSection();
  html += renderGoalStep();
  html += renderVfsProgress();
  html += renderError();
  html += '<details class="wizard-step zero-inspect pool-disclosure" data-boot-recordings><summary>Recordings</summary><div class="zero-inspect-content" data-boot-replay-panel></div></details>';
  html += '</div></div></div>';

  container.innerHTML = html;
  const upgrade = container.querySelector('#zero-upgrade-level');
  if (upgrade) upgrade.value = state.upgradeLevel;
  if (recordings) container.querySelector('[data-boot-recordings]').replaceWith(recordings);
  else replayPanel.mount(container.querySelector('[data-boot-replay-panel]'));
  container.scrollTop = scrollTop;
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      if (typeof focusSelStart === 'number' && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(focusSelStart, focusSelEnd);
        } catch (error) {
          console.debug('[ZeroHome] Failed to restore selection:', error?.message || error);
        }
      }
    }
  }

  if (!listenersAttached) {
    attachEventListeners();
    listenersAttached = true;
  }
}

function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  const requestFrame = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame
    : (callback) => setTimeout(callback, 0);
  requestFrame(() => {
    renderScheduled = false;
    render();
  });
}

const saveZeroConfig = () => {
  const storage = getReploidStorage();
  const sessionStore = getReploidSessionStorage();
  const cycleIntervalSeconds = normalizeCycleIntervalSeconds(state.cycleIntervalSeconds);
  const withCycleThrottle = (model) => ({
    ...model,
    agentCycleThrottle: {
      cycleIntervalMs: cycleIntervalSeconds * 1000,
      cycleIntervalSeconds
    }
  });
  const models = [];

  if (state.connectionType === 'reploid') {
    const meshConfig = buildDefaultReploidNetworkModelConfig(
      state.reploidModel && state.reploidModel !== 'auto'
        ? { id: state.reploidModel, autoModel: false }
        : { autoModel: true }
    );
    if (meshConfig) {
      models.push(withCycleThrottle(meshConfig));
    }
  }

  if (state.connectionType === 'direct') {
    const { provider, model, apiKey, baseUrl } = state.directConfig;
    const cleanKey = String(apiKey || '').trim();
    if (cleanKey) {
      sessionStore.setItem(`REPLOID_KEY_${provider.toUpperCase()}`, cleanKey);
    }
    const cleanModel = String(model || DIRECT_DEFAULT_MODELS[provider] || '').trim();
    const cleanBaseUrl = String(baseUrl || '').trim().replace(/\/$/, '');
    if (cleanModel) {
      models.push(withCycleThrottle({
        id: cleanModel,
        name: cleanModel,
        provider,
        hostType: 'browser-cloud',
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
      }));
    }
  }

  if (state.connectionType === 'external' && externalAvailable() && state.externalReady) {
    models.push(withCycleThrottle({ id: 'external-brain', name: 'Connected agent', provider: 'external', hostType: 'direct' }));
  }

  if (state.connectionType === 'proxy' && state.proxyConfig.model) {
    models.push(withCycleThrottle({
      id: state.proxyConfig.model,
      name: state.proxyConfig.model,
      provider: state.proxyConfig.provider,
      hostType: 'proxy-cloud',
      proxyUrl: state.proxyConfig.url,
      endpoint: getProxyChatEndpoint(state.proxyConfig.url),
      serverType: 'reploid'
    }));
  }

  if (state.connectionType === 'browser' && state.dopplerConfig.model) {
    const model = buildLocalDopplerModelConfig(state.dopplerConfig.model);
    if (model) {
      models.push(withCycleThrottle({
        ...model,
        queryMethod: 'browser'
      }));
    }
  }

  storage.setItem('REPLOID_MODE', getMode());
  if (getMode() === 'x') storage.setItem(LAB_UPGRADE_STORAGE_KEY, state.upgradeLevel);
  storage.setItem('REPLOID_GENESIS_LEVEL', getLabUpgradeLevel(getMode()));
  storage.setItem('REPLOID_CYCLE_INTERVAL_SECONDS', String(cycleIntervalSeconds));
  storage.setItem('REPLOID_GOAL', String(state.goal || '').trim());
  if (models.length > 0) {
    storage.setItem('SELECTED_MODELS', JSON.stringify(models));
  }
};

async function prepareVfsForAwaken(captureRollback) {
  const fullSeed = window.REPLOID_VFS_FULL_SEED_PROMISE;
  if (fullSeed && typeof fullSeed.then === 'function') {
    setVfsProgress({
      ...(getCurrentFullSeedProgress() || {}),
      scope: 'full',
      phase: 'await',
      label: 'Waiting for first-load VFS hydration.'
    });
    await fullSeed;
  }

  const bootProfile = getBootSeedProfile();
  const baseSource = getBootSourceManifest(bootProfile);
  const includeDoppler = state.connectionType === 'browser';
  const { manifest } = await loadVfsManifest({ includeDoppler });
  const optional = includeDoppler ? getOptionalBootSource('doppler') : null;
  const sourceEntries = new Map(baseSource.files.map((file, index) => [file, baseSource.seedFiles[index]]));
  optional?.files.forEach((file, index) => sourceEntries.set(file, optional.seedFiles[index]));
  const source = { ...baseSource, files: [...sourceEntries.keys()], seedFiles: [...sourceEntries.values()] };
  const selectedFiles = [...new Set([...pickBootSeedFiles(manifest.files, bootProfile), ...(optional?.seedFiles || [])])];
  const files = includeDoppler
    ? [...selectedFiles, ...manifest.files.filter((file) => file.startsWith('/doppler/'))]
    : selectedFiles;
  const previous = await Promise.all(['/config/self-source-manifest.json', '/config/vfs-manifest.json']
    .map(async (path) => [path, await readVfsFile(path)]));
  captureRollback(async () => {
    const results = await Promise.allSettled(previous.map(([path, content]) =>
      content === null ? deleteVfsFile(path) : writeVfsFile(path, content)));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  });
  await seedVfsFromManifest({ files }, {
    preserveOnBoot: true, logger: console,
    manifestText: JSON.stringify({ version: 1, files }),
    progressScope: 'boot', progressLabel: 'Selected self-source', onProgress: setVfsProgress
  });
  await writeVfsFile('/config/self-source-manifest.json', JSON.stringify(source, null, 2) + '\n');
  await writeVfsFile('/config/vfs-manifest.json', JSON.stringify({ version: 1, files }));
}

async function handleAwaken() {
  if (state.isAwakening) return;
  const goalPacket = formatGoalPacket(state.goal);
  if (!goalPacket) return;
  const storage = getReploidStorage();
  const previousLevels = ['REPLOID_GENESIS_LEVEL', ...(getMode() === 'x' ? [LAB_UPGRADE_STORAGE_KEY] : [])]
    .map((key) => [key, storage.getItem(key, { legacyFallback: false })]);

  setState({
    isAwakening: true,
    error: null,
    vfsProgress: getCurrentFullSeedProgress() || {
      scope: 'full',
      phase: 'prepare',
      label: 'Preparing VFS hydration.',
      total: 0,
      current: 0,
      percent: 0
    }
  });

  let rollbackSelection = null;
  try {
    pauseRecordings();
    saveZeroConfig();
    await prepareVfsForAwaken((rollback) => { rollbackSelection = rollback; });
    if (typeof window.triggerAwaken === 'function') {
      const result = await window.triggerAwaken(goalPacket);
      if (result?.success === false) throw new Error(result.error || 'Awaken failed');
    }
  } catch (error) {
    let message = error?.message || 'Failed to prepare Zero awaken';
    if (rollbackSelection) {
      try { await rollbackSelection(); }
      catch (rollbackError) {
        message += `; could not restore prior source selection: ${rollbackError?.message || rollbackError}`;
      }
    }
    for (const [key, value] of previousLevels) {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    }
    console.error('[ZeroHome] Failed to prepare awaken:', error);
    setState({
      isAwakening: false,
      error: message
    });
  }
}

async function handleTestProxy() {
  const { url, serverType } = state.proxyConfig;
  if (!url) return;
  setProxyConfig({ verifyState: VERIFY_STATE.TESTING, verifyError: null });
  try {
    const response = await fetch(getProxyHealthEndpoint(url, serverType), {
      method: 'GET',
      credentials: 'omit',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    setProxyConfig({ verifyState: VERIFY_STATE.VERIFIED, verifyError: null });
  } catch (error) {
    setProxyConfig({
      verifyState: VERIFY_STATE.FAILED,
      verifyError: error?.message || 'Connection failed'
    });
  }
}

function handleInput(event) {
  const id = event.target.id;
  const value = event.target.value;
  switch (id) {
    case 'goal-input': {
      const hadGoal = !!String(state.goal || '').trim();
      const hasGoal = !!String(value || '').trim();
      setState({
        goal: value,
        goalGenerator: { status: 'idle', error: null }
      }, { render: hadGoal !== hasGoal });
      break;
    }
    case 'reploid-model-select':
      setState({ reploidModel: value || 'auto' });
      break;
    case 'direct-provider': {
      const provider = String(value || 'openai').toLowerCase();
      setDirectConfig({
        provider,
        model: DIRECT_DEFAULT_MODELS[provider] || '',
        hasSavedKey: hasStoredDirectApiKey(provider)
      });
      break;
    }
    case 'direct-model':
      setDirectConfig({ model: value }, { render: false });
      break;
    case 'direct-key':
      setDirectConfig({ apiKey: value }, { render: false });
      break;
    case 'direct-base-url':
      setDirectConfig({ baseUrl: value }, { render: false });
      break;
    case 'proxy-url':
      setProxyConfig({
        url: value,
        verifyState: VERIFY_STATE.UNVERIFIED,
        verifyError: null
      });
      break;
    case 'proxy-model':
      setProxyConfig({
        model: value,
        modelVerifyState: VERIFY_STATE.UNVERIFIED,
        modelVerifyError: null
      }, { render: false });
      break;
    case 'zero-upgrade-level':
      if (LAB_UPGRADE_LEVELS.includes(value)) setState({ upgradeLevel: value }, { render: false });
      break;
    case 'cycle-interval-seconds':
      setState({
        cycleIntervalSeconds: normalizeCycleIntervalSeconds(value)
      }, { render: false });
      break;
  }
}

async function checkExternalBrain() {
  try {
    const response = await fetch('/api/external-brain/status', {
      headers: { 'X-Reploid-External-Brain': '1' }, credentials: 'omit',
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3000)
    });
    const status = response.ok ? await response.json() : null;
    if (state.connectionType === 'external') setState({ externalReady: status?.enabled === true });
  } catch (error) {
    if (state.connectionType === 'external') setState({ externalReady: false, error: error.message });
  }
}

async function handleClick(event) {
  const actionEl = event.target.closest('[data-action]');
  const action = actionEl?.dataset.action;
  if (!action) return;

  event.preventDefault();
  switch (action) {
    case 'choose-reploid':
      setState({
        connectionType: 'reploid',
        meshOptedOut: isMeshOptedOut(),
        error: null
      });
      break;
    case 'apply-direct-override': {
      const { provider, model, apiKey, baseUrl, hasSavedKey } = state.directConfig;
      const cleanKey = String(apiKey || '').trim();
      const cleanModel = String(model || DIRECT_DEFAULT_MODELS[provider] || '').trim();
      const cleanBaseUrl = String(baseUrl || '').trim();
      if (!cleanKey && !hasSavedKey) {
        setState({ error: 'Enter an API key to enable the direct override.' });
        break;
      }
      if (!cleanModel) {
        setState({ error: 'Enter a model name for the direct API override.' });
        break;
      }
      if (provider === 'other' && !cleanBaseUrl) {
        setState({ error: 'Custom OpenAI-compatible override requires a base URL.' });
        break;
      }
      if (cleanKey) {
        getReploidSessionStorage().setItem(`REPLOID_KEY_${provider.toUpperCase()}`, cleanKey);
      }
      setState({
        connectionType: 'direct',
        error: null,
        directConfig: {
          ...state.directConfig,
          model: cleanModel,
          baseUrl: cleanBaseUrl,
          hasSavedKey: true
        }
      });
      break;
    }
    case 'choose-external':
      if (!externalAvailable()) break;
      setState({ connectionType: 'external', externalReady: false });
      await checkExternalBrain();
      break;
    case 'choose-proxy':
      setState({
        connectionType: 'proxy',
        proxyConfig: withProxyState(state.proxyConfig)
      });
      break;
    case 'choose-browser':
      setState({ connectionType: 'browser' });
      if (!state.dopplerConfig.model) {
        setDopplerConfig({ model: DEFAULT_DOPPLER_MODEL_ID });
      }
      break;
    case 'select-doppler-model': {
      const modelId = actionEl.dataset.model;
      if (modelId) setDopplerConfig({ model: modelId });
      break;
    }
    case 'shuffle-goal': {
      const goal = getRandomZeroGoal(Date.now(), state.goal);
      setState({
        goal: goal?.text || state.goal,
        goalGenerator: { status: 'ready', error: null }
      });
      break;
    }
    case 'test-proxy':
      await handleTestProxy();
      break;
    case 'awaken':
      await handleAwaken();
      break;
  }
}

function submitGoalOnEnter(event) {
  if (event.target.id !== 'goal-input' || !shouldSubmitComposer(event)) return;
  event.preventDefault();
  container.querySelector('#awaken-btn')?.click();
}

function attachEventListeners() {
  if (!container) return;
  container.addEventListener('keydown', submitGoalOnEnter);
  container.addEventListener('click', handleClick);
  container.addEventListener('input', handleInput);
  container.addEventListener('change', handleInput);
}

function detachEventListeners() {
  if (!container || !listenersAttached) return;
  container.removeEventListener('keydown', submitGoalOnEnter);
  container.removeEventListener('click', handleClick);
  container.removeEventListener('input', handleInput);
  container.removeEventListener('change', handleInput);
  listenersAttached = false;
}

async function probeBrowserCapabilities() {
  const supported = typeof navigator !== 'undefined' && !!navigator.gpu;
  setState({
    detection: {
      ...state.detection,
      webgpu: { supported, checked: true }
    }
  });
}

export function initZeroBootHome(containerEl) {
  detachEventListeners();
  replayPanel?.dispose();
  containerEl.querySelector('[data-boot-recordings]')?.remove();
  replayPanel = createRunReplayPanel({ escapeHtml: escapeText, VFS: { read: (path) => readVfsFile(path), list: () => listVfsKeys() } });
  window.removeEventListener('pagehide', pauseRecordings);
  window.addEventListener('pagehide', pauseRecordings);
  container = containerEl;
  listenersAttached = false;
  renderScheduled = false;
  state = createInitialState();
  if (state.connectionType === 'external') void checkExternalBrain();
  attachVfsProgressListener();
  render();
  probeBrowserCapabilities().catch((error) => {
    console.warn('[ZeroHome] Capability probe failed:', error?.message || error);
  });
}
