/* global chatFixture */
import { test, expect } from "@playwright/test";
import { navigateWorkspace, workspaceControl } from "../workspace-navigation.js";

export function register() {
  test.describe("chat-rails", () => {


// Real host/workspace path with an injected executor. This proves interaction,
// authorization and layout; it does not claim model or physical GPU execution.
async function installChat(page, theme = null) {
  await page.evaluate(async theme => {
    if (theme) localStorage.setItem('reploid.appearance.v1', theme);
    const { createChatSession } = await import('/host/chat-session.js');
    const { mountPoolday } = await import('/ui/react/app.js');
    const a = 'peer:' + 'a'.repeat(24), b = 'peer:' + 'b'.repeat(24);
    const model = { id: 'fixture', name: 'Qwen 3.5 0.8B', provider: 'doppler', identity: 'sha256:' + 'c'.repeat(64), availability: 'ready',
      partition: { planId: 'sha256:' + 'd'.repeat(64), participantA: a, participantB: b, splitLayer: 12 } };
    const fixture = { hold: false, previews: [], phases: [] };
    const partitions = {
      getModels: () => [model], subscribe: () => () => {},
      async generate(request, controls) {
        const preview = { id: crypto.randomUUID(), threadId: request.threadId, attemptId: request.attemptId,
          peerId: a, recipientIdentity: a, operation: 'generate-partition', disclosure: 'partition-activations-and-tokens',
          ...model.partition, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], expiresAt: Date.now() + 30000,
          input: { messages: request.messages, recipients: [a, b] } };
        fixture.previews.push(preview);
        if (!await controls.requestApproval(preview)) throw Error('Disclosure declined');
        const execution = { placement: 'two-device-layer-partition', participantA: a, participantB: b, requesterId: 'requester', splitLayer: 12 };
        controls.onState({ threadId: request.threadId, attemptId: request.attemptId, status: 'executing', execution });
        const content = fixture.hold ? 'Checking the request…' : 'Hello. Your message reached the selected contributors.';
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: content });
        if (fixture.hold) await new Promise(resolve => controls.signal.addEventListener('abort', resolve, { once: true }));
        controls.signal.throwIfAborted();
        return { threadId: request.threadId, attemptId: request.attemptId, modelId: model.id, modelIdentity: model.identity,
          adapterIdentities: [], content, execution };
      }
    };
    const session = createChatSession({ storage: null, models: [], partitions });
    session.subscribe(state => fixture.phases.push(state.activeThread?.attempts.at(-1)?.status));
    const root = document.createElement('div'); document.body.replaceChildren(root);
    fixture.dispose = mountPoolday(root, { host: { chat: session, close: () => session.close() } }); fixture.session = session;
    window.chatFixture = fixture;
  }, theme);
  await expect(page.locator('[data-composer-input]')).toBeVisible();
}

async function checkComposer(page, button) {
  const field = await page.locator('[data-composer-field]').boundingBox();
  const action = await page.locator(button).boundingBox();
  const model = await page.locator('[data-open-model]').boundingBox();
  expect(Math.abs(action.y + action.height / 2 - field.y - field.height / 2)).toBeLessThanOrEqual(1);
  for (const control of [action, model]) {
    expect(control.x).toBeGreaterThanOrEqual(field.x);
    expect(control.x + control.width).toBeLessThanOrEqual(field.x + field.width);
    expect(control.y).toBeGreaterThanOrEqual(field.y);
    expect(control.y + control.height).toBeLessThanOrEqual(field.y + field.height);
    expect(control.height).toBeGreaterThanOrEqual(44);
  }
  expect(action.x).toBeGreaterThan(model.x);
  await expect(page.locator('[data-composer-area]')).toBeInViewport();
}

for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) {
  test(`${theme} direct chat and floating composer at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/'); await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await installChat(page, theme);
    const navigation = width <= 760 ? page.getByRole('button', { name: 'Menu', exact: true }) : page.locator('[data-chat-rail-toolbar]');
    await expect(navigation).toBeVisible();
    const rail = await navigation.boundingBox();
    expect(rail.x).toBeGreaterThanOrEqual(0);
    expect(rail.x + rail.width).toBeLessThanOrEqual(width);
    await checkComposer(page, '[data-composer-send]');
    await page.locator('[data-composer-input]').fill('hi');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // Remote requests run under the stored contributor permission, on by default; no dialog interrupts the first send.
    await expect(page.locator('[data-message-role=assistant] .pool-prose')).toContainText('Hello.');
    await expect(page.locator('[data-remote-permission]')).toHaveCount(0);
    const state = await page.evaluate(() => chatFixture.session.getState());
    expect(state.activeThread.attempts[0].authorization).toMatchObject({ kind: 'permission', source: 'permission',
      permissionId: state.remotePermissions[0].id, recipients: ['peer:' + 'a'.repeat(24), 'peer:' + 'b'.repeat(24)] });
    expect(state.activeThread.grants).toEqual([]);
    expect(await page.evaluate(() => chatFixture.phases.includes('approval'))).toBe(false);
    const user = await page.locator('[data-message-role=user]').boundingBox();
    const assistant = await page.locator('[data-message-role=assistant]').boundingBox();
    // A one-line question stays a compact bubble; its row also carries the 44px copy action below it.
    const bubble = await page.locator('[data-message-role=user] .pool-message-text').boundingBox();
    expect(bubble.height).toBeLessThanOrEqual(64); expect(user.width).toBeLessThan(assistant.width);
    await page.screenshot({ path: info.outputPath('conversation.png'), fullPage: true });
    await page.evaluate(() => { chatFixture.hold = true; });
    await page.locator('[data-composer-input]').fill('Continue'); await page.locator('[data-composer-input]').press('Enter');
    // Follow-ups are sent under the stored permission with no dialog.
    // One Stop is reachable: the answer's own while it is in view, otherwise the composer's.
    const stop = page.getByRole('button', { name: 'Stop', exact: true }).filter({ visible: true });
    await expect(stop).toHaveCount(1);
    if (await page.locator('[data-composer-stop]').isVisible()) await checkComposer(page, '[data-composer-stop]');
    await stop.click();
    await expect(page.locator('[data-message-role=assistant]').last()).toContainText('Stopped.');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}

for (const width of [1440, 320]) for (const theme of ['light', 'dark']) {
  test(`${theme} rail settings, keyboard access and navigation at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/'); await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await page.evaluate(theme => localStorage.setItem('reploid.appearance.v1', theme), theme);
    await page.reload(); await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    const navigation = width <= 760 ? page.getByRole('button', { name: 'Menu', exact: true }) : page.locator('[data-chat-rail-toolbar]');
    const initial = await navigation.boundingBox();
    await navigateWorkspace(page, 'threads');
    await expect(page.locator('[data-new-thread]')).toBeVisible();
    await page.keyboard.press('Escape');
    await navigateWorkspace(page, 'computers');
    await expect(page.locator('[data-network-workspace] [data-mesh-connect]')).toBeVisible();
    await navigateWorkspace(page, 'settings');
    await expect(page.locator('[data-inspector-pane="settings"]')).toBeVisible();
    expect(await navigation.boundingBox()).toEqual(initial);
    await page.screenshot({ path: info.outputPath('settings.png'), fullPage: true });
    // App shortcuts sit under Advanced in the Settings pane.
    await page.locator('[data-settings-advanced] > summary').click();
    await page.locator('[data-inspector-pane="settings"] a[href="/examples"]').click();
    await expect(page.locator('[data-route-page=examples]')).toBeVisible();
    await navigateWorkspace(page, 'chat');
    await expect(page.locator('[data-composer-input]')).toBeVisible();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const threads = await workspaceControl(page, 'threads');
    await threads.press('Enter');
    await expect(page.locator('[data-threads-dialog] h2')).toBeFocused();
    expect(await page.locator('[data-threads-dialog]').evaluate(node => getComputedStyle(node).animationName)).toBe('none');
    await page.keyboard.press('Escape');
    await expect(threads).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}

  });
}
