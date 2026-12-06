#!/usr/bin/env node
/* global chrome */
/**
 * The search extension in a real browser: Chromium loads extensions/web-search unpacked, opens Poolday from a
 * running local server, and a web_search call goes through the real extension to the real search service.
 *
 *   npm start                                    # in another shell, serving this checkout
 *   node tests/fixtures/browser-search-extension-physical.js [http://localhost:8000]
 *
 * Real: the page's own product host and Settings, the extension (service worker, popup, storage), the connection
 * between them, the chat session's per-answer permission and tool authorization, the retrieval pipeline, and the
 * network (the search service and its pages, so this needs internet access).
 * Scripted: the model. No model is loaded and no GPU device is opened; a stand-in names the tool when offered it
 * and quotes the first passage it is given. The conversation over that stand-in is built in the page from the
 * shipped host modules, the way tests/e2e/cuj-02-ask-and-models.spec.js builds its session.
 *
 * Needs Playwright's full Chromium (`npx playwright install chromium`): the headless shell cannot load extensions.
 * Prints one JSON report and exits 1 when a check fails. Not part of CI.
 */
import { chromium } from 'playwright';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = (process.argv[2] || 'http://localhost:8000').replace(/\/$/, '');
const extensionPath = fileURLToPath(new URL('../../extensions/web-search', import.meta.url));
const QUERY = 'Eiffel Tower';
const report = { base, checks: [] };
const check = (name, ok, detail = null) => {
  report.checks.push({ name, ok: ok === true, ...(detail === null ? {} : { detail }) });
  if (ok !== true) throw new Error(`Check failed: ${name}`);
};

/** One search-backed answer by the scripted model, through the shipped session, route and attachment. */
async function ask(page, query) {
  return page.evaluate(async query => {
    const { createChatSession, CANONICAL_CHAT_MODELS, BROWSER_SEARCH_ROUTE } = await import('/host/chat-session.js');
    const { createBrowserSearch, configuredSearchExtension } = await import('/host/browser-search.js');
    const { createDeviceSearch } = await import('/host/device-search.js');
    const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const browser = createBrowserSearch({ extensionId: configuredSearchExtension(), storage: localStorage });
    const started = Date.now();
    while (!browser.state().attached && Date.now() - started < 5000) await new Promise(resolve => setTimeout(resolve, 50));
    const route = createDeviceSearch({ access: browser.access, accessServer: browser.server, searchProvider: browser.searchProvider,
      failure: browser.failure, enabled: browser.enabled, server: () => browser.server });
    const model = CANONICAL_CHAT_MODELS[0], turns = [];
    // The scripted model: offered the tool it calls it with the latest message; given sources it quotes the first.
    const service = { async open(options) {
      return { loaded: true, modelId: options.source, manifestHash: model.identity.slice(7), resetGenerationState() {},
        async *stream(messages) {
          const response = messages.find(message => message.content.includes('<tool_response>'))?.content ?? null;
          const offered = !response && messages[0].role === 'system' && messages[0].content.includes('<tools>');
          turns.push(offered ? 'call' : 'answer');
          const passage = response?.split('\n[1] ')[1]?.split('\n')[2] ?? '';
          const text = offered ? `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(messages.at(-1).content)}}}\n</tool_call>`
            : `${passage.split(/(?<=\.)\s/)[0]} [1]`;
          yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text };
          yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: text };
        } };
    }, async close() {} };
    const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
    const session = createChatSession({ storage, service, automaticSearchAllowed: name => name === BROWSER_SEARCH_ROUTE && route.qualified(),
      retrieval: { routes: { [BROWSER_SEARCH_ROUTE]: { provider: route.provider, extractor: route.extractor, permission: 'search-answer', available: route.qualified } } } });
    try {
      const state = browser.state(), preferred = session.preferredSearchRoute();
      if (!preferred) return { state, preferred, turns };
      const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [state.service.origin] } });
      const thread = session.createThread({ model, privacy, executionLocation: 'local' });
      const allowed = await session.searchPermissionRequest({ model, sharingScope: 'local', route: preferred });
      const attempt = await session.send(thread, query, [], { search: { ...allowed, mode: 'auto' } });
      return { state, preferred, turns, permission: { searchProvider: allowed.searchProvider, searchServer: allowed.searchServer },
        status: attempt.status, error: attempt.error ?? null, toolCall: { origin: attempt.toolCall?.origin, status: attempt.toolCall?.status },
        retrieval: { outcome: attempt.retrieval?.outcome, error: attempt.retrieval?.error ?? null, provider: attempt.retrieval?.provider?.id,
          sources: (attempt.retrieval?.sources ?? []).map(source => ({ number: source.number, url: source.url, title: source.title, origin: source.passageOrigin,
            passage: source.passage.slice(0, 160), documentBytes: source.document?.bytes })),
          citations: attempt.retrieval?.verification?.claimSupport?.summary ?? null },
        hops: (attempt.auxiliaryBindings ?? []).map(binding => [binding.path.operation, ...binding.path.hops.map(hop => hop.recipient)]),
        answer: session.getState().activeThread?.messages.at(-1)?.content ?? null, after: browser.state() };
    } finally { await session.close(); browser.close(); }
  }, query);
}

const userDataDir = mkdtempSync(path.join(tmpdir(), 'reploid-search-extension-'));
const context = await chromium.launchPersistentContext(userDataDir, { channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--disable-gpu'] });
let failed = null;
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(worker.url()).host;
  report.extensionId = extensionId;
  // Every request the extension's worker makes, recorded inside the worker itself.
  await worker.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.requests = [];
    globalThis.fetch = (...args) => { globalThis.requests.push(String(args[0])); return original(...args); };
  });
  const requests = () => worker.evaluate(() => globalThis.requests.slice());
  const hasHostPermission = () => worker.evaluate(() => chrome.permissions.contains({ origins: ['https://en.wikipedia.org/*'] }));
  check('no host permissions are held before Allow', (await hasHostPermission()) === false);
  await context.addInitScript(id => { if (location.protocol.startsWith('http')) globalThis.REPLOID_SEARCH_EXTENSION_ID = id; }, extensionId);

  // The real page and its own product host: the route is listed in Settings, off, with the reason.
  const page = await context.newPage();
  await page.goto(`${base}/`);
  await page.locator('[data-chat-workspace]').waitFor({ timeout: 30000 });
  await page.locator('[data-workspace-view="settings"]:visible').first().click();
  await page.locator('[data-settings-advanced] > summary').click();
  const toggle = page.locator('[data-browser-search-toggle]'), control = toggle.getByRole('switch');
  await toggle.waitFor();
  const status = () => toggle.locator('.pool-row-status').innerText();
  report.settingsBeforeAllow = await status();
  check('Settings lists the route, disabled, before the site is allowed', await control.isDisabled(), report.settingsBeforeAllow);

  // Not allowed yet: no route, and the extension refuses a page that asks it directly.
  const before = await ask(page, QUERY);
  check('no search route before the site is allowed in the extension', before.preferred === null && before.state.granted === false, before.state);
  const direct = await page.evaluate(id => new Promise(resolve => {
    const port = chrome.runtime.connect(id, { name: 'reploid.browser-search/v1' });
    port.onMessage.addListener(message => { if (message.type === 'result') { port.disconnect(); resolve(message); } });
    port.postMessage({ type: 'search', id: 'direct', query: 'Eiffel Tower', maxResults: 2 });
  }), extensionId);
  check('the extension refuses a direct request without an allowance', direct.ok === false && direct.code === 'not-allowed', direct);
  check('nothing reached the network before the allowance', (await requests()).length === 0, await requests());

  // The extension's own page: the disclosure is on screen above the Allow button.
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const item = popup.locator(`li[data-origin="${new URL(base).origin}"]`), allow = item.locator('button[data-action="allow"]');
  await allow.waitFor();
  report.extensionDisclosure = await popup.locator('#disclosure').innerText();
  const [disclosureBox, allowBox] = [await popup.locator('#disclosure').boundingBox(), await allow.boundingBox()];
  check('the extension shows its disclosure above the Allow button', await popup.locator('#disclosure').isVisible() && disclosureBox.y + disclosureBox.height <= allowBox.y,
    report.extensionDisclosure);
  // Stub permissions.request to exercise app denial cleanup (Chrome's native denial dialog is not driven here).
  const denied = await popup.evaluate(async () => {
    const orig = chrome.permissions.request;
    chrome.permissions.request = async () => false;
    try {
      document.querySelector('button[data-action="allow"]').click();
      await new Promise(resolve => setTimeout(resolve, 100));
      return chrome.storage.local.get(['grants', 'allowing']);
    } finally { chrome.permissions.request = orig; }
  });
  check('stubbed permission denial leaves grants empty and clears allowing intent',
    Object.keys(denied.grants || {}).length === 0 && !denied.allowing, denied);
  await allow.click();
  await item.locator('button[data-action="remove"]').waitFor();
  check('Wikipedia host permission is granted after Allow', (await hasHostPermission()) === true);
  await popup.close();

  // Back in Poolday: the switch now shows who receives the query and the pages, and can be turned on.
  await page.bringToFront();
  await page.waitForFunction(() => !document.querySelector('[data-browser-search-toggle] [role="switch"]').disabled, null, { timeout: 10000 });
  report.settingsDisclosure = await status();
  check('Settings names the search service before the switch is turned on', report.settingsDisclosure.includes('en.wikipedia.org') && await control.getAttribute('aria-checked') === 'false',
    report.settingsDisclosure);
  check('allowed but not turned on: still no search route', (await ask(page, QUERY)).preferred === null);
  await control.click();
  await page.waitForFunction(() => document.querySelector('[data-browser-search-toggle] [role="switch"]').getAttribute('aria-checked') === 'true');
  check('nothing reached the network before a search was asked for', (await requests()).length === 0, await requests());

  // The scripted model calls web_search; the real extension searches and reads the pages.
  const answered = await ask(page, QUERY);
  report.answered = answered;
  report.requests = await requests();
  check('the session selects the extension route with no search server set', answered.preferred === 'browser-search', answered.preferred);
  check('the permission names the route and the real search service', answered.permission?.searchProvider === 'device-browser-extension' && answered.permission.searchServer === 'en.wikipedia.org', answered.permission);
  check('the model named the tool, then answered from the sources', answered.status === 'completed' && answered.toolCall.origin === 'model' && answered.turns.join() === 'call,answer',
    { status: answered.status, error: answered.error, turns: answered.turns });
  check('passages extracted from pages the extension read came back numbered', answered.retrieval.outcome === 'retrieved' && answered.retrieval.sources.length > 0
    && answered.retrieval.sources.every(source => source.origin === 'extract' && source.url.startsWith('https://en.wikipedia.org/wiki/') && source.passage.length > 0), answered.retrieval);
  check('the answer cites a returned passage', / \[1\]$/.test(answered.answer) && answered.retrieval.citations?.validCitations >= 1, { answer: answered.answer, citations: answered.retrieval.citations });
  check('the extension sent one search and read only the result pages', report.requests.filter(url => url.includes('/w/rest.php/v1/search/page')).length === 1
    && report.requests.every(url => url.startsWith('https://en.wikipedia.org/')), report.requests);

  // The worker goes away while the first page is being read: the search stops, typed, with nothing else tried.
  await worker.evaluate(() => {
    const counted = globalThis.fetch;
    globalThis.fetch = (...args) => { if (String(args[0]).includes('/wiki/')) chrome.runtime.reload(); return counted(...args); };
  });
  const lost = await ask(page, QUERY);
  report.lost = lost;
  check('a disconnect during the call fails the search with the typed code', lost.status === 'failed' && lost.retrieval.outcome === 'failed' && lost.retrieval.error?.code === 'access-lost'
    && lost.retrieval.sources.length === 0 && lost.turns.join() === 'call', { status: lost.status, error: lost.error, retrieval: lost.retrieval, turns: lost.turns });
  check('the failure names the lost connection and the same provider', lost.error === 'Could not retrieve sources: the connection to the search tool was lost.'
    && lost.retrieval.provider === answered.retrieval.provider, { error: lost.error, provider: lost.retrieval.provider });

  // External host-permission revocation demotes stored grants back to waiting and returns the popup to Allow.
  const siteOrigin = new URL(base).origin;
  const reloadedWorker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15000 });
  await reloadedWorker.evaluate(() => chrome.permissions.remove({ origins: ['https://en.wikipedia.org/*'] }));
  await page.waitForFunction(() => document.querySelector('[data-browser-search-toggle] [role="switch"]').disabled, null, { timeout: 10000 });
  const afterRevoke = await ask(page, QUERY);
  check('revoking Wikipedia permission disables search and clears granted state', afterRevoke.preferred === null && afterRevoke.state.granted === false, afterRevoke.state);
  const storedAfterRevoke = await reloadedWorker.evaluate(() => chrome.storage.local.get(['grants', 'requests', 'allowing']));
  check('revoking Wikipedia permission demotes stored site grant from grants to requests',
    !Object.hasOwn(storedAfterRevoke.grants || {}, siteOrigin)
    && Object.hasOwn(storedAfterRevoke.requests || {}, siteOrigin)
    && !storedAfterRevoke.allowing,
    storedAfterRevoke);
  const popupAfterRevoke = await context.newPage();
  await popupAfterRevoke.goto(`chrome-extension://${extensionId}/popup.html`);
  await popupAfterRevoke.locator(`li[data-origin="${siteOrigin}"] button[data-action="allow"]`).waitFor();
  await popupAfterRevoke.close();
} catch (error) {
  failed = error;
} finally {
  await context.close();
  rmSync(userDataDir, { recursive: true, force: true });
}
report.passed = failed === null;
if (failed) report.failure = String(failed.message || failed);
console.log(JSON.stringify(report, null, 2));
process.exit(failed ? 1 : 0);
