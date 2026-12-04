import { test, expect } from "@playwright/test";
import { navigateWorkspace } from "../workspace-navigation.js";
import { allowRemoteOnce } from "../remote-permission.js";
import { LOCAL_DOPPLER_MODELS } from "../../../shared/config/doppler-local-models.js";

export function register() {
  test.describe("@ui conversation-acceptance", () => {


const fixturePartition = { planId: 'fixture', participantA: 'peer:' + 'a'.repeat(24), participantB: 'peer:' + 'b'.repeat(24) };
// Public partition service is closed until an owner approves a route (config/partition-releases.json); these
// journeys approve exactly the scripted route for this page only.
const fixtureRelease = JSON.stringify({ approvals: [{ modelId: LOCAL_DOPPLER_MODELS[0].id, modelIdentity: LOCAL_DOPPLER_MODELS[0].identity,
  adapterIdentities: [], evidence: 'Scripted acceptance fixture only', partition: fixturePartition }] });

// Five scripted phone tasks, not human observations or inference qualification.
// Production session, storage, permissions and UI; injected discovery/execution.
async function mount(page, { available = true, attachment = null } = {}) {
  await page.route('**/config/partition-releases.json', route => route.fulfill({ contentType: 'application/json', body: fixtureRelease }));
  await page.goto('/');
  await page.locator('[data-chat-workspace]').waitFor();
  await page.evaluate(async ({ available, partition, attachment }) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { createWorkSwarm } = await import('/host/work-swarm.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const { partitionPrivacyBinding } = await import('/vendor/reploid/chat/execution-policy.js');
    const listeners = new Set(), jobs = new Map();
    const model = { ...CANONICAL_CHAT_MODELS[0], selectionId: 'test-partition',
      availability: 'ready', partition };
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
            finish() { cleanup(); resolve(); },
            fail() { cleanup(); reject(Error('Contributor disconnected')); }
          });
        });
        return { ...ids, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content };
      }
    };
    const arrive = () => { available = true; listeners.forEach(fn => fn()); };
    // Script discovery and execution. The real swarm owns this browser's contribution preferences.
    const swarm = createWorkSwarm({ storage: localStorage });
    const session = createChatSession({ partitions, swarm: { ...swarm, async connect() {} }, storage: localStorage });
    if (attachment) await session.saveDraft(session.getState().selectedId, { text: '', files: [attachment] });
    // The React product over this session, in place of the page's own.
    const root = document.createElement('div'); document.body.replaceChildren(root);
    // Pin the scripted partition route and its two recipients for these journeys.
    const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
    // The scripted route is the conversation's model, as if chosen in Answer on.
    mountPoolday(root, { host: { chat: session, async close() { await session.close(); await swarm.close(); } },
      viewState: { privacy, chosenModel: model, executionLocation: 'network' } });
    window.journey = { session, jobs, arrive };
  }, { available, partition: fixturePartition, attachment });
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
  await page.locator('[data-production-device]').getByText('Activity').click();
  const contribution = page.getByRole('switch', { name: 'Answer requests' });
  await expect(contribution).toBeChecked();
  await expect(page.locator('[data-compute-sharing-row]')).toContainText('waiting for a downloaded model');
  await contribution.click();
  await expect(contribution).not.toBeChecked();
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
  await select(page, first); await expect(page.locator('[data-message-role="assistant"]')).toContainText('Stopped. Your partial answer is saved.');
});

test('scripted contributor loss: explicit retry keeps the partial response separate', async ({ page }) => {
  await mount(page); await send(page, 'Explain this'); await approve(page); await emit(page, 'Partial before departure.', false);
  await page.evaluate(() => window.journey.jobs.get(window.journey.session.getState().selectedId).fail());
  await expect(page.locator('[data-message-role="assistant"]')).toContainText('Nothing was resent. Retry to ask again');
  await page.locator('[data-retry-attempt]').click();
  await approve(page); await emit(page, 'Complete replacement answer.');
  await expect(page.locator('[data-message-role="assistant"]')).toHaveCount(2);
  await expect(page.locator('[data-message-role="assistant"]').first()).toContainText('Partial before departure.');
  // The retry is its own answer; the failed one keeps its partial text and its note.
  await expect(page.locator('[data-message-role="assistant"]').last()).toContainText('Complete replacement answer.');
});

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
}
