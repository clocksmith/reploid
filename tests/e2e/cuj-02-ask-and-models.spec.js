/* global documentSession */
// CUJ-02: Ask, follow-up, attachments, and model selection (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { navigateWorkspace, selectComputersTab, workspaceControl } from "../fixtures/workspace-navigation.js";
import { allowRemoteOnce } from "../fixtures/remote-permission.js";
import { LOCAL_DOPPLER_MODELS } from "../../shared/config/doppler-local-models.js";
import { readFile } from "node:fs/promises";

  test.describe("@ui conversation-acceptance", () => {


const fixturePartition = { planId: 'fixture', participantA: 'peer:' + 'a'.repeat(24), participantB: 'peer:' + 'b'.repeat(24) };
// Public partition service is closed until an owner approves a route (config/partition-releases.json); these
// journeys approve exactly the scripted route for this page only.
const fixtureRelease = JSON.stringify({ approvals: [{ modelId: LOCAL_DOPPLER_MODELS[0].id, modelIdentity: LOCAL_DOPPLER_MODELS[0].identity,
  adapterIdentities: [], evidence: 'Scripted acceptance fixture only', partition: fixturePartition }] });
// The 27B plan a public room may use, with two scripted computers in place of the approved ones.
const stagedRow = LOCAL_DOPPLER_MODELS.find(model => model.partitionPlans?.pooled);
const stagedPlan = stagedRow.partitionPlans.pooled.partitionPlanId, stagedIds = [fixturePartition.participantA, fixturePartition.participantB];
const stagedPartition = { schema: 'reploid.partition-selection/v2', planId: stagedPlan, coordinatorId: stagedIds[0], route: { schema: 'reploid.partition-route/v1',
  planId: stagedPlan, modelId: stagedRow.id, modelIdentity: stagedRow.identity, activation: { schema: 'doppler.activation-tensor/v1', dtype: 'f32', hiddenSize: 64, precision: 'f32', components: 1, elementStrideBytes: 4 },
  stages: stagedIds.map((participantId, index) => ({ index, participantId, transportId: 'connection-' + index, residentId: 'resident-' + index, executionId: 'execution-' + index })) } };
const stagedRelease = JSON.stringify({ approvals: [{ modelId: stagedRow.id, modelIdentity: stagedRow.identity, adapterIdentities: [],
  evidence: 'Scripted acceptance fixture only', partition: { planId: stagedPlan, stages: stagedIds } }] });

// Five scripted phone tasks, not human observations or inference qualification.
// Production session, storage, permissions and UI; injected discovery/execution.
async function mount(page, { available = true, attachment = null, staged = false, whole = false } = {}) {
  await page.route('**/config/partition-releases.json', route => route.fulfill({ contentType: 'application/json', body: staged ? stagedRelease : fixtureRelease }));
  await page.goto('/?view=chat');
  await page.locator('[data-chat-workspace]').waitFor();
  await page.evaluate(async ({ available, partition, recipients, modelId, attachment, whole }) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { createWorkSwarm } = await import('/host/work-swarm.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { partitionPrivacyBinding } = await import('/vendor/reploid/chat/execution-policy.js');
    const listeners = new Set(), jobs = new Map();
    const model = { ...CANONICAL_CHAT_MODELS.find(item => item.id === modelId), selectionId: 'test-partition',
      availability: 'ready', partition };
    const [participantA, participantB] = recipients;
    const { orderedPartitionDisclosure } = await import('/vendor/reploid/contracts/partition-disclosure.js');
    const requesterId = 'peer:' + 'c'.repeat(24);
    // What discovery sees of an ordered route: one computer for each stage, by its index.
    let stages = partition.route ? recipients.map((_id, index) => index) : [];
    const partitionPeers = () => stages.map(index => ({ available: true, transportId: 'connection-' + index, participantId: recipients[index],
      description: { index, phase: 'ready', offer: { id: model.id, identity: model.identity },
        models: [{ id: model.id, identity: model.identity, index, planId: partition.planId, availability: 'ready' }] } }));
    const partitions = {
      getModels: () => available ? [model] : [],
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      async generate(request, controls) {
        const ids = { threadId: request.threadId, attemptId: request.attemptId };
        const privacyBinding = await partitionPrivacyBinding(request, recipients, partition.route ?? partition);
        const disclosure = partition.route ? orderedPartitionDisclosure({ schema: 'reploid.partition-attempt/v2', ...ids, route: partition.route, requesterId, placementGeneration: 0 }, privacyBinding)
          : 'partition-activations-and-tokens';
        const approved = await controls.requestApproval({ ...ids, ...partition, id: crypto.randomUUID(), peerId: participantA, privacyBinding,
          recipientIdentity: participantA, operation: 'generate-partition', disclosure,
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [],
          input: { messages: request.messages, recipients: partition.route ? [...recipients, requesterId] : recipients },
          expiresAt: Date.now() + 60000 });
        if (!approved) throw Error('Disclosure declined');
        controls.signal.throwIfAborted();
        controls.onState({ ...ids, status: 'executing', execution: { provider: 'peer', placement: 'two-device-layer-partition',
          participantA, participantB } });
        let content = '', sequence = 0;
        await new Promise((resolve, reject) => {
          const cleanup = () => { controls.signal.removeEventListener('abort', abort); jobs.delete(ids.threadId); };
          const abort = () => { cleanup(); reject(controls.signal.reason); };
          controls.signal.addEventListener('abort', abort, { once: true });
          jobs.set(ids.threadId, {
            delta(text) { content += text; controls.onDelta({ ...ids, sequence: sequence++, text }); },
            finish() { cleanup(); resolve(); },
            fail() { cleanup(); reject(Error('Contributor disconnected')); }
          });
        });
        return { ...ids, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content };
      }
    };
    const arrive = () => { available = true; listeners.forEach(fn => fn()); };
    const leave = () => { available = false; listeners.forEach(fn => fn()); };
    // Script discovery and execution. The real swarm owns this browser's contribution preferences.
    const swarm = createWorkSwarm({ storage: localStorage });
    const session = createChatSession({ partitions, swarm: { ...swarm, async connect() {}, ...(partition.route ? { getState: () => ({ ...swarm.getState(),
      partitionPeers: partitionPeers(), consumer: { connectionState: 'connected', peers: [] }, ...(whole ? { discoveryScope: 'private' } : {}) }) } : {}) }, storage: localStorage,
      ...(partition.route ? { requesterIdentity: () => requesterId } : {}) });
    const loseStage = index => { stages = stages.filter(item => item !== index); available = false; listeners.forEach(fn => fn()); session.refreshNetwork(); };
    if (attachment) await session.saveDraft(session.getState().selectedId, { text: '', files: [attachment] });
    // The React product over this session, in place of the page's own.
    const root = document.createElement('div'); document.body.replaceChildren(root);
    // Pin the scripted partition route and its two recipients for these journeys.
    const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    // The scripted route is the conversation's model, as if chosen in Answer on.
    mountPoolday(root, { host: { chat: session, async close() { await session.close(); await swarm.close(); } },
      viewState: { privacy, chosenModel: whole ? CANONICAL_CHAT_MODELS.find(item => item.id === modelId) : model, executionLocation: 'network' } });
    window.journey = { session, jobs, arrive, leave, loseStage };
  }, { available, attachment, whole, partition: staged ? stagedPartition : fixturePartition, recipients: stagedIds, modelId: staged ? stagedRow.id : LOCAL_DOPPLER_MODELS[0].id });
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
async function newThread(page) {
  await navigateWorkspace(page, 'threads');
  await page.locator('[data-new-thread]').click();
}
async function select(page, id) {
  await navigateWorkspace(page, 'threads');
  await page.locator(`[data-thread-item-id="${id}"]`).click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
});

test('scripted first visit: late capacity preserves draft, Send authorizes before output', async ({ page }) => {
  await mount(page, { available: false });
  await page.locator('[data-composer-input]').fill('What can you help with?');
  await expect(page.locator('[data-composer-send]')).toBeDisabled();
  await expect(page.locator('[data-retry-connection]')).toHaveCount(0);
  await page.evaluate(() => window.journey.arrive());
  await expect(page.locator('[data-composer-input]')).toHaveValue('What can you help with?');
  await page.locator('[data-composer-send]').click();
  await approve(page); await emit(page, 'Scripted answer, supplied by the test.');
  await expect(page.locator('[data-message-role="assistant"]')).toContainText('Scripted answer');
  await expect(page.locator('[data-composer-stop]')).toBeHidden();
  await navigateWorkspace(page, 'computers');
  await selectComputersTab(page, 'contribute');
  // No GPU here: Answer requests is drawn off and disabled (c28b91a5e) while its saved default stays on.
  const contribution = page.getByRole('switch', { name: 'Answer requests' });
  await expect(contribution).not.toBeChecked();
  await expect(contribution).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'))).not.toBe('false');
  const files = page.getByRole('switch', { name: 'Share model files' });
  await expect(files).toBeChecked();
  await files.click();
  await expect(files).not.toBeChecked();
});

test('saved draft attachment: disclosed text, usable citation and copying', async ({ page }) => {
  await mount(page, { attachment: { name: 'notes.txt', text: 'Delivery may happen Friday.' } });
  await expect(page.locator('[data-composer-attach], [data-composer-files]')).toHaveCount(0);
  await expect(page.locator('[data-attachments-preview]')).toContainText('notes.txt');
  await send(page, 'What commitment is stated?');
  expect(await page.evaluate(() => JSON.stringify(window.journey.session.getState().activeThread.attempts.at(-1).request.messages))).toContain('Delivery may happen Friday.');
  await approve(page); await emit(page, 'Friday is possible, not promised. [D1:P1]');
  await page.locator('[data-source-reference]').click();
  await expect(page.locator('[id$="D1-P1"]')).toBeFocused();
  await expect(page.locator('[id$="D1-P1"]')).toContainText('Delivery may happen Friday.');
  await page.locator('[data-message-role="assistant"] [data-copy-message]').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Friday is possible, not promised. [D1:P1]');
});

test('scripted multitasking: Stop is isolated; completed answer and draft survive reload', async ({ page }) => {
  await mount(page); await send(page, 'First question'); await approve(page); await emit(page, 'First partial', false);
  const first = await page.evaluate(() => window.journey.session.getState().selectedId);
  await newThread(page); await send(page, 'Second question'); await approve(page); await emit(page, 'Second partial', false);
  const second = await page.evaluate(() => window.journey.session.getState().selectedId);
  await select(page, first); await stop(page).click();
  await expect.poll(() => page.evaluate(() => window.journey.session.getState().runningIds)).toEqual([second]);
  await select(page, second); await emit(page, ' complete.');
  await page.locator('[data-composer-input]').fill('Saved follow-up');
  await mount(page); await select(page, second);
  await expect(page.locator('[data-message-role="assistant"]')).toContainText('Second partial complete.');
  await expect(page.locator('[data-composer-input]')).toHaveValue('Saved follow-up');
  await select(page, first); await expect(page.locator('[data-message-role="assistant"]')).toContainText('First partial');
});

test('scripted contributor loss: explicit retry keeps the partial response separate', async ({ page }) => {
  await mount(page); await send(page, 'Explain this'); await approve(page); await emit(page, 'Partial before departure.', false);
  await page.evaluate(() => window.journey.jobs.get(window.journey.session.getState().selectedId).fail());
  await page.locator('[data-retry-attempt]').click();
  await approve(page); await emit(page, 'Complete replacement answer.');
  await expect(page.locator('[data-message-role="assistant"]')).toHaveCount(2);
  await expect(page.locator('[data-message-role="assistant"]').first()).toContainText('Partial before departure.');
  // The retry is its own answer; the failed one keeps its partial text and its note.
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Complete replacement answer.');
});

test('scripted contributor loss with no computer left: the failed turn says why and offers no Retry that cannot run', async ({ page }) => {
  await mount(page); await send(page, 'Explain this'); await approve(page); await emit(page, 'Partial before departure.', false);
  await page.evaluate(() => { window.journey.leave(); window.journey.jobs.get(window.journey.session.getState().selectedId).fail(); });
  const turn = page.locator('[data-message-role="assistant"]');
  const details = turn.locator('details[data-answer-activity]');
  await expect(details.locator('[data-copy-error]')).toBeHidden();
  await details.locator('summary').click();
  await expect(details.locator('[data-copy-error]')).toBeVisible();
  await details.locator('summary').click();
  await expect(turn.locator('[data-recovery-note]')).toBeVisible();
  await expect(page.locator('[data-retry-attempt]')).toHaveCount(0);
  await page.screenshot({ path: process.env.REPLOID_E2E_SHOTS ? `${process.env.REPLOID_E2E_SHOTS}/failed-turn-off.png` : undefined });
  // The computer returns: Retry is the one way on, and the reason is gone.
  await page.evaluate(() => window.journey.arrive());
  await expect(page.locator('[data-retry-attempt]')).toBeVisible();
  await expect(turn.locator('[data-recovery-note]')).toHaveCount(0);
  await page.screenshot({ path: process.env.REPLOID_E2E_SHOTS ? `${process.env.REPLOID_E2E_SHOTS}/failed-turn-ready.png` : undefined });
  await page.locator('[data-retry-attempt]').click();
  await approve(page); await emit(page, 'Complete replacement answer.');
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Complete replacement answer.');
});

for (const width of [320, 390]) {
  test(`a split answer that loses a stage names it in the chat and on the other computer at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await mount(page, { staged: true }); await send(page, 'Explain this'); await approve(page); await emit(page, 'Partial before departure.', false);
    await page.evaluate(() => { window.journey.loseStage(1); window.journey.jobs.get(window.journey.session.getState().selectedId).fail(); });
    const turn = page.locator('[data-message-role="assistant"]');
    await expect(turn).toContainText('Partial before departure.');
    await expect(turn).toContainText('Connection to stage 2 of 2 lost. Partial answer unverified.');
    await expect(turn.locator('[data-recovery-note]')).toContainText('No computer found for stage 2 of 2');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`lost-stage-${width}.png`) });
    await navigateWorkspace(page, 'computers');
    await page.locator('[data-quiet-computers]').click();
    await page.locator('[data-computer-id="connection-0"]').click();
    await expect(page.locator('[data-computer-details-dialog] [data-computer-detail]')).toHaveText('Stage prepared. No computer found for stage 2 of 2.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`lost-stage-computer-${width}.png`) });
  });
}

for (const width of [320, 390]) {
  test(`a whole model nobody serves offers its ready split with one button at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await mount(page, { available: false, staged: true, whole: true });
    await page.locator('[data-composer-input]').fill('Explain this');
    const offer = page.locator('[data-review-shared-model]');
    // Every stage is ready and the route is not there yet: the page waits for it and does not say that nobody is there.
    await expect(page.getByText('All 2 stages are ready. Waiting for them to connect…')).toBeVisible();
    await expect(page.getByText('No eligible computer found')).toHaveCount(0);
    await expect(offer).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`split-connecting-${width}.png`) });
    await page.evaluate(() => window.journey.arrive());
    await expect(offer).toHaveText('Use split model');
    await expect(page.getByText(`${stagedRow.name} is ready split across 2 computers.`)).toBeVisible();
    await expect(page.locator('[data-composer-send]')).toBeDisabled();
    const box = await offer.boundingBox();
    expect(box.x >= 0 && box.x + box.width <= width).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`split-offer-${width}.png`) });
    // The button chooses the split and keeps the draft. Nothing is sent until Send.
    await offer.click();
    await expect(offer).toHaveCount(0);
    await expect(page.locator('[data-composer-input]')).toHaveValue('Explain this');
    expect(await page.evaluate(() => window.journey.jobs.size)).toBe(0);
    await page.locator('[data-composer-send]').click();
    await approve(page); await emit(page, 'Answer from the split.');
    await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Answer from the split.');
  });
}

test('scripted Send grants no future sharing and Stop preserves the partial answer', async ({ page }) => {
  await mount(page); await send(page, 'First message'); await approve(page); await emit(page, 'First answer.');
  await send(page, 'Follow-up'); await approve(page); await emit(page, 'Partial follow-up', false);
  expect(await page.evaluate(() => window.journey.session.getState().activeThread.grants)).toEqual([]);
  await stop(page).click();
  await expect.poll(() => page.evaluate(() => window.journey.jobs.size)).toBe(0);
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Partial follow-up');
  await page.setViewportSize({ width: 390, height: 460 });
  await page.locator('[data-composer-input]').focus();
  await expect(page.locator('[data-composer-input]')).toBeInViewport();
});

test('Search Wikipedia discloses the recipient before opt-in and stays off after reload', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto('/?view=settings');
  const advanced = page.locator('[data-settings-advanced] > summary');
  const row = page.locator('[data-browser-search-toggle]');
  const toggle = row.getByRole('switch', { name: 'Search Wikipedia', exact: true });
  await advanced.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await expect(row.getByText(/sends your current message to Wikipedia \(en\.wikipedia\.org\)/)).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await advanced.click();
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
});

test('phone journey: open a thread, visit Settings, return to the same unsent draft and send with the keyboard open', async ({ page }) => {
  await mount(page);
  await send(page, 'First question'); await approve(page); await emit(page, 'First answer.');
  await newThread(page);
  await send(page, 'Second question'); await expect.poll(() => page.evaluate(() => window.journey.jobs.size)).toBeGreaterThan(0); await emit(page, 'Second answer.');
  await expect(page.locator('[data-message-role=assistant]')).toContainText('Second answer.');
  const first = await page.evaluate(() => window.journey.session.getState().threads.find(thread => thread.messages[0]?.content === 'First question').id);
  await select(page, first);
  await expect(page.locator('[data-message-role=assistant]')).toContainText('First answer.');
  const input = page.locator('[data-composer-input]');
  await input.fill('Unsent follow-up');
  await navigateWorkspace(page, 'settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await navigateWorkspace(page, 'chat');
  await expect(input).toHaveValue('Unsent follow-up');
  expect(await page.evaluate(() => window.journey.session.getState().selectedId)).toBe(first);
  // The keyboard takes the lower part of the screen.
  await input.focus();
  await page.setViewportSize({ width: 390, height: 440 });
  const button = page.locator('[data-composer-send]');
  await expect(button).toBeInViewport({ ratio: 1 });
  await button.click();
  await expect.poll(() => page.evaluate(() => window.journey.jobs.size)).toBeGreaterThan(0);
  await emit(page, 'Follow-up answer.');
  await expect(page.locator('[data-message-role=assistant]').last()).toContainText('Follow-up answer.');
  await expect(input).toHaveValue('');
});

  });

  test.describe("@ui answer-choice", () => {


// Controlled execution ports, as in production-journey.spec.js: two contributors serve two models. These are UI
// contracts for "Answer on", not physical inference or peer evidence.
async function installTwoContributors(page, initial = [0, 1]) {
  await expect(page.locator('[data-composer-input]')).toBeVisible();
  await page.evaluate(async initial => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { plaintextExecutionRoute, bindExecutionRoute } = await import('/vendor/reploid/chat/execution-policy.js');
    const models = CANONICAL_CHAT_MODELS.slice(0, 2), asked = [];
    let serving = initial.map(index => models[index]), refusal = null;
    const busy = new Set();
    const peerFor = model => 'peer:' + (model === models[0] ? 'a' : 'b').repeat(24);
    const swarm = { getState: () => ({ sharing: false, introductionState: 'connected', consumer: { connectionState: 'connected',
      peers: serving.map(model => ({ peerId: peerFor(model), model: model.id, modelIdentity: model.identity, readiness: 'ready',
        hasInference: true, availableSlots: busy.has(model.id) ? 0 : 1, identityProtocol: 1, admissionProtocol: 2 })),
      connections: serving.map(model => ({ id: peerFor(model), phase: 'connected', channelState: 'open' })) } }),
    async connect() {}, hasProvider: () => serving.length > 0,
    async generate(messages, controls) {
      if (controls.modelId === refusal) {
        refusal = null; busy.add(controls.modelId); session.refreshNetwork();
        throw Error('Provider is busy');
      }
      const peer = peerFor(models.find(model => model.id === controls.modelId));
      const request = { model: { id: controls.modelId, identity: controls.modelIdentity }, privacy: controls.privacy };
      const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [peer] }));
      const preview = { privacyBinding, id: crypto.randomUUID(), providerId: peer, recipientIdentity: peer, operation: 'generate', disclosure: 'public',
        modelId: controls.modelId, modelIdentity: controls.modelIdentity, adapterIdentities: [], input: messages, expiresAt: Date.now() + 10000 };
      if (!await controls.approve(preview)) throw Error('Declined');
      asked.push(controls.modelId); await controls.record({ stage: 'approved', preview });
      controls.onPartial('Controlled answer');
      return { model: controls.modelId, modelIdentity: controls.modelIdentity, adapterIdentities: [], provider: 'doppler', peerId: peer, content: 'Controlled answer' };
    } };
    const session = createChatSession({ storage: null, swarm, models });
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    // A first visitor's view, with the browser storage the page uses for its "Answer on" choice.
    const dispose = mountPoolday(root, { host: { chat: session, close: () => session.close() } });
    window.fixture = { session, asked, models, refuseNext(modelId) { refusal = modelId; }, serve(indices) {
      serving = indices.map(index => models[index]); session.refreshNetwork();
    }, async close() { dispose(); await session.close(); } };
  }, initial);
}

async function send(page, text) {
  await page.locator('[data-composer-input]').fill(text);
  await page.locator('[data-composer-send]').click();
  const allow = page.locator('[data-remote-permission] [data-remote-permission-allow]');
  await expect(allow.or(page.locator('[data-message-stream]').getByText('Controlled answer').last())).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(page.locator('[data-message-stream] [data-message-role=assistant]').last()).toContainText('Controlled answer');
}

// Nothing leaves the test machine: the fixture supplies the contributors.
async function localOnly(page, baseURL) {
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
}

test('Network opens the chosen model in Chat without sending the draft', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.goto('/?view=chat');
  await installTwoContributors(page);
  const target = await page.evaluate(() => window.fixture.models[1]);
  const input = page.locator('[data-composer-input]');
  const draft = 'Keep this question until I send it';
  await input.fill(draft);
  await navigateWorkspace(page, 'computers');
  const chat = page.locator(`[data-computer-chat="${target.selectionId || target.id}"]`);
  await expect(chat).toBeVisible();
  await chat.click();
  await expect(page.locator('[data-open-model]')).toHaveAttribute('data-composer-model-name', target.name);
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  await expect(input).toHaveValue(draft);
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([]);
  await send(page, draft);
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([target.id]);
  await page.evaluate(() => window.fixture.close());
});

test('Pair a desktop opens its form directly from privacy and Back restores the draft', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/?view=chat');
  const input = page.locator('[data-composer-input]');
  await input.fill('Unsent question');
  await page.locator('[data-open-privacy]').click();
  await page.locator('[data-privacy-pair-desktop]').click();
  await expect(page.locator('[data-owner-pairing-link-field]')).toBeVisible();
  await expect(page.locator('[data-computers-heading="devices"]')).toBeVisible();
  await page.goBack();
  await expect(input).toHaveValue('Unsent question');
  await expect(page.locator('[data-privacy-dialog]')).toBeHidden();
});

test('an admission refusal shows one capacity recovery without silently changing model or sending', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await localOnly(page, baseURL);
  await page.goto('/?view=chat'); await installTwoContributors(page);
  const [first, other] = await page.evaluate(() => window.fixture.models.map(({ id, name }) => ({ id, name })));
  const audience = page.locator('[data-composer-audience]');
  const expectDisclosureFits = async () => {
    await expect(audience).toBeVisible();
    expect(await audience.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  };
  await expectDisclosureFits();
  const chip = page.locator('[data-open-model]');
  await expect(chip).toHaveAttribute('aria-label', new RegExp(first.name + ', Ready$'));
  await page.evaluate(id => window.fixture.refuseNext(id), first.id);
  await page.locator('[data-composer-input]').fill('A question that should not be resent');
  await page.locator('[data-composer-send]').click();
  const turn = page.locator('[data-message-role=assistant]').last();
  await expect(turn.locator('[data-retry-attempt]')).toHaveCount(0);
  await expect(page.locator('[data-open-model]')).toHaveAttribute('data-availability', 'busy');
  await expectDisclosureFits();
  // The action opens options with disclosure. It neither applies the model nor resends.
  await turn.getByRole('button', { name: 'See ' + other.name + ' options' }).click();
  await expect(page.locator('[data-sheet-disclosure]')).toBeVisible();
  await expect(chip).toHaveAttribute('data-composer-model-name', first.name);
  await expect(page.locator('[data-next-model]')).toBeVisible();
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(chip).toHaveAttribute('data-composer-model-name', first.name);
  await page.evaluate(() => window.fixture.close());
});

test('New thread and the next visit keep the model and computer chosen in Answer on', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.goto('/?view=chat');
  await installTwoContributors(page);
  const chip = page.locator('[data-open-model]');
  await expect(chip).toHaveAttribute('aria-label', /^Answer on /);
  const name = await page.locator('[data-open-model]').getAttribute('data-composer-model-name');
  const { defaultId, other } = await page.evaluate(name => {
    const defaultId = window.fixture.models.find(model => model.name === name)?.id;
    const other = window.fixture.models.find(model => model.id !== defaultId);
    return { defaultId, other: { id: other.id, name: other.name } };
  }, name);
  expect(defaultId).not.toBe(other.id);
  // Choose the other model on Contributors, as a person would.
  await chip.click();
  await expect(page.locator('[data-change-model]')).toHaveCount(0);
  await expect(page.locator('[data-execution-choice=network] input')).toBeChecked();
  await page.locator(`[data-model-picker] [data-choice-group=ready] input[value="${other.id}"]`).click();
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  await expect(chip).toHaveAttribute('aria-label', new RegExp(`^Answer on Contributors · ${other.name}`));
  await send(page, 'First question');
  // New thread: the same model and computer, and the answer is asked of that model.
  if (!await page.locator('[data-new-thread]').isVisible()) await navigateWorkspace(page, 'threads');
  await page.locator('[data-new-thread]').click();
  await expect(page.locator('[data-message-stream] [data-message-id]')).toHaveCount(0);
  await expect(chip).toHaveAttribute('aria-label', `Answer on Contributors · ${other.name}, Ready`);
  await send(page, 'Second question');
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([other.id, other.id]);
  await page.evaluate(() => window.fixture.close());

  // The next visit starts there too: the stored choice is read by the shipped page itself.
  await page.reload();
  await installTwoContributors(page);
  await expect(chip).toHaveAttribute('aria-label', `Answer on Contributors · ${other.name}, Ready`);
  await page.locator('[data-composer-input]').fill('Third question');
  await page.locator('[data-composer-send]').click();
  // It does not ask "Where should this run?" again.
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  await expect(page.locator('[data-message-stream] [data-message-role=assistant]').last()).toContainText('Controlled answer');
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([other.id]);
  await page.evaluate(() => window.fixture.close());
});

test('the shipped page reads the stored Answer on choice and waits for it while no computer is found', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.goto('/?view=chat');
  const model = await page.evaluate(async () => {
    const { CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const model = CANONICAL_CHAT_MODELS.at(-1);
    localStorage.setItem('reploid.answer-choice.v1', JSON.stringify({ selectionId: model.id, identity: model.identity, route: 'contributors', picked: true }));
    return { name: model.name };
  });
  await page.reload();
  // The network is unreachable here, so nothing shows the model absent: the choice keeps its place on Contributors.
  await expect(page.locator('[data-open-model]')).toHaveAttribute('aria-label', new RegExp(`^Answer on Contributors · ${model.name}`));
  await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
});

// FIRST-02 in docs/critical-user-journeys.json, on the shipped page: the bar is type and send.
test('a first visitor types and sends once, and the model the composer named is the model asked', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.goto('/?view=chat');
  await installTwoContributors(page);
  // Nothing was chosen: the composer names the destination and model without an ambient disclosure.
  await expect(page.locator('[data-open-model]')).toHaveAttribute('aria-label', /^Answer on Contributors · .+, Ready$/);
  await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
  const name = await page.locator('[data-open-model]').getAttribute('data-composer-model-name');
  const named = await page.evaluate(name => window.fixture.models.find(model => model.name === name)?.id, name);
  expect(named).toBeTruthy();
  await page.locator('[data-composer-input]').fill('First question');
  await page.locator('[data-composer-send]').click();
  // One press: no sheet and no permission prompt stand between Send and the answer.
  const answer = page.locator('[data-message-stream] [data-message-role=assistant]').last();
  await expect(answer).toContainText('Controlled answer');
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  await expect(page.locator('[data-remote-permission] [data-remote-permission-allow]')).toBeHidden();
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([named]);
  await expect(answer.locator('[data-execution-activity]')).toContainText(name);
  // The page's own choice is not stored as the visitor's pick.
  expect(await page.evaluate(() => localStorage.getItem('reploid.answer-choice.v1'))).toBeNull();
  // The conversation continues on the same model.
  await send(page, 'Second question');
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([named, named]);
  await page.evaluate(() => window.fixture.close());
});


test('first visit at 390px: no idle status strip, late offer and typed draft fallback', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=chat');
  await page.clock.install();
  await installTwoContributors(page, []);
  const chip = page.locator('[data-open-model]');
  const field = page.locator('[data-composer-input]');
  const sendButton = page.locator('[data-composer-send]');
  await field.fill('Recommend three detective shows.');
  await page.clock.fastForward(8_000);
  await expect(sendButton).toBeDisabled();
  await expect(page.locator('[data-composer-status-row], [data-prompt-disclosure], [data-retry-connection]')).toHaveCount(0);
  await expect(page.locator('[data-open-privacy]')).toBeVisible();
  const [first, second] = await page.evaluate(() => window.fixture.models.map(({ id, name }) => ({ id, name })));
  await page.evaluate(() => window.fixture.serve([0]));
  await expect(chip).toHaveAttribute('aria-label', `Answer on Contributors · ${first.name}, Ready`);
  const audience = page.locator('[data-composer-audience]');
  await expect(audience).toBeVisible();
  expect(await audience.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.evaluate(() => window.fixture.serve([1]));
  await expect(chip).toHaveAttribute('aria-label', `Answer on Contributors · ${second.name}, Ready`);
  await expect(field).toHaveValue('Recommend three detective shows.');
  await expect(page.locator('[data-composer-status-row], [data-prompt-disclosure]')).toHaveCount(0);
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([]);
  await sendButton.click();
  await expect(page.locator('[data-message-role=assistant]').last()).toContainText('Controlled answer');
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([second.id]);
  await page.evaluate(() => window.fixture.close());
});

test('a ready contributor wins over cached local weights, and an explicit local choice stays local', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=chat');
  await page.clock.install();
  await installTwoContributors(page, [1]);
  await page.evaluate(() => {
    const { session, models } = window.fixture;
    session.setCachedModels([models[0]]);
  });
  await page.clock.fastForward(8_000);
  const chip = page.locator('[data-open-model]');
  const [local, remote] = await page.evaluate(() => window.fixture.models.map(({ name }) => name));
  await expect(chip).toHaveAttribute('aria-label', `Answer on Contributors · ${remote}, Ready`);
  await page.evaluate(() => window.fixture.serve([]));
  await expect(chip).toHaveAttribute('aria-label', new RegExp(`Answer on This computer · ${local}`));
  await page.evaluate(() => window.fixture.serve([1]));
  await expect(chip).toHaveAttribute('aria-label', `Answer on Contributors · ${remote}, Ready`);
  await chip.click();
  await page.locator('[data-execution-choice=local]').click();
  await page.locator('[data-model-picker-close]').click();
  await expect(chip).toHaveAttribute('aria-label', new RegExp(`Answer on This computer · ${local}`));
  await expect(page.locator('[data-model-dialog]')).toBeHidden();
  expect(await page.evaluate(() => window.fixture.asked)).toEqual([]);
  await page.evaluate(() => window.fixture.close());
});

test('Allow once shares exactly the displayed answer and keeps network answers off', async ({ page, baseURL }) => {
  await localOnly(page, baseURL);
  await page.goto('/?view=chat');
  await installTwoContributors(page);
  await send(page, 'First answer');
  await page.evaluate(() => window.fixture.session.setRemoteAnswersEnabled(false));

  const composer = page.locator('[data-composer-input]');
  const allow = page.getByRole('button', { name: 'Allow once' });
  await composer.fill('Allow this answer only');
  await page.locator('[data-composer-send]').click();
  await expect(allow).toBeVisible();
  // Activity behind a disclosure must stay out of the text, including on the opening frame.
  const surface = await page.locator('dialog[data-remote-permission]').evaluate(dialog => {
    const style = getComputedStyle(dialog);
    return { background: style.backgroundColor, opacity: style.opacity, animation: style.animationName };
  });
  expect(surface.background).toMatch(/^rgb\(/);
  expect(surface.opacity).toBe('1');
  expect(surface.animation).toBe('none');
  expect(await page.evaluate(() => window.fixture.asked.length)).toBe(1);
  await allow.click();
  await expect(page.locator('[data-message-role=assistant]').last()).toContainText('Controlled answer');
  expect(await page.evaluate(() => window.fixture.session.getState().remoteAnswersEnabled)).toBe(false);

  await composer.fill('Keep this answer private');
  await page.locator('[data-composer-send]').click();
  await expect(allow).toBeVisible();
  await page.locator('[data-remote-permission-decline]').click();
  expect(await page.evaluate(() => window.fixture.asked.length)).toBe(2);
  await page.evaluate(() => window.fixture.close());
});

test('Poolday asks a Node server that ?server= names, over HTTP, with no network connection of its own', async ({ page, baseURL }) => {
  const { createServer } = await import('node:http');
  const { createTextApi } = await import('../../server/text-api.js');
  const { createExecutionPolicy, bindExecutionRoute, plaintextExecutionRoute } = await import('../../packages/reploid/src/chat/execution-policy.js');
  const [served] = LOCAL_DOPPLER_MODELS;
  const ANSWERING = 'peer:' + 'd'.repeat(24);
  const asked = [];
  const api = createTextApi({ production: false, allowUnbilledTest: true, authorize: async () => true, authenticate: async () => ({ subject: 'poolday-page' }),
    inference: { origins: [new URL(baseURL).origin] },
    executionPolicyFor: () => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }),
    participant: { executionClass: 'public-pool', getState: () => ({ models: [{ id: served.id, identity: served.identity, availability: 'ready' }] }),
      // A stand-in for one other computer: it binds the route it would send on as the peer mesh does
      // (mesh/peer-generation.js), then answers.
      async generate(request, controls) {
        asked.push(request.model.id);
        const privacyRequest = { model: { id: served.id, identity: served.identity, adapters: [] }, privacy: request.privacy };
        const privacyBinding = await bindExecutionRoute(privacyRequest, plaintextExecutionRoute(privacyRequest, { recipients: [ANSWERING],
          route: { schema: 'reploid.mesh-route/v1', providerId: ANSWERING, offerId: 'offer-node-server-test', backend: 'doppler' } }));
        const approved = await controls.requestApproval({ threadId: request.threadId, attemptId: request.attemptId, modelId: served.id,
          modelIdentity: served.identity, adapterIdentities: [], providerId: ANSWERING, recipientIdentity: ANSWERING, recipients: [ANSWERING],
          input: { messages: request.messages }, privacyBinding });
        if (approved !== true) throw new Error('The test route was not approved');
        const content = 'The Node server answered this question.';
        return { model: served.id, modelIdentity: served.identity, provider: 'doppler', adapterIdentities: [], content,
          completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 7, generatedTokenCount: 6, stopReason: 'eos-token' } };
      } } });
  const server = createServer(api.handle);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const nodeServer = `http://127.0.0.1:${server.address().port}`;
  const sockets = [], origins = new Set(), errors = [];
  page.on('websocket', socket => sockets.push(socket.url()));
  page.on('request', request => origins.add(new URL(request.url()).origin));
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.peerConnections = 0;
    const Native = window.RTCPeerConnection;
    if (Native) window.RTCPeerConnection = class extends Native { constructor(...args) { super(...args); window.peerConnections += 1; } };
  });
  try {
    await page.goto(`/?server=${encodeURIComponent(nodeServer)}`);
    await navigateWorkspace(page, 'chat');
    await expect(page.locator('[data-open-model]')).toHaveAttribute('aria-label', /Ready$/, { timeout: 30000 });
    await page.locator('[data-composer-input]').fill('Say hello.');
    await page.locator('[data-composer-send]').click();
    const permission = page.locator('[data-remote-permission] [data-remote-permission-allow]');
    const answer = page.locator('[data-message-stream] [data-message-role=assistant]').last();
    await expect(answer.or(permission)).toBeVisible({ timeout: 30000 });
    if (await permission.isVisible()) await allowRemoteOnce(page);
    await expect(answer).toContainText('The Node server answered this question.', { timeout: 30000 });
    expect(asked).toEqual([served.id]);
    // The question was asked here, so Jobs lists it, and still says it knows nothing of the server's own jobs.
    await navigateWorkspace(page, 'jobs');
    await expect(page.locator('[data-jobs-recent] [data-job]')).toContainText('Say hello.');
    await expect(page.locator('[data-jobs]').getByText('Jobs requested or run by this browser.')).toBeVisible();
    // Every page opens on the server alone: no crash, no socket, and nothing sent to any other origin.
    for (const path of ['/network', '/work', '/compute', '/improve', '/records', '/models', '/operator', '/experiments']) {
      await page.goto(`${path}?server=${encodeURIComponent(nodeServer)}`);
      await expect(page.locator('main, [role=main]').first()).toBeVisible();
      // Each page renders from the session before the next opens, so an error it throws is seen here.
      await page.waitForLoadState('networkidle');
    }
    expect(errors).toEqual([]);
    expect(sockets).toEqual([]);
    expect(await page.evaluate(() => window.peerConnections)).toBe(0);
    expect([...origins].sort()).toEqual([new URL(baseURL).origin, nodeServer].sort());
  } finally {
    await api.close(); server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); });
  }
});

  });

  test.describe("@ui document-comparison", () => {


async function installFixture(page, createThread = true) {
  // Served from the page root, where the shared tree is overlaid.
  const service = (await readFile('tests/fixtures/chat-service.js', 'utf8')).replace("'../../shared/config/", "'/config/");
  await page.route('**/diagnostic-chat-service.js', route => route.fulfill({ contentType: 'application/javascript', body: service }));
  // Explicitly injected execution proves UI and lifecycle, never answer quality.
  await page.evaluate(async createThread => {
    const [{ createChatSession, CANONICAL_CHAT_MODELS }, { createChatTestService }, { mountPoolday }] = await Promise.all([
      import('/host/chat-session.js'), import('/diagnostic-chat-service.js'), import('/ui/react/app.js')
    ]);
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    globalThis.documentSession = createChatSession({ storage: localStorage, service: createChatTestService() });
    documentSession.setCachedModels(CANONICAL_CHAT_MODELS);
    if (createThread) {
      documentSession.createThread({ sharingScope: 'local' });
      await documentSession.saveDraft(documentSession.getState().selectedId, {
        text: '', files: [{ name: 'notes.txt', text: 'Keep contributions optional.' }]
      });
    }
    globalThis.disposeDocumentView = mountPoolday(root, { host: { chat: documentSession, close: async () => {} } });
  }, createThread);
}

test('saved attachments, export and persisted draft without sample controls', async ({ page }) => {
  await page.goto('/?view=chat'); await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installFixture(page);
  await expect(page.locator('[data-comparison-sample], [data-composer-compare]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('Explain these notes.');
  await expect(page.locator('[data-attachments-preview]')).toContainText('notes.txt');
  await page.locator('[data-composer-send]').click();
  await expect.poll(() => page.evaluate(() => documentSession.getState().activeThread.attempts.map(a => a.status))).toEqual(['completed']);
  await expect(page.locator('[data-message-stream]')).toContainText('Keep contributions optional.');
  await page.locator('[data-execution-trigger]').first().click();
  const download = page.waitForEvent('download');
  await page.locator('[data-conversation-download]').click();
  expect(await readFile(await (await download).path(), 'utf8')).toContain('notes.txt');
  await page.locator('[data-close-inspector]:visible, [data-dialog-close]:visible').first().click();
  await page.locator('[data-composer-input]').fill('Reconsider the deadline.');
  await page.reload(); await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installFixture(page, false);
  if (!await page.locator('[data-thread-item-id]').first().isVisible()) await page.locator('[data-toggle-thread-rail]').click();
  await page.locator('[data-thread-item-id]').first().click();
  await expect(page.locator('[data-composer-input]')).toHaveValue('Reconsider the deadline.');
});

test('study collects consented self-report without uploading feedback', async ({ page }) => {
  const mutations = [];
  page.on('request', request => { if (request.method() !== 'GET') mutations.push(request.url()); });
  await page.goto('/document-study.html');
  await page.locator('[name=participant]').fill('P01');
  for (const name of ['completed', 'sources', 'saved', 'returnIntent']) await page.locator(`[name=${name}]`).selectOption('yes');
  await page.locator('[name=hesitations]').fill('Test fixture only.');
  await page.locator('[name=outcome]').fill('Not a human participant.');
  await page.locator('[name=consent]').check();
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download feedback' }).click();
  const receipt = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(receipt.answers.participant).toBe('P01'); expect(receipt.consent).toBe(true);
  expect(mutations).toEqual([]);
});

  });

  test.describe("@ui scroll-keyboard-mobile", () => {
  test.describe("transcript-scroll", () => {


test.use({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2.75 });

test('long transcript keeps the reading anchor while an answer streams on a phone', async ({ page, baseURL }, info) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  if (process.env.REPLOID_SCROLL_PROFILE) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto('/?view=chat');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  const initial = await metrics();
  await page.evaluate(() => {
    window.__longTranscriptMount = Promise.all([import('/host/chat-session.js'), import('/ui/react/app.js')]).then(([{ createChatSession }, { mountPoolday }]) => {
      const session = createChatSession({ storage: null, models: [] });
      const model = { id: 'fixture', name: 'Fixture model', identity: 'sha256:' + 'c'.repeat(64) };
      const history = Array.from({ length: 240 }, (_, i) => ({ id: 'history-' + i, role: i % 2 ? 'assistant' : 'user',
        content: i % 2 ? `### Earlier answer ${i}\n\n` + 'A paragraph about ordinary work, with a list and a snippet. '.repeat(9)
          + '\n\n- A first item\n- A second item\n\n```js\nconst item = 1;\n```'
          : `Earlier question ${i}: explain the result in more detail.` }));
      const attempt = { id: 'live', status: 'executing', responseId: 'answer', createdAt: 1000, execution: { placement: 'local-webgpu' } };
      const answer = { id: 'answer', role: 'assistant', content: 'The live answer begins.', attemptId: attempt.id };
      const thread = { id: 'long-thread', title: 'Long recorded thread', model, createdAt: 1,
        permissions: { executionLocation: 'local', sharingScope: 'local' }, messages: [...history, answer], attempts: [attempt], grants: [] };
      const listeners = new Set();
      let state = { ...session.getState(), threads: [thread], selectedId: thread.id, activeThread: thread, runningIds: [thread.id], models: [model] };
      const chat = { ...session, getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); } };
      const root = document.createElement('div');
      document.body.replaceChildren(root);
      mountPoolday(root, { host: { chat, close: async () => {} } });
      window.longTranscript = {
        grow(index) {
          const next = { ...thread, messages: [...history, { ...answer, content: answer.content + ('\n\nAdditional streamed text with enough words to start another line.').repeat(index) }] };
          state = { ...state, threads: [next], activeThread: next };
          for (const listener of listeners) listener(state);
        }
      };
    }).catch(error => { window.__longTranscriptError = String(error?.stack || error); });
  });
  await page.waitForFunction(() => Boolean(window.longTranscript || window.__longTranscriptError));
  expect(await page.evaluate(() => window.__longTranscriptError || null)).toBeNull();
  const transcript = page.locator('[data-chat-transcript]');
  await expect(transcript.locator('[data-message-id=history-60]')).toHaveCount(1);
  const mounted = await metrics();
  const positions = await transcript.evaluate(async node => {
    const row = node.querySelector('[data-message-id=history-60]');
    const actualTop = () => row.getBoundingClientRect().top - node.getBoundingClientRect().top;
    const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    row.scrollIntoView({ block: 'start' });
    await paint();
    const before = actualTop();
    let geometryReads = 0;
    for (const name of ['scrollHeight', 'clientHeight']) {
      const { get } = Object.getOwnPropertyDescriptor(Element.prototype, name);
      Object.defineProperty(node, name, { configurable: true, get() { geometryReads++; return get.call(this); } });
    }
    // Idle scroll should not synchronously inspect sizes. ResizeObserver updates geometry when sizes change.
    for (let step = 0; step < 3; step++) { node.scrollTop += 10; await paint(); }
    const idleScrollGeometryReads = geometryReads;
    node.scrollTop -= 30;
    await paint();
    let scans = 0;
    const query = node.querySelectorAll;
    node.querySelectorAll = function (selector) { if (selector === '[data-transcript-watch]') scans++; return query.call(this, selector); };
    const started = performance.now();
    for (let i = 1; i <= 24; i++) {
      window.longTranscript.grow(i);
      await paint();
    }
    const after = actualTop(), wallMs = performance.now() - started;
    node.scrollTop = node.scrollHeight;
    await paint();
    window.longTranscript.grow(25);
    await paint();
    const bottomGap = node.scrollHeight - node.scrollTop - node.clientHeight;
    // A user scrolls back across previously offscreen content while the same answer continues.
    const frames = [];
    let previous = performance.now();
    for (let step = 0; step < 30; step++) {
      node.scrollTop -= 140;
      if (step % 3 === 0) window.longTranscript.grow(26 + step);
      await new Promise(resolve => requestAnimationFrame(resolve));
      const now = performance.now();
      frames.push(now - previous);
      previous = now;
    }
    return { before, after, bottomGap, scans, idleScrollGeometryReads, wallMs, maxScrollFrameMs: Math.max(...frames), longScrollFrames: frames.filter(ms => ms > 24).length };
  });
  const ended = await metrics();
  const duration = (samples, baseline) => Object.fromEntries(['TaskDuration', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration']
    .map(name => [name, Math.round((samples[name] - baseline[name]) * 1000)]));
  const result = { ...positions, mountCpuMs: duration(mounted, initial), streamAndScrollCpuMs: duration(ended, mounted) };
  await info.attach('transcript-metrics', { body: JSON.stringify(result), contentType: 'application/json' });
  if (process.env.REPLOID_SCROLL_PROFILE) console.log(JSON.stringify(result));
  expect(Math.abs(positions.before - positions.after)).toBeLessThanOrEqual(2);
  expect(positions.bottomGap).toBeLessThanOrEqual(2);
  if (!process.env.REPLOID_SCROLL_BASELINE) {
    expect(positions.scans).toBe(0);
    expect(positions.idleScrollGeometryReads).toBe(0);
  }
});

  });

  test.describe("ui-keyboard-viewport", () => {


const NARROW = [320, 390];
const PAGES = ['/', '/network', '/work', '/ask', '/compute', '/records', '/improve', '/examples', '/experiments', '/operator'];
const DRAWERS = [
  { view: 'threads', bar: '[data-toggle-thread-rail]' },
  { view: 'conversation', bar: '[data-workspace-view="conversation"]' },
  { view: 'computers', bar: '[data-workspace-view="computers"]' },
  { view: 'settings', bar: '[data-workspace-view="settings"]' },
];

async function open(page, path) {
  await page.goto(path);
  await page.locator('[data-route-page], [data-chat-workspace]').first().waitFor();
}

for (const width of [390, 1440]) {
  test(`the empty first screen says what this is above the composer at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, '/?view=chat');
    const intro = page.locator('[data-chat-intro]');
    await expect(intro).toBeVisible();
    const [introBox, composerBox] = [await intro.boundingBox(), await page.locator('[data-composer-area]').boundingBox()];
    expect(introBox.y + introBox.height).toBeLessThanOrEqual(composerBox.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`first-screen-${width}.png`) });
  });
}

for (const width of [320, 390, 1440]) {
  test(`the first address opens Mesh: this computer, a way to add one, and the public network at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, '/');
    await expect(page.getByRole('heading', { name: 'Mesh', level: 1 })).toBeVisible();
    const own = page.locator('[data-mesh-own]');
    await expect(own.locator('[data-local-roster-computer]')).toContainText('This computer');
    await expect(own.locator('[data-mesh-pair]')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Public network' })).toBeInViewport();
    await expect(page.locator('[data-composer-input]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`mesh-${width}.png`) });
  });

  test(`Jobs says it lists this browser only before there are any, at ${width}px`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: 844 });
    for (const address of ['/?view=jobs', `/?server=${encodeURIComponent(new URL(baseURL).origin)}&view=jobs`]) {
      await open(page, address);
      const jobs = page.locator('[data-jobs]');
      await expect(jobs.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
      await expect(jobs.getByText('Jobs requested or run by this browser.')).toBeInViewport();
      await expect(jobs.locator('[data-jobs-empty]')).toContainText('No jobs in this browser yet.');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await page.screenshot({ path: info.outputPath(`jobs-${width}.png`) });
  });
}

test('operator tools have their own page, and Computers does not show them', async ({ page }) => {
  await open(page, '/operator');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('[data-operator-statement]')).toContainText('node server/fleet/credit-statement.js statement.json');
  await open(page, '/?view=computers&tab=contribute');
  await expect(page.locator('[data-this-computer]')).toBeVisible();
  await expect(page.locator('[data-specialized-jobs]')).toHaveCount(0);
  await expect(page.getByText('credit-statement.js')).toHaveCount(0);
});

/** Opens every disclosure that is showing (nested ones appear after their parent opens). */
async function expandAll(page) {
  for (let pass = 0; pass < 4; pass++) {
    const opened = await page.evaluate(() => {
      let count = 0;
      for (const details of document.querySelectorAll('details:not([open])')) {
        if (details.closest('[hidden], dialog:not([open]), .pool-menu') || details.classList.contains('pool-menu')) continue;
        details.open = true;
        count += 1;
      }
      return count;
    });
    if (!opened) break;
  }
}

/** Page overflow, and controls that reach past the viewport (inside a region that scrolls on its own is fine). */
function layoutProblems() {
  const width = window.innerWidth;
  const problems = [];
  const overflow = document.documentElement.scrollWidth - width;
  if (overflow > 0) problems.push(`page scrolls sideways by ${overflow}px`);
  const controls = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="switch"], [role="radio"]';
  const scrollsOnItsOwn = (element) => {
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (['auto', 'scroll'].includes(style.overflowX) && node.scrollWidth > node.clientWidth) {
        const box = node.getBoundingClientRect();
        return box.left >= -1 && box.right <= width + 1;
      }
    }
    return false;
  };
  for (const control of document.querySelectorAll(controls)) {
    if (control.closest('[hidden], dialog:not([open]), details:not([open]) > :not(summary)')) continue;
    const box = control.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(control).visibility === 'hidden') continue;
    if ((box.right > width + 1 || box.left < -1) && !scrollsOnItsOwn(control)) {
      const name = control.getAttribute('aria-label') || control.textContent.trim().slice(0, 40) || control.tagName;
      problems.push(`${name} spans ${Math.round(box.left)}..${Math.round(box.right)} of ${width}`);
    }
  }
  return problems;
}

/** What has focus, whether a ring shows on it (or on the field that wraps it), and whether it is in view. */
function focusState() {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  const ring = (node) => {
    if (!node) return false;
    const style = getComputedStyle(node);
    return (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || (style.boxShadow && style.boxShadow !== 'none');
  };
  const box = element.getBoundingClientRect();
  return {
    name: (element.getAttribute('aria-label') || element.textContent || element.tagName).trim().slice(0, 50),
    programmatic: element.getAttribute('tabindex') === '-1',
    ring: ring(element) || ring(element.closest('.pool-focus-within')) || ring(element.closest('.pool-choice, .pool-option, .pool-segment')),
    inView: box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth,
    inDrawer: !!element.closest('.pool-drawer'),
    inDialog: !!element.closest('dialog[open]'),
    inBar: !!element.closest('.pool-workspace-bar'),
    inMain: !!element.closest('.pool-workspace-main'),
  };
}

async function tabThrough(page, count) {
  const seen = [];
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(focusState);
    if (state) seen.push(state);
  }
  return seen;
}

test.describe('narrow screens', () => {
  for (const width of NARROW) {
    test(`${width}px: no sideways scroll and no clipped controls on any page or drawer`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const targets = [...PAGES, ...DRAWERS.map((drawer) => `/?view=${drawer.view}`)];
      const problems = [];
      for (const target of targets) {
        await open(page, target);
        await expandAll(page);
        for (const problem of await page.evaluate(layoutProblems)) problems.push(`${target}: ${problem}`);
      }
      expect(problems).toEqual([]);
    });
  }

  test('320px: dialogs fit the screen and show the control that takes focus', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, '/?view=chat');
    await expect(page.locator('[data-composer-audience]')).toBeVisible();
    for (const [opener, panel] of [['[data-open-model]', '[data-model-picker]'], ['[data-open-privacy]', '[data-privacy-dialog]']]) {
      await page.locator(opener).first().focus();
      await page.keyboard.press('Enter');
      const dialog = page.locator(`dialog[open]${panel}`);
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
      expect(await page.evaluate(layoutProblems)).toEqual([]);
      const state = await page.evaluate(focusState);
      expect(state?.inDialog).toBe(true);
      expect(state?.inView).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(opener).first()).toBeFocused();
    }
  });
});

test.describe('keyboard and focus', () => {
  // One test a page: each presses Tab forty times.
  for (const target of ['/', '/?view=chat', '/?view=jobs', ...DRAWERS.map((drawer) => `/?view=${drawer.view}`), '/ask', '/records', '/examples']) {
    test(`every control on ${target} shows a focus ring when tabbed to`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await open(page, target);
      const seen = await tabThrough(page, 40);
      expect(seen.some((state) => !state.programmatic)).toBe(true);
      expect([...new Set(seen.filter((state) => !state.programmatic && !state.ring).map((state) => state.name))]).toEqual([]);
    });
  }

  for (const width of [390, 1280]) {
    test(`${width}px: Threads drawer takes focus, Escape closes it, and rail destinations switch full pages cleanly`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page, '/?view=chat');
      // Threads is Chat's conversation list drawer.
      const threadsBtn = await workspaceControl(page, 'threads');
      await threadsBtn.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/view=threads/);
      const panel = page.locator('.pool-drawer:not([hidden])');
      await expect(panel.locator('h2')).toBeFocused();
      if (width < 760) {
        const seen = await tabThrough(page, 20);
        expect(seen.filter((state) => state.inMain).map((state) => state.name)).toEqual([]);
        expect(seen.some((state) => state.inDrawer)).toBe(true);
      } else {
        await page.keyboard.press('Tab');
        await panel.locator('[data-drawer-close]').focus();
      }
      await page.keyboard.press('Escape');
      await expect(page).not.toHaveURL(/view=threads/);
      await expect(page.locator('.pool-drawer:not([hidden])')).toHaveCount(0);

      // Mesh, Jobs and Settings are real top-level pages; switching never leaves a drawer floating over them.
      for (const dest of ['computers', 'jobs', 'settings', 'chat']) {
        await navigateWorkspace(page, dest);
        await expect(page.locator('[data-chat-workspace]')).toHaveAttribute('data-destination', dest);
        await expect(page.locator('.pool-drawer:not([hidden])')).toHaveCount(0);
      }
    });
  }

  test('the Answer on and privacy dialogs keep Tab inside, close on Escape and return focus', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await open(page, '/?view=chat');
    for (const [opener, panel] of [['[data-open-model]', '[data-model-picker]'], ['[data-open-privacy]', '[data-privacy-dialog]']]) {
      const button = page.locator(opener).first();
      await expect(button).not.toHaveText('');
      await expect(button.locator('svg')).toHaveCount(1);
      await expect(button).toHaveAttribute('aria-label', opener === '[data-open-model]' ? /^Answer on/ : /^Who can read it/);
      const bounds = await button.boundingBox();
      expect(Math.min(bounds.width, bounds.height)).toBeGreaterThanOrEqual(44);
      await button.focus();
      await page.keyboard.press('Enter');
      const dialog = page.locator(`dialog[open]${panel}`);
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(opener === '[data-open-model]' ? '[data-execution-location]' : '[data-privacy-answer]')).toBeVisible();
      await expect(dialog.locator(opener === '[data-open-model]' ? '[data-privacy-apply]' : '[data-next-model]')).toHaveCount(0);
      const seen = await tabThrough(page, 20);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter((state) => !state.inDialog).map((state) => state.name)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expect(page.locator(opener).first()).toBeFocused();
    }
  });

  test('a dialog opened inside Settings closes on Escape and keeps Settings open', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mountScripted(page);
    await navigateWorkspace(page, 'settings');
    const remove = page.locator('[data-storage-remove="stored-model"]');
    await remove.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();
    expect((await page.evaluate(focusState))?.inDialog).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/view=settings/);
    await expect(remove).toBeFocused();
  });
});

// A scripted conversation (as conversation-acceptance.spec.js mounts it), so the Threads list has a thread.
const fixturePartition = { planId: 'fixture', participantA: 'peer:' + 'a'.repeat(24), participantB: 'peer:' + 'b'.repeat(24) };
async function mountScripted(page) {
  const { LOCAL_DOPPLER_MODELS } = await import('../../shared/config/doppler-local-models.js');
  const release = JSON.stringify({ approvals: [{ modelId: LOCAL_DOPPLER_MODELS[0].id, modelIdentity: LOCAL_DOPPLER_MODELS[0].identity,
    adapterIdentities: [], evidence: 'Scripted keyboard fixture only', partition: fixturePartition }] });
  await page.route('**/config/partition-releases.json', (route) => route.fulfill({ contentType: 'application/json', body: release }));
  await page.goto('/?view=chat');
  await page.locator('[data-chat-workspace]').waitFor();
  await page.evaluate(async (partition) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { partitionPrivacyBinding, createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const model = { ...CANONICAL_CHAT_MODELS[0], selectionId: 'test-partition', availability: 'ready', partition };
    const partitions = {
      getModels: () => [model],
      subscribe: () => () => undefined,
      async generate(request, controls) {
        const ids = { threadId: request.threadId, attemptId: request.attemptId };
        const recipients = [partition.participantA, partition.participantB];
        const privacyBinding = await partitionPrivacyBinding(request, recipients, partition);
        const approved = await controls.requestApproval({ ...ids, id: crypto.randomUUID(), peerId: partition.participantA, privacyBinding,
          recipientIdentity: partition.participantA, participantA: partition.participantA, participantB: partition.participantB,
          planId: partition.planId, operation: 'generate-partition', disclosure: 'partition-activations-and-tokens',
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [],
          input: { messages: request.messages, recipients }, expiresAt: Date.now() + 60000 });
        if (!approved) throw Error('Disclosure declined');
        controls.onDelta({ ...ids, sequence: 0, text: 'Scripted answer.' });
        return { ...ids, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'Scripted answer.' };
      },
    };
    const swarm = { getState: () => ({ sharing: false, consumer: { peers: [] } }), async connect() {} };
    const session = createChatSession({ partitions, swarm, storage: localStorage });
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    // One stored download, so Settings offers the Remove confirmation.
    const modelStorage = { list: async () => [{ id: 'stored-model', name: 'Stored model', sizeBytes: 1048576 }], remove: async () => undefined };
    mountPoolday(root, { host: { chat: session, modelStorage, close: async () => {} }, viewState: { privacy, chosenModel: model, executionLocation: 'network' } });
    window.journey = { session };
  }, fixturePartition);
}

for (const width of NARROW) test(`Threads at ${width}px: rows align their text and actions and the menu returns focus`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await mountScripted(page);
  await page.locator('[data-composer-input]').fill('A question for the thread list');
  await page.locator('[data-composer-send]').click();
  await allowRemoteOnce(page);
  await expect(page.locator('[data-message-role="assistant"]')).toContainText('Scripted answer.');
  await (await workspaceControl(page, 'threads')).focus();
  await page.keyboard.press('Enter');
  const row = page.locator('.pool-drawer:not([hidden]) [data-thread-item-id]').first();
  await expect(row).toBeInViewport();
  const spacing = await row.evaluate(button => {
    const style = getComputedStyle(button);
    const row = button.getBoundingClientRect();
    const firstLine = button.querySelector('.pool-thread-title').getBoundingClientRect();
    const lastLine = button.querySelector('.pool-thread-digest').getBoundingClientRect();
    const monogram = button.querySelector('[data-thread-monogram]').getBoundingClientRect();
    const menuGlyph = button.parentElement.querySelector('.pool-menu summary svg').getBoundingClientRect();
    const center = box => (box.top + box.bottom) / 2;
    const textCenter = (firstLine.top + lastLine.bottom) / 2;
    return {
      paddingStart: style.paddingBlockStart,
      paddingEnd: style.paddingBlockEnd,
      token: style.getPropertyValue('--pool-size-12').trim(),
      actualTopSpace: firstLine.top - row.top,
      actualBottomSpace: row.bottom - lastLine.bottom,
      alignments: [row, monogram, menuGlyph].map(box => Math.abs(textCenter - center(box))),
      height: row.height,
    };
  });
  expect(spacing.paddingStart).toBe(spacing.token);
  expect(spacing.paddingEnd).toBe(spacing.token);
  expect(Math.min(spacing.actualTopSpace, spacing.actualBottomSpace)).toBeGreaterThanOrEqual(parseFloat(spacing.token));
  expect(Math.max(...spacing.alignments)).toBeLessThanOrEqual(1);
  expect(spacing.height).toBeGreaterThanOrEqual(44);
  const menu = page.locator('.pool-drawer:not([hidden]) .pool-menu summary').first();
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.pool-drawer:not([hidden]) .pool-menu[open]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.pool-menu[open]')).toHaveCount(0);
  await expect(menu).toBeFocused();
  await expect(page).toHaveURL(/view=threads/);
  // Tabbing away closes the menu too.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('.pool-menu[open]')).toHaveCount(0);
  await menu.focus();
  await page.keyboard.press('Enter');
  await page.locator('.pool-menu[open] [data-rename-thread]').focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toBeVisible();
  expect((await page.evaluate(focusState))?.inDialog).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeFocused();
  await expect(page).toHaveURL(/view=threads/);
});

for (const width of [320, 1440]) test(`the design reference documents production components at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.goto('/design');
  await expect(page.locator('[data-design-page]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'AnswerOnSheet', exact: true })).toBeVisible();
  await expect(page.locator('[data-composition], [data-model-picker]')).toHaveCount(0);
});

  });

  test.describe("sheet-viewport", () => {


const geometry = page => page.locator('dialog[open]').evaluate(dialog => {
  const box = node => node.getBoundingClientRect();
  const actions = [...dialog.querySelectorAll('.pool-dialog-footer button')].map(box);
  const body = dialog.querySelector('.pool-dialog-body');
  return { top: box(dialog).top, lastAction: Math.max(...actions.map(rect => rect.bottom)), smallest: Math.min(...actions.map(rect => rect.height)),
    bodyScrolls: body.scrollHeight <= body.clientHeight + 1 || getComputedStyle(body).overflowY === 'auto', bodyHeight: box(body).height };
});

for (const [width, height, inset] of [[412, 915, 48], [390, 664, 34], [320, 568, 48]]) {
  test(`the footer clears a ${inset}px navigation bar at ${width}x${height}, with Advanced open`, async ({ page, context }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset, bottomMax: inset } });
    await page.goto('/?view=chat');
    await page.locator('[data-open-privacy]').click();
    const dialog = page.locator('[data-privacy-dialog]');
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: info.outputPath('closed.png'), animations: 'disabled' });
    await dialog.locator('[data-privacy-detail] > summary').click();
    await page.waitForTimeout(250);
    const seen = await geometry(page);
    expect(seen.top).toBeGreaterThanOrEqual(0);
    expect(seen.lastAction).toBeLessThanOrEqual(height - inset);
    expect(seen.smallest).toBeGreaterThanOrEqual(44);
    expect(seen.bodyScrolls).toBe(true);
    expect(seen.bodyHeight).toBeGreaterThan(80);
    for (const action of ['[data-privacy-cancel]', '[data-privacy-apply]']) {
      await expect.poll(() => dialog.locator(action).evaluate(node => { const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2)); }), { timeout: 2000 }).toBe(true);
    }
    await page.screenshot({ path: info.outputPath('advanced.png'), animations: 'disabled' });
  });
}

test('the sheet rises above a keyboard that covers the page without resizing it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=chat');
  await page.locator('[data-open-privacy]').click();
  await expect(page.locator('[data-privacy-dialog]')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 500 });
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => (await geometry(page)).lastAction).toBeLessThanOrEqual(500);
  expect((await geometry(page)).top).toBeGreaterThanOrEqual(0);
});

test('"Who can read it?" answers first, offers one audience control and keeps the rest in Advanced', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=chat');
  await page.locator('[data-open-privacy]').click();
  const dialog = page.locator('[data-privacy-dialog]');
  await expect(dialog.getByRole('heading')).toHaveCount(1);
  await expect(dialog.locator('[data-privacy-answer]')).toHaveText(/can read|could read|Nothing leaves/);
  await expect(dialog.getByRole('switch')).toHaveCount(1);
  await expect(dialog.locator('[data-privacy-pair-desktop]')).toBeEnabled();
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  const left = await dialog.evaluate(node => ['[data-privacy-answer]', '[data-device-only-choice] .pool-row-title', '[data-privacy-participant-label]', '[data-privacy-detail] > summary .pool-row-title, [data-privacy-detail] > summary']
    .map(selector => { const target = node.querySelector(selector); const range = document.createRange(); range.selectNodeContents(target); return Math.round(range.getBoundingClientRect().left); }));
  expect(Math.max(...left) - Math.min(...left)).toBeLessThanOrEqual(1);
  // The answer follows what is staged, before Apply. Unavailable split routes are not controls.
  await dialog.locator('[data-privacy-detail] > summary').click();
  await expect(dialog.getByRole('radio')).toHaveCount(3);
  await expect(dialog.locator('[data-privacy-route][value=split-local-edges]')).toHaveCount(0);
  await dialog.locator('[data-privacy-route][value=local]').check();
  await expect(dialog.locator('[data-privacy-answer]')).toHaveText('Nothing leaves this computer.');
  await dialog.locator('[data-privacy-route][value=auto]').check();
  await expect(dialog.locator('[data-privacy-answer]')).toHaveText(/can read|could read/);
});

  });

  test.describe("ask-android", () => {


const DESKTOP = 'peer:91d1d9293ca2d973191156dc';
const PRIVATE_NAME = 'Mars';
const PAIRING_KEY = 'reploid.owner-paired-desktop:v1';

// Android-like: touch, a phone's pixel ratio, and the browser's text size raised to 130% (Android's font-size setting
// raises the default font size, which em-based media queries follow).
for (const [width, largeText] of [[390, false], [390, true], [320, true]]) {
    test.describe(`${width}px${largeText ? ', text 130%' : ''}`, () => {
      test.use({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2.75 });

      test.beforeEach(async ({ page, baseURL }) => {
        if (largeText) {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('Page.setFontSizes', { fontSizes: { standard: 21, fixed: 17 } });
        }
        const origin = new URL(baseURL).origin;
        await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await page.routeWebSocket('**/*', socket => socket.close());
        // A phone that paired with its desktop earlier: the pairing record keeps the desktop's private name.
        await page.addInitScript(({ key, host, name }) => {
          localStorage.setItem(key, JSON.stringify({ hostParticipantId: host, hostLabel: name, roomId: null, pairedAt: 1 }));
          localStorage.setItem('reploid.auto-download.v1', 'off');
        }, { key: PAIRING_KEY, host: DESKTOP, name: PRIVATE_NAME });
      });

      test('automatic chat: no private name, one route, readable controls, clear starters, answered by a contributor', async ({ page }) => {
        await mount(page, { contributors: true });
        await page.clock.fastForward(8_000);
        await expect(page.locator('[data-composer-send]')).toHaveAttribute('data-send-mode', 'dispatch');
        await expectNoPrivateName(page);
        // One route: every indicator names contributors; nothing implies this computer or the paired desktop.
        await expect(page.locator('[data-composer-model-source]')).toHaveAttribute('data-composer-model-source', 'Contributors');
        await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
        await expect(page.locator('[data-chat-workspace]')).not.toContainText(/is offline/i);
        await expect(page.locator('[data-download-local], [data-optional-download]')).toHaveCount(0);
        await expectReadableAnswerOn(page);
        await page.locator('[data-open-model]').click();
        const computersAction = page.locator('[data-inspect-model-providers]').first();
        await expect(computersAction).toBeVisible();
        const actionTarget = await computersAction.boundingBox();
        expect(actionTarget?.width).toBeGreaterThanOrEqual(44);
        expect(actionTarget?.height).toBeGreaterThanOrEqual(44);
        await expect(computersAction.locator('svg')).toHaveAttribute('stroke-width', '1.5');
        await expect(computersAction.locator('svg rect')).toHaveCount(3);
        const svgBox = await computersAction.locator('svg').boundingBox();
        expect(Math.round(svgBox?.width ?? 0)).toBe(16);
        expect(Math.round(svgBox?.height ?? 0)).toBe(16);
        await computersAction.tap();
        await expect(page.locator('[data-computers]:visible [data-clear-roster-filter]')).toBeVisible();
        await page.goBack();
        await expect(page.locator('[data-chat-workspace]')).toBeVisible();
        expect(Math.round((await page.locator('.pool-transcript-log').boundingBox()).x)).toBe(16);
        await expectStartersClear(page);
        await expectComposerUncovered(page);
        const toolbarBox = await page.locator('[data-composer-toolbar]').boundingBox();
        const sendTarget = await page.locator('[data-composer-send]').boundingBox();
        expect(sendTarget?.width).toBeGreaterThanOrEqual(44);
        expect(sendTarget?.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs((toolbarBox.x + toolbarBox.width) - (sendTarget.x + sendTarget.width))).toBeLessThanOrEqual(1);
        // With the keyboard open (a shorter visual viewport) the starters stay clear of the composer.
        if (width !== 1280) {
          await page.locator('[data-composer-input]').focus();
          await page.setViewportSize({ width, height: 420 });
          await expectStartersClear(page);
          await expectComposerUncovered(page);
          await page.setViewportSize({ width, height: 760 });
        }
        // One press dispatches to an eligible contributor.
        await page.locator('[data-composer-input]').fill('Suggest 3 heist movies with clever twists.');
        await page.locator('[data-composer-send]').click();
        await allowRemoteOnce(page);
        await expect(page.locator('[data-message-stream]')).toContainText('Contributor answer: Suggest 3 heist movies with clever twists.');
        const calls = await page.evaluate(() => window.askAndroid.calls);
        expect(calls).toHaveLength(1);
        expect(calls[0].recipients).toEqual({ kind: 'open', ids: [] });
        await expectNoPrivateName(page);
      });

      test('thread restricted to your computers: blocked with recovery, never sent to a contributor', async ({ page }) => {
        await mount(page, { contributors: true });
        await page.evaluate(async host => {
          const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
          const { session, model } = window.askAndroid;
          const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [host] }, computation: 'plaintext' });
          await session.select(await session.createThread({ model, executionLocation: 'network', privacy }));
        }, DESKTOP);
        await page.locator('[data-composer-input]').fill('Only for my desktop');
        await expect(page.locator('[data-model-status]')).not.toBeEmpty();
        await expect(page.locator('[data-composer-model-source]')).toHaveAttribute('data-composer-model-source', 'Your desktop');
        await expect(page.locator('[data-composer-send]')).toHaveAttribute('data-send-mode', 'none');
        await expect(page.locator('[data-composer-send]')).toBeDisabled();
        await expect(page.locator('[data-retry-connection]')).toHaveCount(0);
        await page.locator('[data-composer-send]').click({ force: true });
        await page.locator('[data-composer-input]').press('Enter');
        await page.clock.fastForward(500);
        expect(await page.evaluate(() => window.askAndroid.calls.length)).toBe(0);
        expect(await page.evaluate(() => window.askAndroid.session.getState().activeThread.privacy.recipients)).toEqual({ kind: 'named', ids: [DESKTOP] });
        await expect(page.locator('[data-composer-input]')).toHaveValue('Only for my desktop');
        await expectNoPrivateName(page);
      });

      test('one press during discovery is queued visibly and sent when a contributor appears', async ({ page }) => {
        await mount(page, { contributors: false });
        await page.locator('[data-composer-input]').fill('Pick 3 classic films to watch with kids.');
        const send = page.locator('[data-composer-send]');
        await expect(send).toHaveAttribute('data-send-mode', 'queue');
        const disclosure = page.locator('[data-composer-audience]');
        await expect(disclosure).toBeVisible();
        expect(await disclosure.evaluate(text => text.scrollWidth <= text.clientWidth + 1)).toBe(true);
        await send.click();
        await expect(page.locator('[data-cancel-queued-send]')).toBeVisible();
        expect(await page.evaluate(() => window.askAndroid.calls.length)).toBe(0);
        await page.evaluate(() => window.askAndroid.arrive());
        await page.clock.fastForward(8_000);
        await allowRemoteOnce(page);
        await expect(page.locator('[data-message-stream]')).toContainText('Contributor answer: Pick 3 classic films to watch with kids.');
        expect(await page.evaluate(() => window.askAndroid.calls.length)).toBe(1);
      });

      if (width === 390 && !largeText) {
        test('a queued press that finds nobody in 30 s keeps the text and sends nothing', async ({ page }) => {
          await mount(page, { contributors: false });
          await page.clock.install();
          await page.locator('[data-composer-input]').fill('Recommend 3 holiday movies that aren’t cheesy.');
          await page.locator('[data-composer-send]').click();
          await expect(page.locator('[data-cancel-queued-send]')).toBeVisible();
          await page.clock.fastForward(30_000);
          await expect(page.locator('[data-model-status]')).not.toBeEmpty();
          await expect(page.locator('[data-composer-input]')).toHaveValue('Recommend 3 holiday movies that aren’t cheesy.');
          await expect(page.locator('[data-composer-send]')).toHaveAttribute('data-send-mode', 'none');
          await expect(page.locator('[data-retry-connection]')).toHaveCount(0);
          expect(await page.evaluate(() => window.askAndroid.calls.length)).toBe(0);
          expect(await page.evaluate(() => window.askAndroid.session.getState().threads.length)).toBe(0);
        });
      }
    });
}

/** The React product over the host's real chat session; a scripted contributor answers through swarm.generate. */
async function mount(page, { contributors }) {
  // The page's own boot can still navigate once (a service worker or its address cleanup) right after it renders;
  // install the fixture on the page that stays.
  for (let attempt = 0; ; attempt++) {
    try { await install(page, contributors); break; } catch (error) {
      if (attempt >= 2 || !/Execution context was destroyed/.test(error.message)) throw error;
    }
  }
  await page.locator('[data-composer-input]').waitFor();
}

async function install(page, contributors) {
  await page.goto('/?view=chat');
  await page.waitForLoadState('load');
  await page.locator('[data-chat-workspace]').waitFor();
  await page.clock.install();
  await page.evaluate(async ({ contributors }) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { bindExecutionRoute, plaintextExecutionRoute } = await import('/vendor/reploid/chat/execution-policy.js');
    const model = CANONICAL_CHAT_MODELS[0], provider = 'peer:' + 'c'.repeat(24);
    const advert = { peerId: 'contributor-1', model: model.id, modelIdentity: model.identity, readiness: 'ready', role: 'provider',
      hasInference: true, availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 };
    let peers = contributors ? [advert] : [];
    const calls = [];
    const swarm = {
      getState: () => ({ sharing: false, consumer: { connectionState: 'connected', peers } }),
      hasProvider: () => peers.length > 0, connect: async () => {}, getOwnerPairingChannel: () => null,
      async generate(messages, controls) {
        calls.push({ recipients: controls.privacy?.recipients ?? null });
        const preview = { id: crypto.randomUUID(), providerId: provider, recipientIdentity: provider, operation: 'generate', disclosure: 'public',
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], input: messages, expiresAt: Date.now() + 60000 };
        const request = { model, privacy: controls.privacy };
        preview.privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [provider] }));
        if (!await controls.approve(preview)) throw Error('Declined');
        await controls.record({ stage: 'approved', preview });
        const content = 'Contributor answer: ' + messages.at(-1).content;
        controls.onPartial?.(content);
        return { model: model.id, modelIdentity: model.identity, adapterIdentities: [], content, provider: 'doppler', peerId: provider };
      }
    };
    const session = createChatSession({ swarm, storage: localStorage });
    const root = document.createElement('div'); document.body.replaceChildren(root);
    mountPoolday(root, { host: { chat: session, close: async () => {} }, viewState: {} });
    window.askAndroid = { session, model, calls, arrive() { peers = [advert]; session.refreshNetwork(); } };
  }, { contributors });
}

/**
 * The paired desktop's private name is nowhere in Ask: not in the DOM, its attributes, or the accessibility tree. Mesh
 * names the person's own desktop, and stays built, hidden, once they have been there; that page is not part of Ask.
 */
async function expectNoPrivateName(page) {
  const html = await page.evaluate(() => {
    const body = document.body.cloneNode(true);
    for (const page of body.querySelectorAll('[data-workspace-page="computers"][hidden][inert]')) page.remove();
    return body.outerHTML;
  });
  expect(html).not.toContain(PRIVATE_NAME);
  expect(await page.locator('body').ariaSnapshot()).not.toContain(PRIVATE_NAME);
}

/** "Answer on" names its computer and model in full, inside the viewport, and can be reached. */
async function expectReadableAnswerOn(page) {
  const selector = page.locator('[data-open-model]');
  await expect(selector).toBeVisible();
  await expect(selector).not.toHaveText('');
  await expect(selector.locator('svg')).toHaveCount(1);
  await expect(selector).toHaveAttribute('aria-label', /^Answer on Contributors · .+/);
  const facts = await selector.evaluate(button => {
    const box = button.getBoundingClientRect();
    return { inView: box.left >= 0 && box.right <= window.innerWidth + 1, height: box.height };
  });
  expect(facts.inView).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await selector.click();
  const sheet = page.locator('[data-model-picker]');
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate(node => {
    const parts = ['.pool-dialog-header', '.pool-dialog-body', '.pool-dialog-footer'];
    const style = getComputedStyle(node);
    return {
      gutters: parts.map(selector => getComputedStyle(node.querySelector(selector)).paddingLeft),
      animation: style.animationName,
      blur: style.backdropFilter,
      emptyStatus: getComputedStyle(node.querySelector('.pool-dialog-footer > .pool-status-line')).display,
    };
  })).toEqual({ gutters: ['16px', '16px', '16px'], animation: 'none', blur: 'none', emptyStatus: 'none' });
  await page.locator('[data-model-picker-close]').click();
}

/** Every starter is a movie or show question, fully shown above the composer, and never under it. */
async function expectStartersClear(page) {
  const chips = page.locator('[data-starting-prompt]');
  await expect(chips).toHaveCount(3);
  expect(new Set(await chips.allTextContents()).size).toBe(3);
  for (const chip of await chips.all()) {
    await expect(chip).toHaveText(/\b(movies?|films?|shows?|series|miniseries|sitcom|episodes?|documentar(y|ies)|specials|musicals)\b/i);
    await chip.scrollIntoViewIfNeeded();
    const clear = await chip.evaluate(element => {
      const box = element.getBoundingClientRect(), composer = document.querySelector('[data-composer-area]').getBoundingClientRect();
      const transcript = document.querySelector('[data-chat-transcript]').getBoundingClientRect();
      return { aboveComposer: box.bottom <= composer.top + 0.5, insideTranscript: box.top >= transcript.top - 0.5 && box.bottom <= transcript.bottom + 0.5,
        inWidth: box.left >= 0 && box.right <= window.innerWidth + 0.5, wholeText: element.scrollWidth <= element.clientWidth + 1 };
    });
    expect(clear).toEqual({ aboveComposer: true, insideTranscript: true, inWidth: true, wholeText: true });
  }
}

/** Nothing lies over the composer's controls: each one is the element hit at its top, centre and bottom (not the dock). */
async function expectComposerUncovered(page) {
  const covered = await page.evaluate(() => [...document.querySelectorAll('[data-composer-toolbar] > *, [data-composer-input]')].filter(element => {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    // Its centre and both edges: a dock that covers only the lower half still covers it.
    return [box.top + 2, box.top + box.height / 2, box.bottom - 2].some(y => {
      const hit = document.elementFromPoint(box.left + box.width / 2, y);
      return !(hit && (element === hit || element.contains(hit)));
    });
  }).map(element => element.getAttribute('aria-label') || element.outerHTML.slice(0, 60)));
  expect(covered).toEqual([]);
}

  });
  });

test.describe('@ui policy-compare-citation-viewer', () => {
  test('compares two policy versions on device, highlights clicked citations, abstains safely, and discloses peer sends', async ({ page }) => {
    await page.goto('/examples');
    await page.locator('[data-pool-workflow-switcher]').waitFor();
    await page.locator('[data-pool-workflow-switcher]').getByText('Compare policy versions', { exact: true }).click();
    await page.locator('[data-policy-compare]').waitFor();

    // 1. Default cancellation deadline conflict
    await page.locator('[data-policy-submit]').click();
    await expect(page.locator('[data-policy-status]')).toHaveAttribute('data-policy-status', 'disagree');
    await expect(page.locator('[data-policy-answer-text]')).toContainText('14 days');
    await expect(page.locator('[data-policy-answer-text]')).toContainText('30 days');

    const v2Cite = page.locator('[data-policy-cite="v2:p3"]');
    await expect(v2Cite).toBeVisible();
    await v2Cite.click();
    await expect(page.locator('[data-policy-passage-id="v2:p3"]')).toHaveAttribute('aria-current', 'true');

    // 2. Unanswerable question / abstention preset
    await page.locator('[data-policy-preset="deadline-abstention"]').click();
    await page.locator('[data-policy-submit]').click();
    await expect(page.locator('[data-policy-status]')).toHaveAttribute('data-policy-status', 'abstain');
    await expect(page.locator('[data-policy-abstain]')).toBeVisible();
    await expect(page.locator('[data-policy-cite]')).toHaveCount(0);

    // 3. Pre-send peer disclosure before remote sharing is enabled
    await page.locator('[data-policy-peer-toggle]').click();
    const disclosure = page.locator('[data-policy-peer-disclosure]');
    await expect(disclosure).toBeVisible();
    await expect(disclosure).toContainText('Question: What is the cancellation deadline?');
    const sendButton = page.locator('[data-policy-peer-send]');
    await expect(sendButton).toBeDisabled();
    await page.locator('[data-policy-peer-confirm]').click();
    await expect(sendButton).toBeEnabled();
  });
});

test('@ui phone chat avoids viewport-fixed artwork and backdrop filters', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=chat');
  const workspace = page.locator('[data-chat-workspace]');
  await expect(workspace).toBeVisible();
  const home = page.locator('.pool-home').first();
  const paint = () => home.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      attachment: style.backgroundAttachment,
      image: style.backgroundImage,
      backdrop: style.getPropertyValue('--pool-surface-backdrop').trim(),
    };
  });
  const phone = await paint();
  expect(phone.attachment).not.toContain('fixed');
  expect(phone.image).toContain('radial-gradient');
  expect(phone.backdrop).toBe('none');
  await page.setViewportSize({ width: 1280, height: 900 });
  const desktop = await paint();
  expect(desktop.attachment).toContain('fixed');
  expect(desktop.backdrop).toContain('blur(');
});
