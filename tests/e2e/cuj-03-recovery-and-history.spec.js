// CUJ-03: Conversation recovery, settings, and thread history (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { allowRemoteOnce } from "../fixtures/remote-permission.js";
import { LOCAL_DOPPLER_MODELS } from "../../shared/config/doppler-local-models.js";
import { workspaceControl } from "../fixtures/workspace-navigation.js";
import { privateRoom } from "../fixtures/current-contribution.js";

  test.describe("@ui context-recovery", () => {


const fixturePartition = { planId: 'fixture', participantA: 'peer:' + 'a'.repeat(24), participantB: 'peer:' + 'b'.repeat(24) };
// Public partition service is closed until an owner approves a route (config/partition-releases.json); these
// journeys approve exactly the scripted route for this page only.
const fixtureRelease = JSON.stringify({ approvals: [{ modelId: LOCAL_DOPPLER_MODELS[0].id, modelIdentity: LOCAL_DOPPLER_MODELS[0].identity,
  adapterIdentities: [], evidence: 'Scripted acceptance fixture only', partition: fixturePartition }] });

// Scripted context-preview and recovery journeys on the production page; no model runs and nothing is qualified.
// Production session, storage, permissions and UI; injected discovery/execution.
async function mount(page, { available = true, limit = null } = {}) {
  await page.route('**/config/partition-releases.json', route => route.fulfill({ contentType: 'application/json', body: fixtureRelease }));
  await page.goto('/');
  await page.locator('[data-chat-workspace]').waitFor();
  await page.evaluate(async ({ available, partition, limit }) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { createWorkSwarm } = await import('/host/work-swarm.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { partitionPrivacyBinding } = await import('/vendor/reploid/chat/execution-policy.js');
    const listeners = new Set(), jobs = new Map();
    const model = { ...CANONICAL_CHAT_MODELS[0], selectionId: 'test-partition',
      availability: 'ready', partition, ...(limit ? { contextLength: limit, generation: { maxTokens: 64, maxSeqLen: limit } } : {}) };
    const partitions = {
      getModels: () => available ? [model] : [],
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      async generate(request, controls) {
        const ids = { threadId: request.threadId, attemptId: request.attemptId };
        const privacyBinding = await partitionPrivacyBinding(request, [model.partition.participantA, model.partition.participantB], model.partition);
        const approved = await controls.requestApproval({ ...ids, id: crypto.randomUUID(), peerId: model.partition.participantA, privacyBinding,
          recipientIdentity: model.partition.participantA, participantA: model.partition.participantA,
          participantB: model.partition.participantB,
          planId: model.partition.planId, operation: 'generate-partition', disclosure: 'partition-activations-and-tokens',
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [],
          input: { messages: request.messages, recipients: [model.partition.participantA, model.partition.participantB] },
          expiresAt: Date.now() + 60000 });
        if (!approved) throw Error('Disclosure declined');
        controls.signal.throwIfAborted();
        controls.onState({ ...ids, status: 'executing', execution: { provider: 'peer', placement: 'two-device-layer-partition',
          participantA: model.partition.participantA, participantB: model.partition.participantB } });
        let content = '', sequence = 0;
        await new Promise((resolve, reject) => {
          const cleanup = () => { controls.signal.removeEventListener('abort', abort); jobs.delete(ids.threadId); };
          const abort = () => { cleanup(); reject(controls.signal.reason); };
          controls.signal.addEventListener('abort', abort, { once: true });
          jobs.set(ids.threadId, {
            delta(text) { content += text; controls.onDelta({ ...ids, sequence: sequence++, text }); },
            phase(phase) { controls.onPhase({ ...ids, phase }); },
            finish() { cleanup(); resolve(); },
            fail() { cleanup(); reject(Error('Contributor disconnected')); },
            // The same attempt re-sending to the computer that accepted it, then answered again (chat-execution.js onDelivery).
            reconnect() { controls.onState({ ...ids, status: 'executing', execution: { provider: 'peer', placement: 'two-device-layer-partition', participantA: model.partition.participantA, participantB: model.partition.participantB, delivery: 'reconnecting' } }); },
            resume() { controls.onState({ ...ids, status: 'executing', execution: { provider: 'peer', placement: 'two-device-layer-partition', participantA: model.partition.participantA, participantB: model.partition.participantB } }); }
          });
        });
        return { ...ids, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content };
      }
    };
    const arrive = () => { available = true; listeners.forEach(fn => fn()); };
    // Script discovery and execution. The real swarm owns this browser's contribution preferences.
    const swarm = createWorkSwarm({ storage: localStorage });
    const session = createChatSession({ partitions, swarm: { ...swarm, async connect() {} }, storage: localStorage });
    // The React product over this session, in place of the page's own.
    const root = document.createElement('div'); document.body.replaceChildren(root);
    // Pin the scripted partition route and its two recipients for these journeys.
    const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    // The scripted route is the conversation's model, as if chosen in Answer on.
    mountPoolday(root, { host: { chat: session, async close() { await session.close(); await swarm.close(); } },
      viewState: { privacy, chosenModel: model, executionLocation: 'network' } });
    window.journey = { session, jobs, arrive };
  }, { available, partition: fixturePartition, limit });
}
// Stop is the composer's, or the answer's own while that answer is in view.
const stop = page => page.locator('[data-composer-stop]:visible, [data-answer-stop]:visible').first();
async function send(page, text) {
  await page.locator('[data-composer-input]').fill(text);
  await page.locator('[data-composer-send]').click();
}
async function approve(page) {
  // The first remote request asks once for the contributor permission; every attempt cites it.
  await allowRemoteOnce(page);
  await expect.poll(() => page.evaluate(() => window.journey.jobs.size)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.journey.session.getState().activeThread.attempts.at(-1).authorization.source)).toBe('permission');
}
async function emit(page, text, finish = true) {
  await page.evaluate(({ text, finish }) => {
    const job = window.journey.jobs.get(window.journey.session.getState().selectedId);
    job.delta(text); if (finish) job.finish();
  }, { text, finish });
}

const job = (page, action) => page.evaluate(action => window.journey.jobs.get(window.journey.session.getState().selectedId)[action](), action);
const activity = page => page.locator('[data-message-role="assistant"] [data-execution-activity]').last();
const preview = page => page.locator('[data-context-preview]');

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
});

test('context preview counts the outbound conversation; overflow offers reviewed carry-forward without losing the transcript', async ({ page }) => {
  await mount(page, { limit: 600 });
  await page.locator('[data-composer-input]').fill('First question');
  await expect(preview(page)).toHaveCount(0);
  await page.locator('[data-composer-send]').click();
  await approve(page);
  const answer = 'The tide answer. ' + 'Gravity and rotation shape every coastline. '.repeat(30);
  await emit(page, answer);
  const original = await page.evaluate(() => window.journey.session.getState().selectedId);
  // The follow-up is counted with the whole history it would carry: near the limit, then over it.
  await page.locator('[data-composer-input]').fill('Short follow-up');
  await expect(preview(page)).toHaveAttribute('data-context-state', 'near');
  await page.locator('[data-composer-input]').fill('Long follow-up ' + 'detail '.repeat(120));
  await expect(preview(page)).toHaveAttribute('data-context-state', 'over');
  await expect(preview(page)).toContainText('≈ 0 for reply');
  await expect(page.locator('[data-context-detail]')).toContainText('does not fit');
  // A stale count for an older draft never replaces the current one.
  await page.locator('[data-composer-input]').fill('Short follow-up');
  await expect(preview(page)).toHaveAttribute('data-context-state', 'near');
  const before = await page.evaluate(() => JSON.stringify(window.journey.session.getState().threads));
  // The narrowest supported phone: the dialog fits and its controls stay reachable.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('[data-carry-open]').click();
  const dialog = page.locator('[data-carry-dialog]');
  await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox()).width).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.locator('[data-carry-apply]')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-composer-input]')).toHaveValue('Short follow-up');
  await page.locator('[data-carry-open]').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-carry-item]')).toHaveCount(2);
  await dialog.locator('[data-carry-item]').first().uncheck();
  await dialog.locator('[data-carry-review] > summary').click();
  const reviewed = dialog.locator('[data-carry-draft]');
  await expect(reviewed).toHaveValue(/Context carried from.*\n[\s\S]*The tide answer\./);
  const summary = 'Summary: The tide answer.\n\nShort follow-up';
  await reviewed.fill(summary);
  await page.locator('[data-carry-apply]').click();
  // Nothing was sent and the original conversation is unchanged; the new draft holds the reviewed context.
  await expect(page.locator('[data-composer-input]')).toHaveValue(summary);
  expect(await page.evaluate(() => window.journey.session.getState().selectedId)).toBeNull();
  expect(await page.evaluate(() => window.journey.jobs.size)).toBe(0);
  expect(await page.evaluate(() => JSON.stringify(window.journey.session.getState().threads))).toBe(before);
  await expect(page.locator('[data-context-preview][data-context-state="over"]')).toHaveCount(0);
  await page.locator('[data-composer-send]').click();
  await approve(page);
  await emit(page, 'Fresh thread answer.');
  const state = await page.evaluate(() => window.journey.session.getState());
  expect(state.selectedId).not.toBe(original);
  expect(state.activeThread.attempts[0].request.messages.at(-1).content).toBe(summary);
  expect(state.activeThread.attempts[0].request.messages.at(-1).content).not.toContain('First question');
  const kept = state.threads.find(thread => thread.id === original);
  expect(kept.messages.map(message => message.content)).toEqual(['First question', answer]);
});

test('answer activity expands live and reopens from the saved thread', async ({ page }) => {
  await mount(page);
  await send(page, 'Suggest three movies.'); await approve(page);
  const disclosure = page.locator('[data-answer-activity]').last();
  const events = disclosure.locator('[data-answer-activity-event]');
  await disclosure.locator('summary').click();
  await expect(events.first()).toContainText('Waiting to run');
  const phase = phase => page.evaluate(phase => {
    const selected = window.journey.session.getState().selectedId;
    window.journey.jobs.get(selected).phase(phase);
  }, phase);
  await phase('preparing');
  await expect(events.last()).toContainText('Preparing');
  const beforeThinking = await events.count();
  await phase('thinking'); await phase('thinking');
  await expect(events).toHaveCount(beforeThinking + 1);
  await expect(events.last()).toContainText('Generating answer');
  await phase('writing');
  await expect(events.last()).toContainText('Writing answer');
  await emit(page, 'Primer, Arrival, and The Time Machine.');
  await expect(events.last()).toContainText('Answer complete');
  const saved = await events.allTextContents();
  await mount(page);
  const restored = page.locator('[data-answer-activity]').last();
  await expect(restored).toBeVisible();
  await expect(restored).not.toHaveAttribute('open');
  await restored.locator('summary').click();
  await expect(restored.locator('[data-answer-activity-event]')).toHaveCount(saved.length);
  expect(await restored.locator('[data-answer-activity-event]').allTextContents()).toEqual(saved);
});

test('Reconnecting resumes the same attempt; Retrying is a new attempt; Stop still works', async ({ page }) => {
  await mount(page);
  await send(page, 'Explain tides'); await approve(page); await emit(page, 'Partial ', false);
  await job(page, 'reconnect');
  await expect(activity(page)).toContainText('Reconnecting');
  await job(page, 'resume');
  await expect(activity(page)).not.toContainText('Reconnecting');
  await emit(page, 'and the rest.');
  await expect(page.locator('[data-message-role="assistant"]')).toHaveCount(1);
  await expect(page.locator('[data-message-role="assistant"]')).toContainText('Partial and the rest.');
  expect(await page.evaluate(() => window.journey.session.getState().activeThread.attempts.length)).toBe(1);

  await send(page, 'And waves?'); await approve(page); await emit(page, 'Waves partial.', false);
  await job(page, 'fail');
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Nothing was resent');
  await page.locator('[data-retry-attempt]').click();
  await expect(activity(page)).toContainText('Retrying');
  await expect(activity(page)).not.toContainText('Reconnecting');
  await approve(page); await emit(page, 'Waves again', false);
  await job(page, 'reconnect');
  await expect(activity(page)).toContainText('Reconnecting');
  await stop(page).click();
  await expect.poll(() => page.evaluate(() => window.journey.jobs.size)).toBe(0);
  const attempts = await page.evaluate(() => window.journey.session.getState().activeThread.attempts.map(attempt => [attempt.status, !!attempt.retryOf]));
  expect(attempts).toEqual([['completed', false], ['failed', false], ['cancelled', true]]);
  await expect(page.locator('[data-message-role="assistant"]').nth(1)).toContainText('Waves partial.');
});

test('a second tab says so once, and "Open chat here" switches while keeping the typed draft', async ({ context, baseURL }) => {
  const openTab = async () => {
    const page = await context.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto('/');
    await page.locator('[data-composer-input]').waitFor();
    return page;
  };
  const notice = page => page.locator('[data-history-handover]');
  const first = await openTab(), second = await openTab();
  await expect(notice(second)).toContainText('Open in another tab.');
  await expect(second.locator('[data-starting-prompt]')).toHaveCount(0);
  await second.locator('[data-composer-input]').fill('typed while waiting');
  await expect(second.locator('[data-chat-error]')).toBeEmpty();
  await expect(second.getByText(/Another tab owns/)).toHaveCount(0);
  await second.getByRole('button', { name: 'Open chat here' }).click();
  await expect(notice(second)).toBeEmpty({ timeout: 20000 });
  await expect(second.locator('[data-composer-input]')).toHaveValue('typed while waiting');
  await expect(notice(first)).toContainText('Moved to another tab.');
});

test('a background tab nobody replaced carries on without a reload', async ({ context, baseURL }) => {
  const page = await context.newPage();
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto('/');
  await page.locator('[data-composer-input]').waitFor();
  const lockHeld = () => page.evaluate(async () => (await navigator.locks.query()).held.some(lock => lock.name.startsWith('reploid:chat-history:')));
  const setVisibility = visible => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible ? 'visible' : 'hidden');
  await page.evaluate(() => { window.sameDocument = true; });
  await setVisibility(false);
  await expect.poll(lockHeld).toBe(false);
  await setVisibility(true);
  await expect.poll(lockHeld).toBe(true);
  await page.locator('[data-composer-input]').fill('carry on');
  expect(await page.evaluate(() => window.sameDocument)).toBe(true);
  await expect(page.locator('[data-chat-error]')).toBeEmpty();
});

  });

  test.describe("@ui search-recovery", () => {


// Interrupted search-backed answers on the production page and session, with a fixed search route and a scripted
// swarm. The swarm offers its ready computers in default order, as the mesh does, and honours a request pinned to
// one verified identity (`requiredRecipient`); the mesh's own pinning is tested in tests/unit/blocked-computers.test.js.
// No model runs and no live search is called; nothing here qualifies a provider.
const PEER_A = 'peer:' + '5'.repeat(24);
const PEER_B = 'peer:' + '6'.repeat(24);
const QUESTION = 'When was the Eiffel Tower completed?';
const PARTIAL = 'It was completed ';
const REST = 'in 1889 [1].';
const PASSAGE = 'The Eiffel Tower in Paris was completed in 1889.';

async function mount(page, { direct = false } = {}) {
  await page.goto('/');
  await page.locator('[data-chat-workspace]').waitFor();
  await page.evaluate(async ({ PEER_A, PASSAGE, direct }) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, SEARCH_ROUTE } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { createFixedSearchProvider, createLexicalSupportChecker } = await import('/vendor/reploid/retrieval/index.js');
    const { bindExecutionRoute, plaintextExecutionRoute, createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const model = { id: 'single', name: 'Single', provider: 'doppler', identity: 'sha256:' + 'c'.repeat(64), adapters: [] };
    const searches = [], wire = [], jobs = [];
    // Connected computers in the order the mesh would offer them by default.
    const computers = { list: [{ connection: 'conn-a1', identity: PEER_A }] };
    const fixed = createFixedSearchProvider({ now: () => 1760000000000, documents: [
      { id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: PASSAGE },
      { id: 'fixed:louvre', url: 'https://fixed.example/louvre', title: 'Louvre Museum', text: 'The Louvre in Paris is the most visited art museum in the world.' }] });
    const route = { provider: { ...fixed, searchProvider: 'brave', async search(query, ...rest) { searches.push(query); return fixed.search(query, ...rest); } },
      extractor: fixed, supportChecker: createLexicalSupportChecker(), permission: 'search-answer' };
    const swarm = {
      getState: () => ({ consumer: { peers: computers.list.map(computer => ({ peerId: computer.connection, model: model.id, modelIdentity: model.identity,
        identityProtocol: 1, admissionProtocol: 2, readiness: 'ready', hasInference: true, availableSlots: 1 })) } }),
      verifyPeerIdentity: async id => computers.list.find(computer => computer.connection === id)?.identity ?? null,
      connect: async () => {},
      hasProvider: () => true,
      async generate(messages, controls) {
        const current = controls.requiredRecipient
          ? computers.list.find(computer => computer.identity === controls.requiredRecipient) : computers.list[0];
        if (!current) throw Object.assign(new Error(`The computer that started this answer (${controls.requiredRecipient}) is not available. Nothing was sent. Start a fresh search to use another computer.`),
          { code: 'PINNED_RECIPIENT_UNAVAILABLE' });
        const privacyBinding = await bindExecutionRoute({ model, privacy: controls.privacy }, plaintextExecutionRoute({ model, privacy: controls.privacy }, {
          recipients: [current.identity], route: { schema: 'reploid.mesh-route/v1', providerId: current.identity, offerId: 'whole-model-offer', backend: 'doppler-plaintext/v1' } }));
        const preview = { id: crypto.randomUUID(), operation: 'generate', disclosure: 'public', providerId: current.connection, recipientIdentity: current.identity,
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], privacyBinding, expiresAt: Date.now() + 60000 };
        if (await controls.approve(preview) !== true) throw new Error('Declined');
        await controls.record?.({ stage: 'approved', providerId: current.connection });
        const kind = messages.some(message => message.content.includes('<tool_response>')) ? 'answer' : 'call';
        // What each model received, recorded after approval: the payload a real recipient would be sent.
        wire.push({ recipient: current.identity, connection: current.connection, kind, model: model.identity, pinned: controls.requiredRecipient ?? null, messages: structuredClone(messages) });
        const done = content => ({ model: model.id, modelIdentity: model.identity, provider: 'doppler', peerId: current.connection, adapterIdentities: [], content });
        if (kind === 'call' && direct) {
          controls.onPartial('I can answer without a search.');
          return done('I can answer without a search.');
        }
        if (kind === 'call') {
          const call = `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(messages.at(-1).content)}}}\n</tool_call>`;
          controls.onPartial(call);
          return done(call);
        }
        return new Promise((resolve, reject) => {
          let content = '';
          const job = { connection: current.connection,
            partial(text) { content += text; controls.onPartial(text); },
            finish(text) { content += text; controls.onPartial(text); resolve(done(content)); },
            drop() { reject(new Error('Contributor disconnected')); } };
          controls.signal?.addEventListener('abort', () => reject(controls.signal.reason), { once: true });
          jobs.push(job);
        });
      }
    };
    const session = createChatSession({ storage: localStorage, models: [model], swarm, retrieval: { routes: { [SEARCH_ROUTE]: route } } });
    session.setRemoteAnswersEnabled(true);
    const search = { available: () => true, state: () => ({ state: 'ready', provider: 'brave' }), subscribe: listener => { listener(); return () => {}; }, refresh() {} };
    const root = document.createElement('div'); document.body.replaceChildren(root);
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    mountPoolday(root, { host: { chat: session, search, async close() { await session.close(); } },
      viewState: { privacy, chosenModel: model, executionLocation: 'network' } });
    window.journey = { session, searches, wire, jobs, computers };
  }, { PEER_A, PASSAGE, direct });
}

const journey = (page, read) => page.evaluate(read);
const answerJobs = page => journey(page, () => window.journey.jobs.length);
const job = (page, action, text = '') => page.evaluate(({ action, text }) => window.journey.jobs.at(-1)[action](text), { action, text });
const attempts = page => journey(page, () => window.journey.session.getState().activeThread.attempts
  .map(attempt => ({ status: attempt.status, retryOf: attempt.retryOf, recovery: attempt.recovery?.kind ?? null, error: attempt.error })));
const payloads = page => journey(page, () => window.journey.wire.map(entry => ({ recipient: entry.recipient, connection: entry.connection, kind: entry.kind, pinned: entry.pinned,
  passages: JSON.stringify(entry.messages).includes('completed in 1889') })));

/** Send a search-backed question, show part of the answer from the original computer, then drop its connection. */
async function dropAfterPartial(page) {
  await expect(page.locator('[data-search-toggle]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill(QUESTION);
  await page.locator('[data-composer-send]').click();
  await expect.poll(() => answerJobs(page)).toBe(1);
  await job(page, 'partial', PARTIAL);
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(PARTIAL.trim());
  await job(page, 'drop');
  await expect(page.locator('[data-retry-attempt]')).toBeVisible();
  expect(await journey(page, () => window.journey.searches)).toEqual([QUESTION]);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
});

test('Retry after a drop answers once on the original computer, reconnected on a new socket, while another is ready', async ({ page }) => {
  await mount(page);
  await dropAfterPartial(page);
  // The original identity is back on a new connection; a different ready computer is first in default order.
  await page.evaluate(({ PEER_A, PEER_B }) => { window.journey.computers.list = [{ connection: 'conn-b', identity: PEER_B }, { connection: 'conn-a2', identity: PEER_A }]; }, { PEER_A, PEER_B });
  await page.locator('[data-retry-attempt]').click();
  await expect.poll(() => answerJobs(page)).toBe(2);
  await expect(page.locator('[data-execution-activity]').last()).toContainText('Retrying');
  await job(page, 'finish', PARTIAL + REST);
  await expect.poll(async () => (await attempts(page)).at(-1).status).toBe('completed');

  expect(await journey(page, () => window.journey.searches)).toEqual([QUESTION]);
  const sent = await payloads(page);
  expect(sent.filter(entry => entry.recipient === PEER_B)).toEqual([]);
  expect(sent.filter(entry => entry.passages).map(entry => [entry.recipient, entry.connection, entry.pinned])).toEqual([[PEER_A, 'conn-a1', null], [PEER_A, 'conn-a2', PEER_A]]);
  // The recovery asked no model to search again: one tool call (the original), two answer turns.
  expect(sent.map(entry => entry.kind)).toEqual(['call', 'answer', 'answer']);
  const states = await attempts(page);
  expect(states.map(state => [state.status, state.recovery])).toEqual([['failed', null], ['completed', 'synthesis-from-sources']]);
  // One completed visible answer, cited to the original source; the dropped partial is kept as an earlier attempt.
  const answers = page.locator('[data-message-role="assistant"]');
  await expect(answers).toHaveCount(1);
  await expect(answers.first()).toContainText('in 1889');
  await answers.first().getByText(/Sources searched/).click();
  await expect(answers.first().locator('[data-source]').first()).toContainText('Eiffel Tower');
  const recovered = await journey(page, () => window.journey.session.getState().activeThread.attempts.at(-1));
  expect(recovered.retrieval.sources.map(source => source.url)).toContain('https://fixed.example/eiffel');
  expect(recovered.retrieval.verification.summary).toMatchObject({ supported: 1 });
});

test('Stop during a recovered answer keeps its partial text and sends nothing elsewhere', async ({ page }) => {
  await mount(page);
  await dropAfterPartial(page);
  await page.evaluate(({ PEER_A, PEER_B }) => { window.journey.computers.list = [{ connection: 'conn-b', identity: PEER_B }, { connection: 'conn-a2', identity: PEER_A }]; }, { PEER_A, PEER_B });
  await page.locator('[data-retry-attempt]').click();
  await expect.poll(() => answerJobs(page)).toBe(2);
  await job(page, 'partial', 'Recovered words ');
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Recovered words');
  await page.locator('[data-composer-stop]:visible, [data-answer-stop]:visible').first().click();
  await expect.poll(async () => (await attempts(page)).at(-1).status).toBe('cancelled');
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Recovered words');
  expect(await journey(page, () => window.journey.searches)).toEqual([QUESTION]);
  expect((await payloads(page)).filter(entry => entry.recipient === PEER_B)).toEqual([]);
});

test('Retry fails closed with nothing sent when the original computer cannot answer', async ({ page }) => {
  await mount(page);
  await dropAfterPartial(page);
  await page.evaluate(({ PEER_B }) => { window.journey.computers.list = [{ connection: 'conn-b', identity: PEER_B }]; }, { PEER_B });
  const before = (await payloads(page)).length;
  await page.locator('[data-retry-attempt]').click();
  await expect(page.locator('[data-chat-error], [data-message-role="assistant"]').last()).toContainText('The computer that started this answer is not available. Nothing was sent.');
  expect((await payloads(page)).slice(before)).toEqual([]);
  expect(await journey(page, () => window.journey.searches)).toEqual([QUESTION]);
  expect((await attempts(page)).filter(state => state.status === 'completed')).toEqual([]);
});

test('A model can answer directly without sending a search or requiring a composer control', async ({ page }) => {
  await mount(page, { direct: true });
  await expect(page.locator('[data-search-toggle]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('What is two plus two?');
  await page.locator('[data-composer-send]').click();
  await expect.poll(async () => (await attempts(page)).at(-1).status).toBe('completed');
  await expect(page.locator('[data-message-role="assistant"]')).toContainText('I can answer without a search.');
  expect(await journey(page, () => window.journey.searches)).toEqual([]);
  const sent = await payloads(page);
  expect(sent).toHaveLength(1);
  expect(sent[0].passages).toBe(false);
  expect(await journey(page, () => window.journey.wire[0].messages[0].content)).toContain('web_search');
});

  });

  test.describe("@ui poolday-react-settings", () => {


async function open(page, baseURL, view) {
  const origin = new URL(baseURL).origin;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('reploid.auto-download.v1', 'off'));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto(`${privateRoom('react-settings')}${view ? `&view=${view}` : ''}`);
  const ready = view === 'settings' ? '[data-inspector-pane="settings"]' : '[data-chat-workspace]';
  await expect(page.locator(ready)).toBeVisible({ timeout: 30000 });
}

/** Expanded groups may grow downwards. The entire page, including every visible control, must still fit horizontally. */
async function outsidePage(pane) {
  return pane.evaluate(node => {
    const viewport = node.ownerDocument.documentElement.clientWidth;
    return [node, ...node.querySelectorAll('input, button, summary, a')].filter(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && (bounds.left < -1 || bounds.right > viewport + 1);
    }).map(element => element.getAttribute('aria-label') || element.tagName);
  });
}

/** Rows whose children leave the row's centre line by more than 1 px (poolday-layout-stability.spec.js). */
async function misalignedRows(root) {
  return root.evaluate(scope => {
    const centre = rect => (rect.top + rect.bottom) / 2;
    const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const problems = [];
    for (const row of scope.querySelectorAll('.pool-option, .pool-toggle-row, .pool-action-row')) {
      if (!visible(row)) continue;
      const rect = row.getBoundingClientRect(), style = getComputedStyle(row);
      const middle = (rect.top + parseFloat(style.paddingTop) + rect.bottom - parseFloat(style.paddingBottom)) / 2;
      for (const child of row.children) {
        if (child.matches('input') || !visible(child)) continue;
        const offset = Math.abs(centre(child.getBoundingClientRect()) - middle);
        if (offset > 1) problems.push(`${row.textContent.trim().slice(0, 40)}: ${child.className || child.tagName} ${offset.toFixed(1)}px off centre`);
      }
    }
    return problems;
  });
}

for (const [theme, width, height] of [['light', 1440, 900], ['dark', 390, 844], ['light', 320, 640]]) {
  test(`${theme} ${width}px Settings: controls fit the page and keyboard navigation preserves the destination`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height });
    await open(page, baseURL, null);
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    const settings = await workspaceControl(page, 'settings');
    await settings.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/view=settings/);
    const pane = page.locator('[data-inspector-pane="settings"]');
    await expect(pane).toBeVisible();
    await expect(pane.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    // Storage is measured when Settings opens.
    await expect(pane.locator('[data-storage-status]')).toHaveText('No downloaded models.');
    // Settings mirrors the contribution switch from Computers.
    await expect(pane.locator('[data-toggle-file-contribution]')).toBeVisible();
    expect(await outsidePage(pane)).toEqual([]);
    await pane.locator('[data-pool-theme-choice=dark]').check();
    await expect(page.locator('[data-react-shell]')).toHaveAttribute('data-pool-theme', 'dark');
    await pane.locator('[data-pool-theme-choice=light]').check();
    await expect(page.locator('[data-react-shell]')).toHaveAttribute('data-pool-theme', 'light');
    expect(await page.evaluate(() => localStorage.getItem('reploid.appearance.v1'))).toBe('light');
    await pane.locator(`[data-pool-theme-choice=${theme}]`).check();
    await pane.locator('[data-model-sharing-limits] > summary').click();
    const bounded = pane.locator('input[data-file-mode=bounded-acquisition]');
    if (await bounded.isEnabled()) {
      await bounded.check();
      await expect(pane.locator('[data-file-download]')).toBeVisible();
    }
    await pane.locator('[data-settings-advanced] > summary').click();
    await pane.locator('[data-web-search-config] > summary').click();
    await expect(pane.locator('[data-web-search-url]')).toBeVisible();
    expect(await outsidePage(pane)).toEqual([]);
    expect(await misalignedRows(pane)).toEqual([]);
    await expect(pane.locator('[data-pool-nav-id]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('settings.png') });
    // Apps belongs to the desktop navigation or the phone drawer. Return focus through each surface.
    if (width < 761) {
      await page.locator('[data-workspace-menu]').focus();
      await page.keyboard.press('Enter');
    }
    const apps = page.getByRole('button', { name: 'Apps', exact: true });
    await apps.focus();
    await page.keyboard.press('Enter');
    const routes = page.getByRole('dialog', { name: 'Apps' });
    await expect(routes).toBeVisible();
    await expect(routes.getByRole('link', { name: /^Changes/ })).toHaveAttribute('href', /^\/improve(?:\?|$)/);
    await expect(routes.getByRole('link', { name: 'Examples' })).toHaveAttribute('href', '/examples');
    await expect(routes.getByRole('link', { name: 'Experiments' })).toHaveAttribute('href', '/experiments');
    expect(await outsidePage(routes)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(routes).toHaveCount(0);
    await expect(apps).toBeFocused();
    if (width < 761) {
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-workspace-menu]')).toBeFocused();
    }
    // Settings is a destination. Enter on Chat navigates away, and Back restores Settings.
    await (await workspaceControl(page, 'chat')).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await expect(pane).toHaveCount(0);
    await page.goBack();
    await expect(pane.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.locator('[data-inspector-pane="settings"]')).toBeVisible({ timeout: 30000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}

test('Settings lists measured downloads from the installed storage API and removes one after confirmation', async ({ page, baseURL }) => {
  await open(page, baseURL, 'settings');
  const pane = page.locator('[data-inspector-pane="settings"]');
  await expect(pane.locator('[data-storage-status]')).toHaveText('No downloaded models.');
  // This isolated browser context holds only tiny test files under a catalog model's directory, never model weights.
  const model = await page.evaluate(async () => {
    const { LOCAL_DOPPLER_MODELS } = await import('/config/doppler-local-models.js');
    const chosen = LOCAL_DOPPLER_MODELS.find(item => !item.partition && !item.adapters?.length);
    const root = await navigator.storage.getDirectory();
    const models = await root.getDirectoryHandle('models', { create: true });
    const dir = await models.getDirectoryHandle(chosen.id, { create: true });
    const file = await dir.getFileHandle('shard_0.bin', { create: true });
    const writer = await file.createWritable(); await writer.write(new Uint8Array(37)); await writer.close();
    return { id: chosen.id, name: chosen.name };
  });
  await pane.locator('[data-storage-refresh]').click();
  const row = pane.locator(`[data-stored-model="${model.id}"]`);
  await expect(row).toContainText(model.name);
  await expect(pane.locator('[data-storage-status]')).toHaveText('1 stored model');
  await row.getByRole('button', { name: 'Remove' }).click();
  const dialog = page.locator('dialog[open][data-storage-dialog]');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-storage-remove-name]')).toHaveText(model.name);
  await dialog.getByRole('button', { name: 'Remove download' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(pane.locator('[data-storage-status]')).toHaveText('No downloaded models.');
  const removed = await page.evaluate(async id => {
    const models = await (await navigator.storage.getDirectory()).getDirectoryHandle('models');
    try { await models.getDirectoryHandle(id); return false; } catch (error) { return error.name === 'NotFoundError'; }
  }, model.id);
  expect(removed).toBe(true);
});

/** A real chat session whose state carries one thread with two recorded answers, mounted through mountPoolday. */
async function mountRecordedConversation(page, failure = false) {
  await page.evaluate(async failure => {
    const { createChatSession } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const session = createChatSession({ storage: null, models: [] });
    const model = { id: 'fixture', name: 'Fixture model', identity: 'sha256:' + 'c'.repeat(64) };
    const attempt = (id, prompt, output, totalMs, createdAt) => ({ id, status: 'completed', createdAt, finishedAt: createdAt + totalMs,
      execution: { placement: 'local-webgpu', requesterId: 'requester', completion: { promptTokenCount: prompt, generatedTokenCount: output },
        timing: { generatedTokenCount: output, totalMs, firstTokenMs: 250, prefillMs: 200 } } });
    const answer = failure ? { id: 'a1', status: 'failed', createdAt: 1000, finishedAt: 13360,
      error: 'GPU storage buffer limit', execution: { placement: 'local-webgpu', requesterId: 'fixture-private-id' } }
      : attempt('a1', 256, 768, 21700, 1000);
    const thread = { id: 'thread-1', title: 'Recorded', model, createdAt: 1, permissions: { executionLocation: 'local', sharingScope: 'local' },
      messages: [{ id: 'u1', role: 'user', content: 'Hi' }, { id: 'r1', role: 'assistant', content: 'Hello.', attemptId: 'a1' }],
      attempts: [answer], grants: [] };
    const base = session.getState();
    const listeners = new Set();
    let state = { ...base, threads: [thread], selectedId: thread.id, activeThread: thread, models: [{ ...model, contextLength: 4096 }] };
    const chat = { ...session, getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); } };
    window.recorded = {
      addLaterAnswer() {
        const later = { ...thread, messages: [...thread.messages, { id: 'u2', role: 'user', content: 'More' }, { id: 'r2', role: 'assistant', content: 'Short.', attemptId: 'a2' }],
          attempts: [...thread.attempts, attempt('a2', 45, 123, 3000, 30000)] };
        state = { ...state, threads: [later], activeThread: later };
        for (const listener of listeners) listener(state);
      }
    };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    mountPoolday(root, { host: { chat, close: async () => {} } });
  }, failure);
}

test('Chat opens Details for the selected answer and keeps its receipt when a later answer arrives', async ({ page, baseURL }) => {
  await open(page, baseURL, null);
  await mountRecordedConversation(page);
  const receipts = page.locator('[data-execution-trigger]');
  const layoutBefore = await page.evaluate(() => ({
    main: document.querySelector('.pool-workspace-main').getBoundingClientRect().toJSON(),
    composer: document.querySelector('.pool-conversation-composer').getBoundingClientRect().toJSON(),
  }));
  await receipts.first().click();
  const pane = page.locator('[data-inspector-pane="conversation"]');
  await expect(pane).toBeVisible();
  const layoutAfter = await page.evaluate(() => {
    const paneEl = document.querySelector('[data-inspector-pane="conversation"]');
    return {
      main: document.querySelector('.pool-workspace-main').getBoundingClientRect().toJSON(),
      composer: document.querySelector('.pool-conversation-composer').getBoundingClientRect().toJSON(),
      backdropFilter: getComputedStyle(paneEl).backdropFilter,
    };
  });
  expect(Math.round(layoutAfter.main.left)).toBe(Math.round(layoutBefore.main.left));
  expect(Math.round(layoutAfter.main.width)).toBe(Math.round(layoutBefore.main.width));
  expect(Math.round(layoutAfter.composer.left)).toBe(Math.round(layoutBefore.composer.left));
  expect(Math.round(layoutAfter.composer.width)).toBe(Math.round(layoutBefore.composer.width));
  expect(layoutAfter.backdropFilter).toBe('none');
  const detail = pane.locator('[data-inspector-context-detail]');
  await expect(detail).toContainText('Selected answer used 1,024 tokens');
  await expect(pane.locator('[data-inspected-activity]')).toContainText('First token0.25 s');
  await expect(pane.locator('[data-inspected-activity]')).toContainText('768');
  await expect(pane.locator('[data-inspector-status]')).toHaveText('Complete');
  await pane.locator('[data-attempt-details] > summary').click();
  await expect(pane.locator('[data-ribbon-facts]')).toContainText('Requester / output recipient');
  await expect(pane.locator('[data-conversation-download]')).toBeVisible();
  await page.evaluate(() => window.recorded.addLaterAnswer());
  await expect(pane.locator('[data-inspected-activity]')).toContainText('768');
  await pane.locator('[data-close-inspector]').click();
  await receipts.last().click();
  await expect(detail).toContainText('Selected answer used 168 tokens');
  await expect(pane.locator('[data-inspected-activity]')).toContainText('123');
  await page.keyboard.press('Escape');
  await expect(pane).toBeHidden();
});

for (const width of [390, 1280]) {
  test(`failed answer Details keeps only recorded facts before diagnostics at ${width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, baseURL, null);
    await mountRecordedConversation(page, true);
    const details = page.locator('details[data-answer-activity]').first();
    const inspect = details.locator('[data-execution-trigger]');
    await expect(inspect).toBeHidden();
    await details.locator('summary').click();
    await inspect.click();
    const pane = page.locator('[data-inspector-pane="conversation"]');
    await expect(pane.locator('[data-inspector-route]')).toHaveText('FailedThis computer');
    await expect(pane.locator('[data-inspected-activity]')).toHaveText('Attempt total12.36 s');
    await expect(pane.locator('[data-inspector-context-detail]')).toHaveCount(0);
    await expect(pane.getByText('GPU storage buffer limit', { exact: true })).toBeHidden();
    await expect(pane.getByText('fixture-private-id', { exact: true }).first()).toBeHidden();
    await pane.locator('[data-attempt-details] > summary').click();
    await expect(pane.locator('[data-attempt-error]')).toContainText('GPU storage buffer limit');
    await expect(pane.getByRole('button', { name: 'Copy error' })).toBeVisible();
    await expect(pane.getByText('fixture-private-id', { exact: true }).first()).toBeVisible();
  });
}

test('file-sharing download choices require explicit confirmation from Settings', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('REPLOID_PRODUCER_FILES_CHOICE', 'false'));
  await open(page, baseURL, 'settings');
  const sharing = page.getByRole('switch', { name: 'Share model files' });
  await expect(sharing).not.toBeChecked();
  await page.getByText('Download options', { exact: true }).click();
  const modelButton = page.locator('[data-choose-download-model]');
  const review = page.locator('[data-review-file-download]');
  await expect(modelButton).toBeHidden();
  await page.getByRole('radio', { name: 'Download within a limit' }).check();
  await expect(review).toBeDisabled();
  await modelButton.focus();
  await page.keyboard.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Choose model' });
  const first = picker.getByRole('radio').first();
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(modelButton).toBeFocused();
  await expect(modelButton).toHaveAccessibleName('Choose model');
  await page.keyboard.press('Enter');
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(modelButton).toBeFocused();
  await expect(modelButton).toHaveAccessibleName(/^Change model,/);
  await sharing.click();
  await expect(sharing).toBeChecked();
  await expect(page.locator('[data-review-file-download]')).toBeEnabled();
  await review.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review download' });
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('REPLOID_PRODUCER_FILES_CHOICE'))).toBe('true');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();
  await expect(sharing).toBeChecked();
});

test('Settings and Computers share a profile choice across open tabs without downloading model bytes', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const modelRequests = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (/\.(?:bin|safetensors|gguf)$/i.test(url.pathname)) modelRequests.push(url.pathname);
    return url.origin === origin ? route.continue() : route.abort();
  });
  await context.routeWebSocket('**/*', socket => socket.close());
  const room = privateRoom('shared-settings');
  await page.goto(room + '&view=settings');
  const inSettings = page.locator('[data-toggle-file-contribution]');
  await expect(inSettings).toBeChecked();
  const computers = await context.newPage();
  await computers.goto(room + '&view=computers');
  const device = computers.locator('[data-production-device]');
  if (!await device.evaluate(node => node.open)) await device.locator(':scope > summary').click();
  const inComputers = computers.locator('[data-toggle-device-files]');
  await expect(inComputers).toBeChecked();
  await inSettings.click();
  await expect(inComputers).not.toBeChecked();
  await page.reload();
  await expect(inSettings).not.toBeChecked();
  await inComputers.click();
  await expect(inSettings).toBeChecked();
  await expect(page.locator('[data-file-sharing-row]')).toContainText('waiting for cached files');
  expect(modelRequests).toEqual([]);
});

test('a saved Pause all holds across a reload on the real host', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.routeWebSocket('**/*', socket => socket.close());
  await page.goto(privateRoom('pause-all-reload') + '&view=computers');
  const device = page.getByRole('region', { name: 'This computer' });
  const answer = page.locator('[data-toggle-contribution]'), files = page.locator('[data-toggle-device-files]');
  const pause = page.locator('[data-device-pause-all]');
  await expect(answer).toBeChecked();
  await expect(files).toBeChecked();
  await pause.click();
  await expect(answer).not.toBeChecked();
  await expect(files).not.toBeChecked();
  await expect(pause).toHaveCount(0);
  await expect(device.getByText('Paused', { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => [localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'), localStorage.getItem('REPLOID_PRODUCER_FILES_CHOICE')]))
    .toEqual(['false', 'false']);
  await page.reload();
  await expect(answer).not.toBeChecked();
  await expect(files).not.toBeChecked();
  await expect(pause).toHaveCount(0);
  await expect(device.getByText('Paused', { exact: true }).first()).toBeVisible();
});

test('appearance follows the saved choice across open tabs, and setting help opens by keyboard', async ({ page, context, baseURL }) => {
  const other = await context.newPage();
  await open(page, baseURL, 'settings');
  await open(other, baseURL, 'settings');
  const settings = page.locator('[data-settings-appearance]');
  const help = settings.getByRole('button', { name: 'About Appearance' });
  await help.focus();
  await page.keyboard.press('Enter');
  await expect(settings.getByRole('tooltip')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings.getByRole('tooltip')).toBeHidden();
  await expect(settings).toBeVisible();
  await settings.getByRole('radio', { name: 'Dark' }).check();
  await expect(other.locator('[data-react-shell]')).toHaveAttribute('data-pool-theme', 'dark');
  await expect(other.locator('[data-settings-appearance]').getByRole('radio', { name: 'Dark' })).toBeChecked();
  await other.reload();
  await expect(other.locator('[data-settings-appearance]').getByRole('radio', { name: 'Dark' })).toBeChecked();
});

  });
