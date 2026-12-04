import { test, expect } from "@playwright/test";
import { allowRemoteOnce } from "../remote-permission.js";
import { LOCAL_DOPPLER_MODELS } from "../../../shared/config/doppler-local-models.js";

export function register() {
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

  });
}
