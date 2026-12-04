import { test, expect } from "@playwright/test";
import { navigateWorkspace } from "../workspace-navigation.js";

export function register() {
  test.describe("network-changes-material", () => {


// The Computers and Settings pages of the React product over an injected session: no peer, model or GPU.
async function networkFixture(page) {
  await page.evaluate(async () => {
    const { mountPoolday } = await import('/ui/react/app.js');
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const root = document.createElement('div'); document.body.replaceChildren(root);
    let state = { models: [{ id: 'qwen', name: 'Qwen 3.5 0.8B', localCached: true }], defaultModel: { id: 'qwen' }, threads: [], runningIds: [], network: {
      paused: false, sharing: true, computeEnabled: true, contribution: { modelId: 'qwen', phase: 'ready', partition: true },
      limits: { maxInboundJobs: 2, maxOutputTokens: 1024 },
      files: { enabled: false, sharing: false }, consumer: { peerId: 'local', connectionState: 'connected',
        peers: [{ peerId: 'remote-a' }, { peerId: 'remote-b' }, { peerId: 'requester' }] },
      partitionPeers: [0, 1].map(index => ({ transportId: index ? 'remote-b' : 'remote-a', available: true,
        description: { offer: { id: 'qwen' }, index, phase: 'ready' } }))
    } };
    const listeners = new Set(), listener = state => listeners.forEach(fn => fn(state));
    const session = { getState: () => state, subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); },
      async connect() { state.network.paused = false; state.network.consumer.connectionState = 'connected'; listener(state); },
      async disconnect() { state.network.paused = true; state.network.consumer.connectionState = 'disconnected'; state.network.sharing = false; state.network.files.sharing = false; listener(state); },
      async setComputeContribution(enabled) {
        state.network.computeEnabled = enabled; state.network.sharing = enabled && !state.network.paused; listener(state);
      },
      async setCachedFileContribution(enabled) {
        state.network.files.enabled = enabled; state.network.files.sharing = enabled && !state.network.paused; listener(state);
      },
      async setFileSharing() { throw Error('A contribution switch started a download'); }
    };
    globalThis.networkFixture = { state, session, notify: () => listener(state) };
    mountPoolday(root, { host: { chat: session, close: async () => {} } });
  });
  await navigateWorkspace(page, 'computers');
  await page.locator('[data-production-device] > summary').click();
}
const computeSwitch = page => page.locator('[data-this-computer] [data-toggle-contribution]');
const filesSwitch = page => page.locator('[data-toggle-device-files]');
const connectionSwitch = page => page.locator('[data-mesh-connect] [role=switch]');

for (const theme of ['light', 'dark']) for (const width of [1440, 390, 320]) {
  test(`network contribution and peers, ${theme} ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(theme => localStorage.setItem('reploid.appearance.v1', theme), theme);
    await page.goto('/?room=reploid-default');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await networkFixture(page);
    await expect(page.locator('[data-tab-sharing-summary]')).toHaveText('Qwen 3.5 0.8B · partition compute');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('network.png'), fullPage: true });
    const compute = computeSwitch(page), files = filesSwitch(page), connection = connectionSwitch(page);
    await expect(compute).toHaveAttribute('aria-checked', 'true');
    await compute.click();
    await expect(page.locator('[data-tab-sharing-summary]')).toBeHidden();
    await expect(compute).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('[data-this-computer]')).toContainText('Not sharing');
    await compute.click();
    await expect(page.locator('[data-this-computer]')).toContainText('Ready');
    await navigateWorkspace(page, 'settings');
    const settingsFiles = page.locator('[data-toggle-file-contribution]');
    await expect(settingsFiles).not.toBeChecked();
    await settingsFiles.click();
    await expect(settingsFiles).toBeChecked();
    await navigateWorkspace(page, 'computers');
    const device = page.locator('[data-production-device]');
    if (!await device.evaluate(node => node.open)) await device.locator(':scope > summary').click();
    await expect(files).toBeChecked();
    await compute.click();
    await connection.click();
    await expect(connection).not.toBeChecked();
    await expect(files).toBeChecked();
    await compute.click();
    await expect(connection).not.toBeChecked();
    await expect(compute).toBeChecked();
    await expect(page.locator('[data-compute-sharing-row]')).toContainText('Waiting for Public network');
    expect(errors).toEqual([]);
  });
}

test('Changes keeps old failures in cards and opens detail only on selection', async ({ page }, info) => {
  await page.goto('/improve?room=reploid-default');
  await expect(page.locator('[data-route-page="improve"] [data-work-surface]')).toBeVisible();
  // The Changes page over a fixture work session in place of the page's own.
  await page.evaluate(async () => {
    const { mountPoolday } = await import('/ui/react/app.js');
    const records = [{ id: 'a', goal: 'Review the formatter', modelName: 'Qwen 3.5 0.8B', status: 'failed', createdAt: Date.now(),
      error: 'The contributor disconnected.', events: [], artifacts: [], output: '' }];
    const listeners = new Set(), listener = state => listeners.forEach(fn => fn(state)); const state = { records, selectedId: 'a', runningIds: [], peerModels: [], models: [], available: true, activity: 'Idle' };
    const app = { getState: () => state, getDraft: () => null, subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); }, select(id) { state.selectedId = id; listener(state); } };
    const root = document.createElement('div'); document.body.replaceChildren(root);
    mountPoolday(root, { host: { work: app, evolution: { list: async () => [], describe: async () => [] }, close: async () => {} } });
  });
  await expect(page.locator('[data-work-surface]')).toBeVisible();
  await expect(page.locator('[data-change-inspection]')).toBeHidden();
  await expect(page.locator('[data-work-history] [data-change-card]')).toHaveCount(1);
  await expect(page.locator('[data-work-history] [data-change-card]')).toContainText('The contributor disconnected.');
  await page.screenshot({ path: info.outputPath('changes.png'), fullPage: true });
  await page.locator('[data-work-select]').click();
  await expect(page.locator('[data-change-inspection]')).toBeVisible();
  await expect(page.locator('[data-work-result-error]')).toHaveText('The contributor disconnected.');
});

test('failed sharing stays off and remains visible during peer updates', async ({ page }) => {
  await page.goto('/?room=reploid-default'); await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await networkFixture(page);
  await page.evaluate(() => {
    Object.assign(networkFixture.state.network, { sharing: false, computeEnabled: false });
    networkFixture.session.setComputeContribution = async () => { throw Error('GPU memory unavailable'); };
    networkFixture.notify();
  });
  const compute = computeSwitch(page);
  await compute.click();
  await expect(page.locator('[data-inspector-pane="participants"] [data-network-message]')).toBeVisible();
  await expect(page.locator('[data-inspector-pane="participants"] [data-network-message]')).toHaveText('GPU memory unavailable');
  await page.evaluate(() => networkFixture.notify());
  await expect(compute).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('[data-inspector-pane="participants"] [data-network-message]')).toHaveText('GPU memory unavailable');
  expect(await page.evaluate(() => networkFixture.state.network.files.sharing)).toBe(false);
});

  });
}
