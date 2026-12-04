import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { readServedText } from "../../helpers/served-browser-files.js";
import { resolveServedFile } from "../../../server/browser-roots.js";
import { readServedHarnessFile } from "../../helpers/served-browser-files.js";

export function register() {
  test.describe("chat-tools-no-popup", () => {


// Real browser presentation with an injected session; no network search or model execution.
const origin = 'http://127.0.0.1:8131';
test.beforeEach(async ({ page }) => {
  await page.route(origin + '/**', async route => {
    const name = new URL(route.request().url()).pathname;
    if (name === '/') {
      const layers = JSON.parse(await readFile(resolveServedFile('styles/poolday/layers.json'), 'utf8'));
      const files = Object.values(layers).flat();
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Tool activity fixture</title>'
        + '<link rel="stylesheet" href="/styles/rd.css">' + files.map(file => `<link rel="stylesheet" href="/styles/poolday/${file}">`).join('')
        + '<main class="pool-home" id="fixture"></main>' });
    }
    const body = await readServedHarnessFile('/self' + name);
    if (!body) return route.fulfill({ status: 404, body: '' });
    let contentType = 'application/octet-stream';
    if (name.endsWith('.js')) contentType = 'text/javascript';
    else if (name.endsWith('.json')) contentType = 'application/json';
    else if (name.endsWith('.css')) contentType = 'text/css';
    try { return route.fulfill({ contentType, body }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto(origin);
});

test('Send, search progress, cancellation and Retry have no permission popups', async ({ page }, info) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(async () => {
    const { mountPoolday } = await import('/ui/react/app.js');
    const model = { id: 'fixture', name: 'Fixture model', availability: 'ready', identity: 'sha256:' + 'a'.repeat(64) };
    const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    const thread = { id: 'fixture-thread', model, messages: [], attempts: [], grants: [], privacy, permissions: { sharingScope: 'mesh', executionLocation: 'network' } };
    const state = { selectedId: thread.id, activeThread: thread, threads: [thread], models: [model], runningIds: [], network: {}, remoteAnswersEnabled: true };
    const listeners = new Set(), notify = () => listeners.forEach(fn => fn(state));
    let complete;
    const run = search => {
      const id = 'attempt-' + thread.attempts.length;
      thread.attempts.push({ id, status: 'queued', request: { retrieval: { route: search.route, query: search.query } },
        searchPermission: search, retrieval: { outcome: 'pending' } });
      thread.messages.push({ id: 'reply-' + id, role: 'assistant', attemptId: id, content: '' });
      state.runningIds = [thread.id]; notify();
      return new Promise(resolve => { complete = resolve; });
    };
    const finish = status => {
      const attempt = thread.attempts.at(-1); attempt.status = status;
      state.runningIds = []; notify(); complete(attempt);
    };
    const session = {
      getState: () => state, subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); },
      preferredSearchRoute: () => 'contributor-search',
      canOfferAutomaticSearch: () => true,
      searchPermissionRequest: async () => ({ route: 'contributor-search', recipients: ['fixture-peer'], wording: { id: 'fixture', version: '1', text: 'Fixture only' } }),
      send(id, content, attachments, { search }) { window.sent.push(search); thread.messages.push({ id: 'question', role: 'user', content }); return run(search); },
      searchRetryNeedsPermission: () => true,
      retry(id, attempt, { search }) { window.sent.push(search); return run(search); },
      cancel() { finish('cancelled'); }
    };
    window.sent = []; window.finish = finish;
    window.progress = progress => { thread.attempts.at(-1).retrieval.progress = progress; notify(); };
    const search = { available: () => true, state: () => ({ state: 'ready', provider: 'contributor-bing' }), subscribe(fn) { fn(); return () => {}; } };
    mountPoolday(document.querySelector('#fixture'), { host: { chat: session, search, close: async () => {} } });
  });
  await expect(page.locator(':is([data-search-permission], [data-remote-permission]):visible')).toHaveCount(0);
  await expect(page.locator('[data-search-toggle]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('Find movie recommendations');
  await page.locator('[data-composer-send]').click();
  // The running answer's activity names the tool step; it leaves once the answer stops.
  const active = '[data-message-role="assistant"] [data-execution-activity][data-active] [data-execution-trigger]';
  const tool = page.locator(active).last();
  await expect(tool).toBeVisible(); await expect(tool).toHaveText('Searching the web…');
  await page.evaluate(() => window.progress({ stage: 'extraction', completed: 2, total: 4, available: 1 }));
  await expect(tool).toHaveText('Reading search results · 2 of 4 pages');
  await page.screenshot({ path: info.outputPath('tool-loader.png'), fullPage: true });
  await page.locator('[data-composer-stop]').last().click();
  await expect(tool).toBeHidden();
  await page.locator('[data-retry-attempt]').click();
  await expect(page.locator(active).last()).toHaveText('Searching the web…');
  expect(await page.evaluate(() => window.sent.map(item => ({ query: item.query, source: item.source })))).toEqual([
    { query: 'Find movie recommendations', source: 'send' }, { query: 'Find movie recommendations', source: 'send' }
  ]);
  await page.locator('[data-composer-stop]').last().click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('real Poolday chat session runs unified web_search exchange, distinguishes phases, persists citations, and refuses unapproved model queries', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(async () => {
    const { mountPoolday } = await import('/ui/react/app.js');
    const { createChatSession, CANONICAL_CHAT_MODELS, SEARCH_ROUTE } = await import('/host/chat-session.js');
    const { createExecutionPolicy, plaintextExecutionRoute, bindExecutionRoute } = await import('/vendor/reploid/chat/execution-policy.js');
    const { createFixedSearchProvider, createLexicalSupportChecker } = await import('/vendor/reploid/retrieval/index.js');

    const model = CANONICAL_CHAT_MODELS[0];
    const providerId = 'peer:' + '5'.repeat(24);
    const docs = [{ id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: 'The Eiffel Tower in Paris was completed in 1889.' }];
    const fixed = createFixedSearchProvider({ documents: docs, now: () => 1760000000000 });
    const log = [];
    let mode = 'approved';
    let callGate = null;
    let searchGate = null;
    const retrieval = {
      routes: {
        [SEARCH_ROUTE]: {
          permission: 'search-answer',
          provider: {
            ...fixed,
            searchProvider: 'brave',
            async search(query, ...rest) {
              log.push(`search:${query}`);
              if (searchGate) await searchGate.promise;
              return fixed.search(query, ...rest);
            }
          },
          extractor: fixed,
          supportChecker: createLexicalSupportChecker()
        }
      }
    };
    const swarm = {
      getState: () => ({
        sharing: false,
        introductionState: 'connected',
        consumer: {
          connectionState: 'connected',
          peers: [{
            peerId: 'conn-1', model: model.id, modelIdentity: model.identity,
            identityProtocol: 1, admissionProtocol: 2, readiness: 'ready', hasInference: true, availableSlots: 1
          }],
          connections: [{ id: 'conn-1', phase: 'connected', channelState: 'open' }]
        }
      }),
      verifyPeerIdentity: async () => providerId,
      connect: async () => {},
      hasProvider: () => true,
      async generate(messages, controls) {
        const request = { model, privacy: controls.privacy };
        const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [providerId] }));
        const preview = {
          id: 'preview-' + crypto.randomUUID(), operation: 'generate', disclosure: 'public',
          providerId: 'conn-1', recipientIdentity: providerId, modelId: model.id, modelIdentity: model.identity,
          adapterIdentities: [], privacyBinding, expiresAt: Date.now() + 60000
        };
        if (!await controls.approve(preview)) throw Error('Declined');
        await controls.record({ stage: 'approved', preview });
        const asking = messages[0]?.role === 'system' && messages[0].content.includes('<tools>');
        if (asking) {
          controls.onPhase?.('thinking');
          if (callGate) await callGate.promise;
          log.push('model:call');
          const query = mode === 'unapproved' ? 'unapproved rewritten query' : messages.at(-1).content;
          const content = `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(query)}}}\n</tool_call>`;
          controls.onPartial(content);
          return { model: model.id, modelIdentity: model.identity, provider: 'doppler', peerId: 'conn-1', adapterIdentities: [], content };
        }
        controls.onPhase?.('writing');
        log.push('model:answer');
        const answer = 'The Eiffel Tower was completed in 1889 [1].';
        controls.onPartial(answer);
        return { model: model.id, modelIdentity: model.identity, provider: 'doppler', peerId: 'conn-1', adapterIdentities: [], content: answer };
      }
    };
    const session = createChatSession({ storage: localStorage, models: [model], swarm, retrieval });
    session.setRemoteAnswersEnabled(true);
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    session.createThread({ model, privacy, executionLocation: 'network' });
    const search = { available: () => true, state: () => ({ state: 'ready', provider: 'brave' }), subscribe: fn => { fn(); return () => {}; }, refresh() {} };
    mountPoolday(document.querySelector('#fixture'), { host: { chat: session, search, close: () => session.close() } });
    window.searchJourney = {
      session,
      log,
      setMode: next => { mode = next; },
      holdCall: () => { callGate = Promise.withResolvers(); },
      releaseCall: () => { callGate?.resolve(); callGate = null; },
      holdSearch: () => { searchGate = Promise.withResolvers(); },
      releaseSearch: () => { searchGate?.resolve(); searchGate = null; }
    };
  });

  // 1. Approved model web_search exchange: model Thinking during tool call -> observed Searching the web -> cited answer.
  await page.evaluate(() => { window.searchJourney.holdCall(); window.searchJourney.holdSearch(); });
  await expect(page.locator('[data-search-toggle]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('When was the Eiffel Tower completed?');
  await page.locator('[data-composer-send]').click();
  const activeTrigger = page.locator('[data-message-role="assistant"] [data-execution-activity][data-active] [data-execution-trigger]').last();
  await expect(activeTrigger).toHaveText('Thinking');
  await page.evaluate(() => window.searchJourney.releaseCall());
  await expect(activeTrigger).toHaveText('Searching the web…');
  await page.evaluate(() => window.searchJourney.releaseSearch());
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('1889');
  await expect(page.locator('[data-source-reference]').first()).toBeVisible();
  expect(await page.evaluate(() => window.searchJourney.log)).toEqual([
    'model:call', 'search:When was the Eiffel Tower completed?', 'model:answer'
  ]);
  expect(await page.evaluate(() => window.searchJourney.session.getState().activeThread.attempts.at(-1).toolCall))
    .toMatchObject({ name: 'web_search', origin: 'model', transport: 'text', status: 'completed' });

  // 2. Model-proposed unapproved query is refused before searching.
  await page.evaluate(() => { window.searchJourney.log.length = 0; window.searchJourney.setMode('unapproved'); });
  await expect(page.locator('[data-search-toggle]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('When was the Eiffel Tower completed?');
  await page.locator('[data-composer-send]').click();
  await expect(page.locator('[data-message-role="assistant"] [data-system-status]').last())
    .toContainText('the query differs from the one allowed for this answer');
  expect(await page.evaluate(() => window.searchJourney.log)).toEqual(['model:call']);
  expect(await page.evaluate(() => window.searchJourney.session.getState().activeThread.attempts.at(-1).toolCall))
    .toMatchObject({ origin: 'model', proposedQuery: 'unapproved rewritten query', status: 'denied' });
  expect(errors).toEqual([]);
});

test('changed runtime passes the actual browser Verification Worker', async ({ page }, info) => {
  const paths = ['host/chat-session.js', 'host/decisions/conversation-controller.js', 'ui/pool-home/execution-activity.js',
    'ui/pool-home/message-list.js', 'ui/pool-home/remote-permission.js', 'vendor/reploid/chat/search-permission.js'];
  const snapshot = Object.fromEntries(await Promise.all(paths.map(async name => ['/' + name, await readServedText(name)])));
  const result = await page.evaluate(snapshot => new Promise((resolve, reject) => {
    const worker = new Worker('/core/verification-worker.js');
    const timer = setTimeout(() => { worker.terminate(); reject(Error('Verification timeout')); }, 15000);
    worker.onmessage = event => { clearTimeout(timer); worker.terminate(); resolve(event.data); };
    worker.onerror = event => { clearTimeout(timer); worker.terminate(); reject(Error(event.message)); };
    worker.postMessage({ type: 'VERIFY', snapshot });
  }), snapshot);
  await info.attach('verification-worker.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  expect(result.errors).toEqual([]); expect(result.passed).toBe(true);
});

  });
}
