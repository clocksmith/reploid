/* @vitest-environment happy-dom */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createZeroAgent } from '../../self/zero/agent.js';
import { bootZero } from '../../self/zero/boot.js';
import { createZeroMesh } from '../../self/zero/mesh.js';
import { createZeroProvider } from '../../self/zero/provider.js';
import { mountZero } from '../../self/zero/ui.js';
import zeroConfig from '../../self/zero/config.json' with { type: 'json' };
import {
  REPLOID_NETWORK_MODELS,
  buildDefaultReploidNetworkModelConfig,
  createReploidMeshProvider,
  describeInferenceAudience,
  formatInferenceModelLabel
} from '../../self/providers/reploid-mesh.js';
import ProviderRegistryModule from '../../self/core/provider-registry.js';
import LLMClientModule from '../../self/core/llm-client.js';
import SchemaRegistryModule from '../../self/core/schema-registry.js';
import ToolRunnerModule from '../../self/core/tool-runner.js';
import ZeroUI from '../../self/ui/zero/index.js';
import { initZeroBootHome } from '../../self/ui/zero-home/index.js';
import { LAB_UPGRADE_LEVELS, LAB_UPGRADE_STORAGE_KEY } from '../../self/config/lab-upgrades.js';
import { getCurrentReploidSessionStorage, getCurrentReploidStorage } from '../../shared/instance.js';
import { mapReadinessState } from '../../self/ui/rd-components.js';
import { createExecutionEngine } from '../../shared/vendor/reploid/agent/engine.js';
import { createToolRegistry, runToolTurns } from '../../shared/vendor/reploid/agent/tool-exchange.js';
import { createWebSearchTool } from '../../shared/vendor/reploid/retrieval/search-tool.js';
import { analyzeZeroModule, resolveXRouteEntries } from '../../scripts/verify-x-extends-zero.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const createMemoryStore = (initial = {}) => {
  const files = new Map(Object.entries(initial));
  return {
    files,
    read: vi.fn(async (filePath) => (files.has(filePath) ? files.get(filePath) : null)),
    write: vi.fn(async (filePath, content, { signal } = {}) => {
      signal?.throwIfAborted();
      files.set(filePath, content);
    })
  };
};

const createFixtureTools = () => {
  const executions = [];
  return {
    executions,
    schemas: vi.fn(async () => [{
      type: 'function',
      function: {
        name: 'EchoTool',
        description: 'Deterministic fixture tool',
        parameters: { type: 'object', properties: { value: { type: 'string' } } }
      }
    }]),
    execute: vi.fn(async (toolName, args, { signal } = {}) => {
      signal?.throwIfAborted();
      executions.push({ name: toolName, args });
      return { echoed: String(args?.value || '') };
    }),
    dispose: vi.fn(async () => {})
  };
};

const createJsonResponse = (payload, { ok = true, status = 200 } = {}) => {
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  let emitted = false;
  return {
    ok,
    status,
    headers: new Headers({
      'content-type': 'application/json',
      'content-length': String(encoded.byteLength)
    }),
    json: async () => payload,
    body: {
      getReader() {
        return {
          async read() {
            if (emitted) return { done: true, value: undefined };
            emitted = true;
            return { done: false, value: encoded };
          },
          async cancel() {},
          releaseLock() {}
        };
      }
    }
  };
};

const createUtils = () => {
  class ValidationError extends Error {}
  class ConfigError extends Error {}
  class ToolError extends Error {}
  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  let counter = 0;
  return {
    escapeHtml: (value = '') => String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),
    trunc: (value = '', max = 220) => {
      const text = String(value || '');
      return text.length > max ? `${text.slice(0, max - 1)}...` : text;
    },
    generateId: (prefix = 'id') => `${prefix}_${++counter}`,
    Errors: { ValidationError, ConfigError, ToolError, ApiError },
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    }
  };
};

const flushFrame = () => new Promise((resolve) => setTimeout(resolve, 25));

describe('Zero and X unified design system, network default, and overrides', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
    window.REPLOID_INSTANCE_ID = 'zero_x_unified_unit';
    window.getReploidMode = () => 'x';
    // Simulate the route's already-installed stylesheet without fetching from the network.
    const stylesheet = document.createElement('style');
    stylesheet.id = 'zero-capsule-style';
    document.head.append(stylesheet);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    localStorage.clear();
    sessionStorage.clear();
    delete window.REPLOID_INSTANCE_ID;
    delete window.getReploidMode;
    vi.restoreAllMocks();
  });

  it('leaves /zero and /x to the RD design system without adding X boot divergences', () => {
    const indexHtml = readFileSync(path.join(ROOT, 'apps/poolday/index.html'), 'utf8');
    expect(resolveXRouteEntries(indexHtml)).toEqual(['host/boot-x.js']);
    expect(indexHtml).not.toMatch(/pathname === '\/zero'[\s\S]{0,120}ensurePooldayStylesheet\(\)/);
    expect(indexHtml).not.toMatch(/pathname === '\/x'[\s\S]{0,120}ensurePooldayStylesheet\(\)/);
    expect(readFileSync(path.join(ROOT, 'self/zero/boot.js'), 'utf8')).toContain("'/styles/rd.css'");
  });

  it('mounts Zero capsule with RD components, default Reploid network, and live model status', async () => {
    const primaryModel = zeroConfig.models[0];
    const createMesh = vi.fn(({ onStatus }) => ({
      async generate({ models, signal }) {
        signal?.throwIfAborted();
        onStatus?.({ phase: 'discovering', model: null, detail: 'Finding a ready computer' });
        onStatus?.({ phase: 'answering', model: primaryModel.id, detail: `Answering with ${primaryModel.id}` });
        expect(models[0].id).toBe(primaryModel.id);
        onStatus?.({ phase: 'ready', model: primaryModel.id, detail: `Answered by ${primaryModel.id}` });
        return {
          content: JSON.stringify({ content: 'Mesh answer ready.', toolCalls: [] }),
          model: primaryModel.id
        };
      },
      async close() {}
    }));

    const provider = createZeroProvider({
      createMesh,
      getLocation: () => new URL('https://replo.id/zero')
    });
    const store = createMemoryStore();
    const tools = createFixtureTools();
    let mountedUi = null;
    const agent = await createZeroAgent({
      provider,
      tools,
      store,
      config: zeroConfig,
      onChange: (state) => mountedUi?.render(state)
    });

    const app = document.createElement('main');
    document.body.append(app);
    mountedUi = mountZero(app, {
      agent,
      config: zeroConfig,
      source: { files: [{ path: 'zero/main.js' }] },
      restored: { rejected: [] },
      exportSource: async () => ({}),
      provider
    });
    mountedUi.render(agent.snapshot());

    expect(app.querySelector('.zero-capsule')).toBeTruthy();
    expect(app.querySelector('[class*="pool-"]')).toBeNull();
    expect(app.querySelector('form.zero-composer.input-group.composer[data-activity]')).toBeTruthy();
    expect(app.querySelector('.zero-audience').textContent).toBe('The answering computer can read this.');
    expect(app.querySelector('.zero-state').textContent).toBe('idle');
    expect(app.querySelector('.zero-connection').textContent).toContain('Reploid network');
    expect(app.querySelector('[data-zero-spinner]').hidden).toBe(true);
    expect(app.querySelector('[data-zero-advanced]').open).toBe(false);

    const state = await agent.run('Verify default mesh answer');
    expect(state.status).toBe('completed');
    expect(createMesh).toHaveBeenCalledTimes(1);
    expect(app.querySelector('.zero-connection').textContent).toContain(primaryModel.id);
    expect(app.querySelector('.zero-messages').textContent).toContain('Mesh answer ready.');

    mountedUi.dispose();
    await agent.dispose();
    await provider.dispose();
  });

  it('runs explicit API-key override with deterministic fixture, ordered tools, Stop, and zero saved secrets', async () => {
    const fetchCalls = [];
    let abortableReject = null;
    const fetchMock = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      fetchCalls.push({ url, auth: init.headers.Authorization, body });
      if (fetchCalls.length === 1) {
        return createJsonResponse({
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'call_fix_1',
                type: 'function',
                function: { name: 'EchoTool', arguments: JSON.stringify({ value: 'step-one' }) }
              }]
            }
          }]
        });
      }
      if (fetchCalls.length === 2) {
        return createJsonResponse({
          choices: [{
            message: {
              content: JSON.stringify({ content: 'Fixture tool completed.', toolCalls: [] })
            }
          }]
        });
      }
      return new Promise((_resolve, reject) => {
        abortableReject = reject;
        init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('Aborted')), { once: true });
      });
    });

    const createMesh = vi.fn(() => {
      throw new Error('Default mesh should not be called while explicit API override is active');
    });

    const provider = createZeroProvider({
      fetch: fetchMock,
      createMesh,
      getLocation: () => new URL('https://replo.id/x')
    });
    const store = createMemoryStore();
    const tools = createFixtureTools();
    let mountedUi = null;
    const agent = await createZeroAgent({
      provider,
      tools,
      store,
      config: zeroConfig,
      onChange: (state) => mountedUi?.render(state)
    });

    const app = document.createElement('main');
    document.body.append(app);
    mountedUi = mountZero(app, {
      agent,
      config: zeroConfig,
      source: { files: [{ path: 'zero/main.js' }] },
      restored: { rejected: [] },
      exportSource: async () => ({}),
      provider,
      host: { title: 'X' }
    });
    mountedUi.render(agent.snapshot());

    const fixtureKey = 'fixture-key-not-secret';
    app.querySelector('#zero-override-provider').value = 'openai';
    app.querySelector('#zero-override-model').value = 'fixture-model-1';
    app.querySelector('#zero-override-key').value = fixtureKey;
    app.querySelector('#zero-override-url').value = 'http://127.0.0.1:41999/v1';
    app.querySelector('[data-zero-override-apply]').click();

    expect(app.querySelector('.zero-audience').textContent).toBe('The selected API provider can read this.');
    expect(app.querySelector('.zero-connection').textContent).toContain('OpenAI override');
    expect(app.querySelector('.zero-connection').textContent).toContain('fixture-model-1');

    const completed = await agent.run('Run ordered fixture tool');
    expect(completed.status).toBe('completed');
    expect(createMesh).not.toHaveBeenCalled();
    expect(tools.executions).toEqual([{ name: 'EchoTool', args: { value: 'step-one' } }]);
    expect(fetchCalls[0].url).toBe('http://127.0.0.1:41999/v1/chat/completions');
    expect(fetchCalls[0].auth).toBe(`Bearer ${fixtureKey}`);

    // Verify API key never enters saved conversation state, snapshots, or engine events.
    const persisted = store.files.get('/state/zero.json') || '';
    expect(persisted).not.toContain(fixtureKey);
    expect(JSON.stringify(agent.snapshot())).not.toContain(fixtureKey);
    expect(localStorage.length).toBe(0);

    // Verify Stop aborts an in-flight API override call cleanly.
    const inFlight = agent.run('Cancel this slow override request');
    await flushFrame();
    expect(abortableReject).toBeTypeOf('function');
    const stopped = await agent.stop();
    await inFlight.catch(() => {});
    expect(stopped.status).toBe('stopped');

    // Resetting returns to Reploid network default.
    app.querySelector('[data-zero-override-reset]').click();
    expect(app.querySelector('.zero-audience').textContent).toBe('The answering computer can read this.');
    expect(app.querySelector('.zero-connection').textContent).toContain('Reploid network');

    mountedUi.dispose();
    await agent.dispose();
    await provider.dispose();
  });

  it('defaults higher X onboarding to Reploid network across all upgrade levels and preserves saved configs', async () => {
    const storage = getCurrentReploidStorage();
    const host = document.createElement('div');
    document.body.append(host);

    for (const level of LAB_UPGRADE_LEVELS.filter((item) => item !== 'spark')) {
      storage.removeItem('SELECTED_MODELS');
      storage.setItem(LAB_UPGRADE_STORAGE_KEY, level);
      storage.setItem('REPLOID_GOAL', `Verify ${level} defaults`);

      initZeroBootHome(host);
      await flushFrame();

      expect(host.querySelector('.zero-boot-home')).toBeTruthy();
      expect(host.querySelector('[class*="pool-"]')).toBeNull();
      expect(host.querySelector('[data-zero-reploid-network]')).toBeTruthy();
      expect(host.querySelector('.zero-audience').textContent).toBe('The answering computer can read this.');
      expect(host.querySelector('[data-action="choose-proxy"]')).toBeNull();
      expect(host.querySelector('[data-action="choose-browser"]')).toBeNull();
      expect(host.querySelector('[data-zero-advanced]').open).toBe(false);
      expect(host.querySelector('#zero-upgrade-level').value).toBe(level);
      expect(host.querySelector('#awaken-btn').disabled).toBe(false);
    }

    // Preserves a returning browser's saved legacy proxy configuration.
    storage.setItem('SELECTED_MODELS', JSON.stringify([{
      id: 'gemini-3.8-flash',
      name: 'gemini-3.8-flash',
      provider: 'gemini',
      hostType: 'proxy-cloud',
      proxyUrl: 'https://proxy.example.test',
      serverType: 'reploid'
    }]));
    initZeroBootHome(host);
    await flushFrame();
    expect(host.querySelector('#proxy-url').value).toBe('https://proxy.example.test');
    expect(host.querySelector('.zero-audience').textContent).toBe('The configured server proxy can read this.');

    // Switching to explicit API key override saves key only in sessionStorage, never in SELECTED_MODELS.
    host.querySelector('#direct-provider').value = 'openai';
    host.querySelector('#direct-provider').dispatchEvent(new Event('change', { bubbles: true }));
    await flushFrame();
    host.querySelector('#direct-model').value = 'fixture-direct-model';
    host.querySelector('#direct-model').dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('#direct-key').value = 'fixture-session-key';
    host.querySelector('#direct-key').dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('#direct-base-url').value = 'http://127.0.0.1:41999/v1';
    host.querySelector('#direct-base-url').dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('[data-action="apply-direct-override"]').click();
    await flushFrame();

    expect(host.querySelector('.zero-audience').textContent).toBe('The selected API provider can read this.');
    expect(getCurrentReploidSessionStorage().getItem('REPLOID_KEY_OPENAI')).toBe('fixture-session-key');
    expect(storage.getItem('REPLOID_KEY_OPENAI')).toBeNull();
  });

  it('keeps an unavailable saved route offline until its owner chooses another connection', async () => {
    const storage = getCurrentReploidStorage();
    const saved = JSON.stringify([{ provider: 'retired-adapter', id: 'saved-choice' }]);
    storage.setItem('SELECTED_MODELS', saved);
    storage.setItem('REPLOID_GOAL', 'Use my saved connection');
    const host = document.createElement('div');
    document.body.append(host);
    initZeroBootHome(host);
    await flushFrame();
    expect(host.querySelector('#awaken-btn').disabled).toBe(true);
    expect(host.querySelector('.zero-audience').textContent).toContain('unavailable');
    expect(storage.getItem('SELECTED_MODELS')).toBe(saved);
    host.querySelector('[data-action="choose-reploid"]').click();
    await flushFrame();
    expect(host.querySelector('#awaken-btn').disabled).toBe(false);
  });

  it('honors a chosen network model and preserves the complete system instruction', async () => {
    const generate = vi.fn();
    const provider = createReploidMeshProvider({ createMesh: () => ({ generate }) });
    const selected = buildDefaultReploidNetworkModelConfig({ id: REPLOID_NETWORK_MODELS[1].id });
    expect(selected.models.map(model => model.id)).toEqual([REPLOID_NETWORK_MODELS[1].id]);
    await expect(provider.chat([{ role: 'system', content: '測'.repeat(30000) }, { role: 'user', content: 'hello' }], selected))
      .rejects.toThrow('No configured Reploid network model fits');
    expect(generate).not.toHaveBeenCalled();
  });

  it('honors a saved browser mesh opt-out in Zero mesh and higher X onboarding without overriding it', async () => {
    const storage = getCurrentReploidStorage();
    storage.setItem(LAB_UPGRADE_STORAGE_KEY, 'reflection');
    storage.setItem('REPLOID_GOAL', 'Respect saved opt-out');
    storage.setItem('REPLOID_NETWORK_ENABLED_V2', 'false');

    const statusUpdates = [];
    const createTransport = vi.fn();
    const mesh = createZeroMesh({
      location: new URL('https://replo.id/zero'),
      storage,
      createTransport,
      onStatus: (next) => statusUpdates.push(next)
    });
    await expect(mesh.generate({
      models: [{ ...zeroConfig.models[0], messages: [{ role: 'user', content: 'Hello' }] }]
    })).rejects.toThrow('The Reploid mesh is turned off in this browser');
    expect(createTransport).not.toHaveBeenCalled();
    expect(statusUpdates.some((item) => item.phase === 'opted-out')).toBe(true);

    const host = document.createElement('div');
    document.body.append(host);
    initZeroBootHome(host);
    await flushFrame();

    expect(host.querySelector('[data-zero-mesh-opted-out]')).toBeTruthy();
    expect(host.querySelector('#awaken-btn').disabled).toBe(true);
  });

  it('routes higher X LLMClient through registered reploid mesh and supports direct override with AbortSignal', async () => {
    const utils = createUtils();
    const registry = ProviderRegistryModule.factory({ Utils: utils });
    expect(registry.hasProvider('reploid')).toBe(true);

    const meshGenerate = vi.fn(async ({ models, signal }) => {
      signal?.throwIfAborted();
      return { content: 'Higher X mesh reply.', model: models[0].id };
    });
    registry.registerProvider('reploid', createReploidMeshProvider({
      createMesh: () => ({ generate: meshGenerate, close: async () => {} })
    }), { override: true, clearLoader: true });

    const client = LLMClientModule.factory({ Utils: utils, ProviderRegistry: registry });
    const meshConfig = buildDefaultReploidNetworkModelConfig();
    const meshResult = await client.chat(
      [{ role: 'system', content: 'System' }, { role: 'user', content: 'Hello mesh' }],
      meshConfig
    );
    expect(meshResult.provider).toBe('reploid');
    expect(meshResult.model).toBe(REPLOID_NETWORK_MODELS[0].id);
    expect(meshResult.content).toBe('Higher X mesh reply.');
    expect(meshGenerate).toHaveBeenCalledTimes(1);

    // Explicit direct API override via sessionStorage key + custom fixture baseUrl + AbortSignal.
    getCurrentReploidSessionStorage().setItem('REPLOID_KEY_OPENAI', 'fixture-key-not-secret');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      expect(url).toBe('http://127.0.0.1:41999/v1/chat/completions');
      expect(init.headers.Authorization).toBe('Bearer fixture-key-not-secret');
      if (init.signal?.aborted) throw new Error('Aborted');
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'Direct override reply.' } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const directConfig = {
      id: 'fixture-direct-model',
      provider: 'openai',
      hostType: 'browser-cloud',
      baseUrl: 'http://127.0.0.1:41999/v1'
    };
    const directResult = await client.chat([{ role: 'user', content: 'Hello override' }], directConfig);
    expect(directResult.content).toBe('Direct override reply.');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const cancelled = new AbortController();
    cancelled.abort(new Error('Stopped by user'));
    await expect(client.chat([{ role: 'user', content: 'Should abort' }], directConfig, null, { signal: cancelled.signal }))
      .rejects.toThrow('Stopped by user');
  });

  it('surfaces unified Poolday shell, model label, and who-can-read disclosure in ZeroUI', async () => {
    const root = document.createElement('main');
    document.body.append(root);
    const eventListeners = new Map();
    const ui = ZeroUI.factory({
      Utils: createUtils(),
      EventBus: { on: (name, callback) => { eventListeners.set(name, callback); return () => eventListeners.delete(name); }, emit: vi.fn() },
      AgentLoop: {
        getRecentActivities: vi.fn(() => []),
        hasPendingProviderResume: vi.fn(() => false),
        isRunning: vi.fn(() => false),
        stop: vi.fn()
      },
      StateManager: { getState: vi.fn(() => ({ totalCycles: 0 })) },
      mode: 'x'
    });
    await ui.mount(root);

    expect(root.querySelector('.zero-shell')).toBeTruthy();
    expect(root.querySelector('[class*="pool-"]')).toBeNull();
    ui.setModels([buildDefaultReploidNetworkModelConfig()]);
    expect(root.querySelector('#agent-model').textContent).toBe(
      formatInferenceModelLabel(buildDefaultReploidNetworkModelConfig())
    );
    expect(root.querySelector('.zero-audience').textContent).toBe(
      describeInferenceAudience('reploid')
    );

    eventListeners.get('agent:history')({ type: 'llm_response', provider: 'reploid', model: 'actual-fixture', content: 'reply' });
    expect(root.querySelector('#agent-model').textContent).toBe('Reploid network (actual-fixture)');

    ui.setModels([{ id: 'fixture-model', provider: 'openai', hostType: 'browser-cloud' }]);
    expect(root.querySelector('#agent-model').textContent).toBe('openai override (fixture-model)');
    expect(root.querySelector('.zero-audience').textContent).toBe('The selected API provider can read this.');

    ui.cleanup();
  });

  it('keeps Zero and X stylesheets free of parallel color literals and adds zero X-extension divergences', () => {
    const zeroCapsuleCss = readFileSync(path.join(ROOT, 'self/zero/style.css'), 'utf8');
    const zeroRuntimeCss = readFileSync(path.join(ROOT, 'self/styles/zero.css'), 'utf8');
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\(\s*\d/;
    expect(zeroCapsuleCss).not.toMatch(colorLiteral);
    expect(zeroCapsuleCss).not.toMatch(/:focus-visible/);
    expect(zeroRuntimeCss).not.toMatch(colorLiteral);

    const { files } = JSON.parse(readFileSync(path.join(ROOT, 'self/zero/source.json'), 'utf8'));
    const servedPaths = new Set(files.map(file => file.path));
    const inClosure = served => servedPaths.has(served);
    for (const [served, relPath] of [
      ['zero/boot.js', 'self/zero/boot.js'],
      ['zero/ui.js', 'self/zero/ui.js'],
      ['zero/provider.js', 'self/zero/provider.js'],
      ['zero/mesh.js', 'self/zero/mesh.js'],
      ['zero/main.js', 'self/zero/main.js'],
      ['ui/rd-components.js', 'self/ui/rd-components.js']
    ]) {
      const source = readFileSync(path.join(ROOT, relPath), 'utf8');
      expect(analyzeZeroModule(served, source, inClosure), served).toEqual([]);
    }

    expect(mapReadinessState('thinking')).toMatchObject({ tone: 'pending', availability: 'waiting', phase: 'thinking', activity: 'executing', busy: true });
    expect(mapReadinessState('idle', 'opted-out')).toMatchObject({ tone: 'unavailable', availability: 'unavailable', busy: false });
    expect(mapReadinessState('error')).toMatchObject({ tone: 'error', availability: 'unavailable', busy: false });
  });

  it('transitions through shared Poolday loading, error, and Retry states on boot and in-capsule runs', async () => {
    const app = document.createElement('main');
    app.id = 'app';
    document.body.replaceChildren(app);
    let bootAttempt = 0;
    const win = {
      document,
      location: new URL('https://replo.id/zero?instance=boot_retry_unit'),
      sessionStorage,
      navigator: { serviceWorker: {} }
    };
    const openStore = vi.fn(async () => {
      bootAttempt += 1;
      if (bootAttempt === 1) throw new Error('Transient IndexedDB lock');
      return {
        read: async () => null,
        list: async () => ['legacy-sentinel'],
        close() {}
      };
    });
    const onLegacy = vi.fn(async () => {});

    await expect(bootZero({ win, openStore, onLegacy })).rejects.toThrow('Transient IndexedDB lock');
    expect(app.querySelector('[data-boot-error]')).toBeTruthy();
    expect(app.querySelector('[role="alert"]').textContent).toContain('Zero could not start: Transient IndexedDB lock');
    const retryBootBtn = app.querySelector('[data-boot-retry]');
    expect(retryBootBtn).toBeTruthy();

    retryBootBtn.click();
    await flushFrame();
    expect(openStore).toHaveBeenCalledTimes(2);
    expect(onLegacy).toHaveBeenCalledTimes(1);

    // In-capsule loading -> error -> Retry recovery + Enter submit behavior.
    let runCount = 0;
    const primaryModel = zeroConfig.models[0];
    const provider = createZeroProvider({
      createMesh: ({ onStatus }) => ({
        async generate({ signal }) {
          signal?.throwIfAborted();
          runCount += 1;
          onStatus?.({ phase: 'connecting', model: null, detail: 'Connecting to Reploid network' });
          if (runCount === 1) {
            onStatus?.({ phase: 'unavailable', model: null, detail: 'No ready computer' });
            throw new Error('No computer on the Reploid mesh is ready.');
          }
          onStatus?.({ phase: 'answering', model: primaryModel.id, detail: `Answering with ${primaryModel.id}` });
          onStatus?.({ phase: 'ready', model: primaryModel.id, detail: `Answered by ${primaryModel.id}` });
          return { content: JSON.stringify({ content: 'Recovered after retry.', toolCalls: [] }), model: primaryModel.id };
        },
        async close() {}
      }),
      getLocation: () => new URL('https://replo.id/zero')
    });
    const store = createMemoryStore();
    const tools = createFixtureTools();
    let mountedUi = null;
    const agent = await createZeroAgent({
      provider,
      tools,
      store,
      config: zeroConfig,
      onChange: (state) => mountedUi?.render(state)
    });
    mountedUi = mountZero(app, {
      agent,
      config: zeroConfig,
      source: { files: [{ path: 'zero/main.js' }] },
      restored: { rejected: [] },
      exportSource: async () => ({}),
      provider
    });
    mountedUi.render(agent.snapshot());

    const textarea = app.querySelector('#zero-prompt');
    textarea.value = 'Retry this goal';
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flushFrame();

    expect(app.querySelector('.zero-state').textContent).toBe('error');
    expect(app.querySelector('.zero-state').classList.contains('tone-error')).toBe(true);
    const retryRunBtn = app.querySelector('[data-zero-retry]');
    expect(retryRunBtn).toBeTruthy();

    retryRunBtn.click();
    await flushFrame();
    expect(app.querySelector('.zero-state').textContent).toBe('completed');
    expect(app.querySelector('.zero-messages').textContent).toContain('Recovered after retry.');
    expect(app.querySelector('[data-zero-retry]')).toBeNull();

    mountedUi.dispose();
    await agent.dispose();
    await provider.dispose();
  });

  it('enforces requester authorization and citations for shared createWebSearchTool across Spark and higher X', async () => {
    const searchCalls = [];
    const retrievalRecord = {
      schema: 'reploid.retrieval-record/v1',
      query: 'reploid design system',
      outcome: 'retrieved',
      sources: [{
        number: 1,
        title: 'Poolday UI Architecture',
        url: 'https://replo.id/docs/poolday-ui-architecture',
        passage: 'One design system over tokens.css and primitives.'
      }]
    };
    const allowedQueries = new Set(['reploid design system']);
    const searchTool = createWebSearchTool({
      authorize: async (query) => allowedQueries.has(query),
      search: async (query, { signal }) => {
        signal?.throwIfAborted();
        searchCalls.push(query);
        return { ...retrievalRecord, query };
      }
    });

    // 1. X Spark core loop (createZeroAgent -> exchangeTool) with model-selected web_search.
    let turn = 0;
    const sparkAgent = await createZeroAgent({
      provider: {
        async chat(messages) {
          turn += 1;
          if (turn === 1) {
            return {
              content: '',
              toolCalls: [
                { id: 'deny_1', name: 'web_search', args: { query: 'blocked query' } },
                { id: 'allow_1', name: 'web_search', args: { query: 'reploid design system' } }
              ]
            };
          }
          const toolText = messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
          expect(toolText).toContain('Host denied tool: web_search');
          expect(toolText).toContain('Poolday UI Architecture');
          return { content: 'Cited answer [1].', toolCalls: [] };
        }
      },
      tools: createFixtureTools(),
      store: createMemoryStore(),
      config: zeroConfig,
      extensions: [searchTool]
    });
    const sparkResult = await sparkAgent.run('Find Reploid design system notes');
    expect(sparkResult.status).toBe('completed');
    expect(searchCalls).toEqual(['reploid design system']);
    await sparkAgent.dispose();

    // 2. Higher X ToolRunner host registration + runToolTurns contract.
    const utils = createUtils();
    const schemaRegistry = SchemaRegistryModule.factory({ Utils: utils });
    const runner = ToolRunnerModule.factory({
      Utils: utils,
      VFS: createMemoryStore(),
      EventBus: { on: vi.fn(() => () => {}), emit: vi.fn() },
      SchemaRegistry: schemaRegistry,
      mode: 'x'
    });
    expect(runner.registerHostTool(searchTool)).toBe(true);
    expect(runner.has('web_search')).toBe(true);
    expect(runner.getToolSchemas().some((schema) => schema.function?.name === 'web_search')).toBe(true);
    expect(await runner.authorizeHostTool({ name: 'web_search', args: { query: 'blocked query' } })).toBe(false);
    expect(await runner.authorizeHostTool({ name: 'web_search', args: { query: 'reploid design system' } })).toBe(true);

    const rendered = await runner.execute('web_search', { query: 'reploid design system' }, { signal: new AbortController().signal });
    expect(rendered).toContain('[1]');
    expect(rendered).toContain('Poolday UI Architecture');
    expect(searchCalls).toEqual(['reploid design system', 'reploid design system']);

    // 3. Direct shared runToolTurns contract with Stop cancellation.
    const engine = createExecutionEngine();
    const registry = createToolRegistry([searchTool]);
    let turnsCount = 0;
    const turnsResult = await engine.start(() => runToolTurns(engine, {
      registry,
      messages: [{ role: 'user', content: 'Check design architecture' }],
      generate: async ({ turn: currentTurn }) => {
        turnsCount += 1;
        if (currentTurn === 0) {
          return { content: '', toolCalls: [{ id: 't_1', name: 'web_search', args: { query: 'reploid design system' } }] };
        }
        return { content: 'Shared runToolTurns answer [1].', toolCalls: [] };
      }
    }));
    expect(turnsCount).toBe(2);
    expect(turnsResult.content).toBe('Shared runToolTurns answer [1].');
    expect(turnsResult.exchanges[0].status).toBe('completed');
    await engine.close();
    runner.dispose();
  });
});
