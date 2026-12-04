// Settings and Conversation details on the React product, against the real routes and,
// for recorded answers, a fixture host mounted through the React entry's mountPoolday. Ported from the
// Settings journeys of production-journey, chat-rails, workspace-navigation, poolday-layout-stability and
// chat-material. Fixtures prove interaction and layout; they do not claim model execution.
import { test, expect } from "@playwright/test";
import { workspaceControl } from "../workspace-navigation.js";
import { privateRoom } from "../current-contribution.js";

export function register() {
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

for (const [theme, width, height] of [['light', 1440, 900], ['dark', 390, 844]]) {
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
    // App shortcuts sit under Advanced and lead to their routes.
    await expect(pane.locator('a[href="/examples"]')).toBeVisible();
    await expect(pane.locator('a[data-pool-nav-id=improve]')).toHaveAttribute('href', /^\/improve/);
    await page.screenshot({ path: info.outputPath('settings.png') });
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
  await receipts.first().click();
  const pane = page.locator('[data-inspector-pane="conversation"]');
  await expect(pane).toBeVisible();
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
    await page.locator('[data-execution-trigger]').first().click();
    const pane = page.locator('[data-inspector-pane="conversation"]');
    await expect(pane.locator('[data-inspector-route]')).toHaveText('FailedThis device');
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
  await expect(device.locator('p').first()).toHaveText('Paused');
  expect(await page.evaluate(() => [localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'), localStorage.getItem('REPLOID_PRODUCER_FILES_CHOICE')]))
    .toEqual(['false', 'false']);
  await page.reload();
  await expect(answer).not.toBeChecked();
  await expect(files).not.toBeChecked();
  await expect(pause).toHaveCount(0);
  await expect(device.locator('p').first()).toHaveText('Paused');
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
}
