/**
 * @fileoverview Shared Reploid network provider and disclosure helpers for Zero and X.
 * Reuses the canonical Zero request-only mesh client and verified model catalog.
 */

import { createZeroMesh } from '../zero/mesh.js';
import zeroConfig from '../zero/config.json' with { type: 'json' };
import { getCurrentReploidStorage } from '../../shared/instance.js';

const DEFAULT_MAX_BYTES = 16384;
const encoder = new TextEncoder();

export const REPLOID_NETWORK_MODELS = Object.freeze(
  (zeroConfig.models || []).map((model) => Object.freeze({
    id: model.id,
    identity: model.identity,
    maxBytes: model.maxBytes
  }))
);

export function getDefaultReploidNetworkModel() {
  return REPLOID_NETWORK_MODELS[0] || null;
}

export function buildDefaultReploidNetworkModelConfig(overrides = {}) {
  const primary = getDefaultReploidNetworkModel();
  if (!primary) return null;
  const requestedId = typeof overrides.id === 'string' && overrides.id.trim()
    ? overrides.id.trim()
    : null;
  const matched = requestedId
    ? REPLOID_NETWORK_MODELS.find((model) => model.id === requestedId) || null
    : null;
  const active = matched || primary;
  const orderedModels = matched
    ? [matched, ...REPLOID_NETWORK_MODELS.filter((model) => model.id !== matched.id)]
    : REPLOID_NETWORK_MODELS;

  return {
    ...overrides,
    id: active.id,
    name: overrides.name || active.id,
    provider: 'reploid',
    hostType: 'reploid-mesh',
    modelIdentity: active.identity,
    models: orderedModels.map((model) => ({ ...model }))
  };
}

export function describeInferenceAudience(connectionType, modelConfig = null) {
  const provider = String(modelConfig?.provider || connectionType || 'reploid').toLowerCase();
  const hostType = String(modelConfig?.hostType || '').toLowerCase();
  if (connectionType === 'reploid' || provider === 'reploid' || hostType === 'reploid-mesh') {
    return 'The answering computer can read this.';
  }
  if (connectionType === 'direct' || hostType === 'browser-cloud') {
    return 'The selected API provider can read this.';
  }
  if (connectionType === 'external' || provider === 'external') {
    return 'Your local connected agent can read this.';
  }
  if (connectionType === 'browser' || provider === 'doppler' || modelConfig?.queryMethod === 'browser') {
    return 'Processed on this device with local WebGPU.';
  }
  return 'The configured server proxy can read this.';
}

export function formatInferenceModelLabel(modelConfig) {
  if (!modelConfig) return 'Reploid network';
  if (modelConfig.provider === 'external' || modelConfig.id === 'external-brain') {
    return 'Connected agent';
  }
  if (modelConfig.provider === 'reploid' || modelConfig.hostType === 'reploid-mesh') {
    const modelId = modelConfig.activeModel || modelConfig.id;
    return modelId ? `Reploid network (${modelId})` : 'Reploid network (Auto)';
  }
  if (modelConfig.hostType === 'browser-cloud') {
    const provider = modelConfig.provider || 'API';
    const modelId = modelConfig.id || modelConfig.name || '';
    return modelId ? `${provider} override (${modelId})` : `${provider} override`;
  }
  return modelConfig.name || modelConfig.id || 'Configured model';
}

function byteLength(text) {
  return encoder.encode(String(text || '')).length;
}

function normalizeMeshMessages(messages, maxBytes = DEFAULT_MAX_BYTES) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('Reploid network request requires at least one message.');
  }
  const systems = [];
  const turns = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const role = String(message.role || 'user');
    const content = typeof message.content === 'string'
      ? message.content
      : JSON.stringify(message.content ?? '');
    if (role === 'system') {
      if (content.trim()) systems.push(content);
      continue;
    }
    const meshRole = role === 'assistant' ? 'assistant' : 'user';
    turns.push({ role: meshRole, content });
  }
  if (!turns.length) {
    turns.push({ role: 'user', content: 'Continue.' });
  }
  const systemMessage = systems.length
    ? [{ role: 'system', content: systems.join('\n\n') }]
    : [];
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
  const measure = (list) => list.reduce((sum, item) => sum + byteLength(JSON.stringify(item)) + 1, 2);

  let start = 0;
  let candidate = [...systemMessage, ...turns];
  while (measure(candidate) > limit && start < turns.length - 1) {
    start += 1;
    candidate = [...systemMessage, ...turns.slice(start)];
  }
  if (measure(candidate) > limit) {
    // Preserve the latest turn and trim system prompt only if the combined single turn still exceeds model limit.
    const latest = turns.at(-1);
    const latestBytes = byteLength(JSON.stringify(latest)) + 4;
    if (latestBytes > limit) {
      const error = new Error('Message exceeds this Reploid network model budget.');
      error.code = 'context_limit';
      throw error;
    }
    const budgetForSystem = Math.max(0, limit - latestBytes - 48);
    if (systemMessage.length && budgetForSystem > 128) {
      const trimmedSystem = systemMessage[0].content.slice(0, budgetForSystem);
      return [{ role: 'system', content: trimmedSystem }, latest];
    }
    return [latest];
  }
  return candidate;
}

function resolveCandidateModels(modelConfig) {
  if (Array.isArray(modelConfig?.models) && modelConfig.models.length > 0) {
    return modelConfig.models.filter((item) => item?.id && item?.identity);
  }
  if (modelConfig?.id && modelConfig?.modelIdentity) {
    const primary = {
      id: modelConfig.id,
      identity: modelConfig.modelIdentity,
      maxBytes: modelConfig.maxBytes || DEFAULT_MAX_BYTES
    };
    const rest = REPLOID_NETWORK_MODELS.filter((item) => item.id !== primary.id);
    return [primary, ...rest];
  }
  if (modelConfig?.id) {
    const matched = REPLOID_NETWORK_MODELS.find((item) => item.id === modelConfig.id);
    if (matched) {
      return [matched, ...REPLOID_NETWORK_MODELS.filter((item) => item.id !== matched.id)];
    }
  }
  return [...REPLOID_NETWORK_MODELS];
}

export function createReploidMeshProvider({
  createMesh = createZeroMesh,
  getLocation = () => globalThis.location,
  getStorage = () => getCurrentReploidStorage(),
  onStatus = null
} = {}) {
  let mesh = null;
  const activeControllers = new Map();
  let lastStatus = { phase: 'idle', model: null, detail: 'Ready on Reploid network' };

  const emitStatus = (next) => {
    lastStatus = { ...lastStatus, ...next };
    try { onStatus?.({ ...lastStatus }); } catch { /* status observation cannot affect execution */ }
  };

  const ensureMesh = () => {
    if (!mesh) {
      mesh = createMesh({
        location: getLocation(),
        storage: getStorage(),
        onStatus: emitStatus
      });
    }
    return mesh;
  };

  const runRequest = async (messages, modelConfig, onUpdate, requestId, control = {}) => {
    control.signal?.throwIfAborted();
    const candidates = resolveCandidateModels(modelConfig);
    const prepared = [];
    for (const candidate of candidates) {
      try {
        prepared.push({
          ...candidate,
          messages: normalizeMeshMessages(messages, candidate.maxBytes)
        });
      } catch (error) {
        if (error?.code !== 'context_limit') throw error;
      }
    }
    if (!prepared.length) {
      throw new Error('No configured Reploid network model fits this turn. Shorten the request or tool output.');
    }

    const controller = new AbortController();
    const abortFromParent = () => controller.abort(control.signal?.reason);
    if (control.signal) {
      control.signal.addEventListener('abort', abortFromParent, { once: true });
    }
    activeControllers.set(requestId, controller);
    try {
      const activeMesh = ensureMesh();
      const result = await activeMesh.generate({ models: prepared, signal: controller.signal });
      controller.signal.throwIfAborted();
      const content = String(result.content || '');
      emitStatus({ phase: 'ready', model: result.model, detail: `Answered by ${result.model}` });
      if (typeof onUpdate === 'function' && content) {
        onUpdate(content);
      }
      return {
        requestId,
        content,
        raw: content,
        provider: 'reploid',
        model: result.model,
        timestamp: Date.now()
      };
    } finally {
      if (control.signal) {
        control.signal.removeEventListener('abort', abortFromParent);
      }
      activeControllers.delete(requestId);
    }
  };

  return {
    chat: (messages, modelConfig, requestId, control) => runRequest(messages, modelConfig, null, requestId, control),
    stream: (messages, modelConfig, onUpdate, requestId, control) => runRequest(messages, modelConfig, onUpdate, requestId, control),
    abort(requestId) {
      const controller = activeControllers.get(requestId);
      if (!controller) return false;
      controller.abort(new Error('Request cancelled'));
      return true;
    },
    status: () => ({
      available: true,
      mode: 'reploid',
      transport: 'reploid-mesh',
      phase: lastStatus.phase,
      model: lastStatus.model,
      detail: lastStatus.detail,
      models: REPLOID_NETWORK_MODELS.map((model) => model.id)
    }),
    async close() {
      for (const controller of activeControllers.values()) {
        controller.abort(new Error('Reploid mesh provider closed'));
      }
      activeControllers.clear();
      const current = mesh;
      mesh = null;
      await current?.close?.();
    }
  };
}
