import { test, expect } from "@playwright/test";

export function register() {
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
}
