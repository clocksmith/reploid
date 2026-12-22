// CUJ-06: Tool calling, change passports, and approvals (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { checkAbsentModel, checkBlockedPages, checkHostedRoute, checkLocalAgent, checkLocalModel, checkLocalPages, checkSingleSite } from "./local-browser.js";
import { readFile } from "node:fs/promises";
import { readServedText, readServedHarnessFile } from "../helpers/served-browser-files.js";
import { resolveServedFile } from "../../server/browser-roots.js";
import { getToolNamesForMode } from "../../self/config/tool-surfaces.js";
import { LAB_UPGRADE_TOOL_SURFACE_IDS } from "../../self/config/lab-upgrades.js";
import { LAB_ROUTE_CASES, awakenWithoutGoal, bootLegacyLabInstance, bootRouteWithServiceWorker, executeToolResult, readInstanceVfs, sanitizeInstanceId, selectLabUpgradeBeforeBoot } from "./reploid-lab-helpers.js";

test("local browser follows public links between sites without prompts and goes back @ui", checkLocalPages);
test("local browser can still restrict links to the starting site @ui", checkSingleSite);
test("local browser accepts current link IDs and cancels a connected agent @ui", checkLocalAgent);
test("local browser makes a loopback model call and quotes only page text @ui", checkLocalModel);
test("local browser reports CORS and redirect failures and cancels loading @ui", checkBlockedPages);
test("local browser keeps manual navigation when inference is unavailable @ui", checkAbsentModel);
test("local browser opens at the hosted route without an inference connection @ui", checkHostedRoute);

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
  await page.goto(origin + '/?view=chat');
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
  await expect(tool).toBeVisible();
  await page.evaluate(() => window.progress({ stage: 'extraction', completed: 2, total: 4, available: 1 }));
  await expect(tool).toHaveText('Reading search results · 2 of 4 pages');
  await page.screenshot({ path: info.outputPath('tool-loader.png'), fullPage: true });
  await page.locator('[data-composer-stop]').last().click();
  await expect(tool).toBeHidden();
  await page.locator('[data-retry-attempt]').click();
  await expect(page.locator(active).last()).toBeVisible();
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
  await expect(activeTrigger).toBeVisible();
  await page.evaluate(() => window.searchJourney.releaseCall());
  await page.evaluate(() => window.searchJourney.releaseSearch());
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('1889');
  await expect(page.locator('[data-source-reference]').first()).toBeVisible();
  expect(await page.evaluate(() => window.searchJourney.log)).toEqual([
    'model:call', 'search:When was the Eiffel Tower completed?', 'model:answer'
  ]);
  expect(await page.evaluate(() => window.searchJourney.session.getState().activeThread.attempts.at(-1).toolCall))
    .toMatchObject({ name: 'web_search', origin: 'model', transport: 'text', status: 'completed' });

  // 2. A model-reworded automatic query is not sent: the search uses the person's own message.
  await page.evaluate(() => { window.searchJourney.log.length = 0; window.searchJourney.setMode('unapproved'); });
  await expect(page.locator('[data-search-toggle]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('When was the Eiffel Tower completed?');
  await page.locator('[data-composer-send]').click();
  await expect.poll(() => page.evaluate(() => window.searchJourney.session.getState().activeThread.attempts.at(-1).toolCall?.status)).toBe('completed');
  expect(await page.evaluate(() => window.searchJourney.log.filter(entry => entry.startsWith('search:'))))
    .toEqual(['search:When was the Eiffel Tower completed?']);
  expect(await page.evaluate(() => window.searchJourney.session.getState().activeThread.attempts.at(-1).toolCall))
    .toMatchObject({ origin: 'model', proposedQuery: 'unapproved rewritten query', query: 'When was the Eiffel Tower completed?', status: 'completed' });
  expect(errors).toEqual([]);
});

test('Zero and X runtime files pass the actual browser Verification Worker', async ({ page }, info) => {
  // Only files the agent's VFS holds are its candidates (scripts/build-vfs-manifest.js); Poolday's own files are not.
  const paths = ['vendor/reploid/chat/search-permission.js', 'core/tool-runner.js', 'tools/WriteFile.js', 'tools/Promote.js'];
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

  test.describe("tool-calling-smoke", () => {


const toolCandidateCode = `
export const tool = {
  name: 'ContractProbeTool',
  description: 'Contract probe',
  activation: {
    checks: [{ name: 'returns ok', args: {}, expected: { ok: true } }]
  },
  inputSchema: { type: 'object', properties: {} }
};

export default async function() {
  return { ok: true };
}
`;

const rejectedToolCandidateCode = `
export const tool = {
  name: 'RejectedProbeTool',
  description: 'Rejected contract probe',
  activation: {
    checks: [{ name: 'returns ok', args: {}, expected: { ok: true } }]
  },
  inputSchema: { type: 'object', properties: {} }
};

export default async function() {
  return { ok: false };
}
`;

test.describe('tool calling smoke', () => {
  for (const routeCase of LAB_ROUTE_CASES) {
    test(`${routeCase.route} tools return typed results and enforce route boundaries`, async ({ page }, testInfo) => {
      const instanceId = sanitizeInstanceId(`tool-contract-${routeCase.label}-${testInfo.project.name}-${Date.now()}`);
      const sourcePath = `/shadow/tool-contract-${routeCase.label}.txt`;
      const directoryPath = `/shadow/tool-contract-${routeCase.label}`;
      const copyPath = `${directoryPath}/copy.txt`;
      const movedPath = `${directoryPath}/moved.txt`;

      await bootLegacyLabInstance(page, routeCase.mode, instanceId);
      await awakenWithoutGoal(page);

      if (routeCase.requiredTools.length === 1 && routeCase.requiredTools[0] === 'CreateTool') {
        const initialTools = await page.evaluate(() => window.REPLOID.toolRunner.list());
        expect(initialTools).toEqual(['CreateTool']);
        for (const toolName of routeCase.requiredTools) {
          expect(initialTools, `${routeCase.route} tool ${toolName}`).toContain(toolName);
        }
        for (const toolName of routeCase.forbiddenTools) {
          expect(initialTools, `${routeCase.route} forbidden tool ${toolName}`).not.toContain(toolName);
        }

        const readBeforeCreate = await executeToolResult(page, 'ReadFile', { path: '/self/boot-spec.js' });
        expect(readBeforeCreate.ok).toBe(false);
        expect(readBeforeCreate.message).toMatch(/Tool (not found|not available)/);

        const rejectedTool = await executeToolResult(page, 'CreateTool', {
          name: 'RejectedProbeTool',
          code: rejectedToolCandidateCode
        });
        expect(rejectedTool.ok).toBe(false);
        expect(rejectedTool.message).toContain('activation check returns ok failed');

        const rejectedState = await page.evaluate(async () => ({
          evidence: JSON.parse(await window.REPLOID.vfs.read('/artifacts/RejectedProbeTool-evidence.json')),
          targetExists: await window.REPLOID.vfs.exists('/self/tools/RejectedProbeTool.js'),
          toolLoaded: window.REPLOID.toolRunner.has('RejectedProbeTool')
        }));
        expect(rejectedState).toMatchObject({
          evidence: {
            validationPassed: true,
            activationChecksPassed: false,
            replayPassed: false,
            activated: false,
            failure: { stage: 'activation_checks' }
          },
          targetExists: false,
          toolLoaded: false
        });

        const createTool = await executeToolResult(page, 'CreateTool', {
          name: 'ContractProbeTool',
          code: toolCandidateCode
        });
        expect(createTool.ok).toBe(true);
        expect(createTool.value).toMatchObject({
          success: true,
          name: 'ContractProbeTool',
          path: '/shadow/tools/ContractProbeTool.js',
          staged: true,
          activated: true,
          targetPath: '/self/tools/ContractProbeTool.js',
          validationPassed: true,
          activationChecksPassed: true,
          replayPassed: true,
          toolLoaded: true
        });

        const activationEvidence = await page.evaluate(async () => {
          const content = await window.REPLOID.vfs.read('/artifacts/ContractProbeTool-evidence.json');
          return JSON.parse(content);
        });
        expect(activationEvidence).toMatchObject({
          schema: 'reploid.zero.createToolEvidence.v3',
          validationPassed: true,
          activationChecksPassed: true,
          replayPassed: true,
          activated: true,
          checks: {
            activation: {
              executed: true,
              passed: true
            },
            replay: {
              executed: true,
              matchesActivationTranscript: true,
              passed: true
            }
          }
        });

        const probeRun = await executeToolResult(page, 'ContractProbeTool', {});
        expect(probeRun).toMatchObject({
          ok: true,
          value: { ok: true }
        });

        const afterCreate = await page.evaluate(() => window.REPLOID.toolRunner.list());
        expect(afterCreate).toEqual(expect.arrayContaining(['CreateTool', 'ContractProbeTool']));
        return;
      }

      const listed = await executeToolResult(page, 'ListTools');
      expect(listed.ok).toBe(true);
      for (const toolName of routeCase.requiredTools) {
        expect(listed.value, `${routeCase.route} tool ${toolName}`).toContain(toolName);
      }
      for (const toolName of routeCase.forbiddenTools) {
        expect(listed.value, `${routeCase.route} forbidden tool ${toolName}`).not.toContain(toolName);
      }

      const readSeed = await executeToolResult(page, 'ReadFile', { path: '/self/boot-spec.js' });
      expect(readSeed.ok).toBe(true);
      expect(readSeed.value.content).toContain('SELF_BOOT_SPEC');

      const write = await executeToolResult(page, 'WriteFile', { path: sourcePath, content: 'alpha' });
      expect(write.ok).toBe(true);

      const editMiss = await executeToolResult(page, 'EditFile', {
        path: sourcePath,
        patch: [{ find: 'not-present', replace: 'beta' }]
      });
      expect(editMiss.ok).toBe(true);
      expect(editMiss.value.changed).toBe(false);

      const preserved = await executeToolResult(page, 'ReadFile', { path: sourcePath });
      expect(preserved.value.content).toBe('alpha');

      if (listed.value.includes('MakeDirectory')) {
        const mkdir = await executeToolResult(page, 'MakeDirectory', { path: directoryPath });
        expect(mkdir.ok).toBe(true);

        const copy = await executeToolResult(page, 'CopyFile', { source: sourcePath, target: copyPath });
        expect(copy.ok).toBe(true);
        const move = await executeToolResult(page, 'MoveFile', { source: copyPath, target: movedPath });
        expect(move.ok).toBe(true);
        const movedRead = await executeToolResult(page, 'ReadFile', { path: movedPath });
        expect(movedRead.value.content).toBe('alpha');

        const list = await executeToolResult(page, 'ListFiles', { path: directoryPath, recursive: true });
        expect(list.ok).toBe(true);
        expect(list.value).toContain(movedPath);
      } else {
        const mkdir = await executeToolResult(page, 'MakeDirectory', { path: directoryPath });
        expect(mkdir.ok).toBe(false);
        expect(mkdir.message).toMatch(/Tool (not found|not available)/);
      }

      const createTool = await executeToolResult(page, 'CreateTool', {
        name: 'ContractProbeTool',
        code: toolCandidateCode
      });
      expect(createTool.ok).toBe(true);
      if (routeCase.route === '/zero') {
        expect(createTool.value).toMatchObject({
          success: true,
          name: 'ContractProbeTool',
          path: '/shadow/tools/ContractProbeTool.js',
          staged: true,
          activated: true,
          targetPath: '/self/tools/ContractProbeTool.js',
          validationPassed: true,
          toolLoaded: true
        });
      } else {
        expect(createTool.value).toMatchObject({
          success: true,
          name: 'ContractProbeTool',
          path: '/shadow/tools/ContractProbeTool.js',
          staged: true,
          toolLoaded: false
        });
      }

      const toolNamesAfterCreate = await executeToolResult(page, 'ListTools');
      if (routeCase.route === '/zero') {
        expect(toolNamesAfterCreate.value).toContain('ContractProbeTool');
      } else {
        expect(toolNamesAfterCreate.value).not.toContain('ContractProbeTool');
      }

      const badLoad = await executeToolResult(page, 'LoadModule', { path: '/shadow/tools/ContractProbeTool.js' });
      expect(badLoad.ok).toBe(false);
      expect(badLoad.message).toContain('promoted /self paths');

      const blockedSelfWrite = await executeToolResult(page, 'WriteFile', {
        path: '/self/tools/ContractProbeTool.js',
        content: toolCandidateCode
      });
      expect(blockedSelfWrite.ok).toBe(false);

      const blockedSelfEdit = await executeToolResult(page, 'EditFile', {
        path: '/self/tools/ContractProbeTool.js',
        content: toolCandidateCode,
        create: true
      });
      expect(blockedSelfEdit.ok).toBe(false);

      const badArgs = await executeToolResult(page, 'ReadFile', {});
      expect(badArgs.ok).toBe(false);
      expect(badArgs.message).toContain('Missing path');

      if (routeCase.route === '/zero') {
        const forbidden = await executeToolResult(page, 'SpawnWorker', {});
        expect(forbidden.ok).toBe(false);
        expect(forbidden.message).toMatch(/Tool (not found|not available)/);
      }
    });
  }

  test('fresh /x at spark activates verified tools inside Zero capsule without the legacy kernel', async ({ page }, testInfo) => {
    const instanceId = sanitizeInstanceId(`tool-contract-x-capsule-${testInfo.project.name}-${Date.now()}`);
    await bootRouteWithServiceWorker(page, '/x', instanceId);
    await expect(page.locator('.zero-capsule h1')).toHaveText('X');
    await expect(page.locator('#zero-upgrade-level')).toHaveValue('spark');

    const capsuleResult = await page.evaluate(async ({ candidate, rejected }) => {
      const { openZeroStore } = await import('/zero/store.js');
      const { createZeroTools } = await import('/zero/tools.js');
      const store = await openZeroStore();
      const source = JSON.parse(await store.read('/zero/source.json'));
      const tools = await createZeroTools({ VFS: store, source });
      try {
        const schemasBefore = tools.schemas().map(item => item.function.name);
        let rejectedMessage = null;
        try {
          await tools.execute('CreateTool', { name: 'RejectedProbeTool', code: rejected });
        } catch (error) {
          rejectedMessage = error.message;
        }
        const created = await tools.execute('CreateTool', { name: 'ContractProbeTool', code: candidate });
        const executed = await tools.execute('ContractProbeTool', {});
        const schemasAfter = tools.schemas().map(item => item.function.name);
        return { schemasBefore, rejectedMessage, created, executed, schemasAfter };
      } finally {
        tools.dispose();
        store.close();
      }
    }, { candidate: toolCandidateCode, rejected: rejectedToolCandidateCode });

    expect(capsuleResult.schemasBefore).toEqual(['CreateTool']);
    expect(capsuleResult.rejectedMessage).toContain('activation check returns ok failed');
    expect(capsuleResult.created).toMatchObject({
      success: true,
      name: 'ContractProbeTool',
      activated: true,
      targetPath: '/self/tools/ContractProbeTool.js',
      replayPassed: true
    });
    expect(capsuleResult.executed).toEqual({ ok: true });
    expect(capsuleResult.schemasAfter).toEqual(['CreateTool', 'ContractProbeTool']);

    const files = await readInstanceVfs(page, 'x', instanceId);
    expect(JSON.parse(files['/artifacts/ContractProbeTool-evidence.json']).schema)
      .toBe('reploid.zero.createToolEvidence.v3');
  });

  test('/x upgraded to reflection exposes file and promotion tools and stages CreateTool', async ({ page }, testInfo) => {
    const instanceId = sanitizeInstanceId(`tool-contract-x-reflection-${testInfo.project.name}-${Date.now()}`);
    const sourcePath = `/shadow/tool-contract-x-reflection.txt`;
    const directoryPath = `/shadow/tool-contract-x-reflection`;
    const copyPath = `${directoryPath}/copy.txt`;
    const movedPath = `${directoryPath}/moved.txt`;
    const expectedTools = getToolNamesForMode('x', {
      surfaceIds: LAB_UPGRADE_TOOL_SURFACE_IDS.reflection,
      hasToolWriter: true,
      hasSubstrateLoader: true
    });

    await selectLabUpgradeBeforeBoot(page, instanceId, 'reflection');
    await bootRouteWithServiceWorker(page, '/x', instanceId);
    await awakenWithoutGoal(page);

    const listed = await executeToolResult(page, 'ListTools');
    expect(listed.ok).toBe(true);
    for (const toolName of expectedTools) {
      expect(listed.value, `/x reflection tool ${toolName}`).toContain(toolName);
    }

    const readSeed = await executeToolResult(page, 'ReadFile', { path: '/self/boot-spec.js' });
    expect(readSeed.ok).toBe(true);
    expect(readSeed.value.content).toContain('SELF_BOOT_SPEC');

    const write = await executeToolResult(page, 'WriteFile', { path: sourcePath, content: 'alpha' });
    expect(write.ok).toBe(true);

    const editMiss = await executeToolResult(page, 'EditFile', {
      path: sourcePath,
      patch: [{ find: 'not-present', replace: 'beta' }]
    });
    expect(editMiss.ok).toBe(true);
    expect(editMiss.value.changed).toBe(false);

    const mkdir = await executeToolResult(page, 'MakeDirectory', { path: directoryPath });
    expect(mkdir.ok).toBe(true);
    const copy = await executeToolResult(page, 'CopyFile', { source: sourcePath, target: copyPath });
    expect(copy.ok).toBe(true);
    const move = await executeToolResult(page, 'MoveFile', { source: copyPath, target: movedPath });
    expect(move.ok).toBe(true);
    const movedRead = await executeToolResult(page, 'ReadFile', { path: movedPath });
    expect(movedRead.value.content).toBe('alpha');

    const createTool = await executeToolResult(page, 'CreateTool', {
      name: 'ContractProbeTool',
      code: toolCandidateCode
    });
    expect(createTool.ok).toBe(true);
    expect(createTool.value).toMatchObject({
      success: true,
      name: 'ContractProbeTool',
      path: '/shadow/tools/ContractProbeTool.js',
      staged: true,
      toolLoaded: false
    });

    const toolNamesAfterCreate = await executeToolResult(page, 'ListTools');
    expect(toolNamesAfterCreate.value).not.toContain('ContractProbeTool');

    const badLoad = await executeToolResult(page, 'LoadModule', { path: '/shadow/tools/ContractProbeTool.js' });
    expect(badLoad.ok).toBe(false);
    expect(badLoad.message).toContain('promoted /self paths');

    const unpromotedLoad = await executeToolResult(page, 'LoadModule', { path: '/self/tools/MissingReceiptTool.js' });
    expect(unpromotedLoad.ok).toBe(false);

    const blockedSelfWrite = await executeToolResult(page, 'WriteFile', {
      path: '/self/tools/ContractProbeTool.js',
      content: toolCandidateCode
    });
    expect(blockedSelfWrite.ok).toBe(false);
  });
});

  });

test('Zero asks a Node server that ?server= names, over HTTP, with no network connection of its own', async ({ page, baseURL }, testInfo) => {
  const { createServer } = await import('node:http');
  const { createTextApi } = await import('../../server/text-api.js');
  const { createExecutionPolicy } = await import('../../packages/reploid/src/chat/execution-policy.js');
  const zeroConfig = JSON.parse(await readFile(new URL('../../self/zero/config.json', import.meta.url), 'utf8'));
  const [served] = zeroConfig.models;
  const asked = [];
  const api = createTextApi({ production: false, allowUnbilledTest: true, authorize: async () => true, authenticate: async () => ({ subject: 'zero-page' }),
    inference: { origins: [new URL(baseURL).origin] },
    executionPolicyFor: () => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }),
    participant: { executionClass: 'public-pool', getState: () => ({ models: [{ id: served.id, identity: served.identity, availability: 'ready' }] }),
      // A stand-in for one other computer: it binds the route it would send on, as a real requester does, then answers.
      async generate(request, controls) {
        asked.push(request.model.id);
        const approved = await controls.requestApproval({ threadId: request.threadId, attemptId: request.attemptId, modelId: served.id,
          modelIdentity: served.identity, adapterIdentities: [], providerId: 'answering-computer', recipients: ['answering-computer'],
          input: { messages: request.messages }, privacyBinding: { routeId: 'route-node-server-test', policyId: 'policy-node-server-test',
          policy: request.privacy, route: { backend: 'doppler-plaintext/v1', protocol: null, modelId: served.id, modelIdentity: served.identity,
            adapterIdentities: [], hops: [{ placement: 'remote', recipient: 'answering-computer', disclosure: 'plaintext' }] } } });
        if (approved !== true) throw new Error('The test route was not approved');
        const content = 'The Node server answered this goal.';
        return { model: served.id, modelIdentity: served.identity, provider: 'doppler', adapterIdentities: [], content,
          completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 7, generatedTokenCount: 6, stopReason: 'eos-token' } };
      } } });
  const server = createServer(api.handle);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const nodeServer = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  page.on('websocket', socket => sockets.push(socket.url()));
  try {
    const instanceId = sanitizeInstanceId(`zero-node-server-${testInfo.project.name}-${Date.now()}`);
    await page.goto(`/zero?instance=${encodeURIComponent(instanceId)}&server=${encodeURIComponent(nodeServer)}`);
    await page.locator('#zero-prompt').fill('Say hello.');
    await page.locator('.zero-composer button[type="submit"]').click();
    await expect(page.locator('.zero-messages')).toContainText('The Node server answered this goal.', { timeout: 30000 });
    expect(asked).toContain(served.id);
    expect(sockets).toEqual([]);
  } finally {
    await api.close(); server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); });
  }
});
