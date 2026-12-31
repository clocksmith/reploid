// CUJ-04: Contribute compute and model files (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { expectComputersTab, workspaceControl, navigateWorkspace, selectComputersTab } from "../fixtures/workspace-navigation.js";
import { privateRoom, chooseDownloadModel, confirmFileDownload } from "../fixtures/current-contribution.js";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

  test.describe("@ui poolday-react-computers", () => {


const react = async page => page.addInitScript(() => {
  localStorage.setItem('reploid.auto-download.v1', 'off');
});

async function offline(page, baseURL) {
  const origin = new URL(baseURL).origin;
  await page.route(url => url.origin !== origin, route => route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
}

const pane = page => page.locator('[data-inspector-pane="participants"]');

for (const [width, height] of [[1280, 800], [390, 844]]) {
  test(`Computers page at ${width}px: pairing, network and contribution controls`, async ({ page, baseURL }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.setViewportSize({ width, height });
    await react(page); await offline(page, baseURL);
    await page.goto(privateRoom('react-computers'));
    await expect(page.locator('[data-react-shell] [data-chat-workspace]')).toBeVisible({ timeout: 30000 });
    const computers = await workspaceControl(page, 'computers');
    await computers.click();
    // Mesh is home: its address names no view.
    await expect(page).not.toHaveURL(/view=/);
    const panel = pane(page);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Mesh', exact: true })).toBeVisible();

    await expect(panel.locator('[data-computers-heading="network"]')).toBeVisible();
    await selectComputersTab(page, 'devices');
    // Connect a desktop opens its link field.
    const pairing = panel.locator('[data-owner-pairing]');
    await pairing.locator(':scope > summary').click();
    await expect(panel.getByLabel('Pairing link')).toBeVisible();
    await panel.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel.locator('[data-owner-pairing-status]')).not.toBeEmpty();
    await expect(panel.locator('[data-pairing-manual]')).toHaveAttribute('open', '');

    await selectComputersTab(page, 'network');
    // Public network: the discovery switch states its connection; external traffic is blocked, so none is found.
    await expect(panel.getByRole('switch', { name: 'Public network' })).toBeVisible();
    await expect(panel.locator('[data-peer-readiness]')).toHaveCount(0);
    await expect(panel.locator('[data-mesh-invite]')).toBeVisible();
    const self = panel.locator('[data-mesh-own] [data-local-roster-computer]');
    await expect(self).toContainText('This computer');
    // This computer opens its own page: the contribution switches and the models this computer could share.
    await self.click();
    await expectComputersTab(page, 'contribute');
    await panel.locator('[data-production-device] > summary').click();
    // No GPU here: Answer requests is drawn off and disabled (c28b91a5e); the saved default stays on.
    await expect(panel.getByRole('switch', { name: 'Answer requests' })).toHaveAttribute('aria-checked', 'false');
    await expect(panel.getByRole('switch', { name: 'Answer requests' })).toBeDisabled();
    expect(await page.evaluate(() => localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'))).not.toBe('false');
    await expect(panel.getByRole('switch', { name: 'Share model files' })).toBeChecked();
    await expect(panel.getByRole('switch', { name: 'Help computers connect' })).toBeVisible();
    await expect(panel.locator('[data-device-usage-scope]')).toContainText('Last 200 requests.');

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const foreign = await page.evaluate(() => [...document.querySelectorAll('[data-inspector-pane="participants"] [class]')]
      .flatMap(node => [...node.classList]).filter(name => !/^(pool|btn)-/.test(name)));
    expect(foreign).toEqual([]);
    const chat = await workspaceControl(page, 'chat');
    await chat.focus();
    await chat.press('Enter');
    await expect(panel).toBeHidden();
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    expect(errors).toEqual([]);
  });
}

// ?server= names a Node server that answers instead of the network: the page has no network of its own to contribute
// through, so those controls are left out, and Settings names the server and goes back to the network.
test('a page that asks a Node server leaves out the network controls and can go back to the network', async ({ page, baseURL }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await react(page); await offline(page, baseURL);
  const { origin } = new URL(baseURL);
  await page.goto(`/?view=computers&tab=contribute&server=${encodeURIComponent(origin)}`);
  const panel = pane(page);
  await expect(panel).toBeVisible({ timeout: 30000 });
  await expect(panel.locator('[data-computers-heading="network"]')).toBeVisible();
  await expect(panel.locator('[data-computers-tab="contribute"]')).toHaveCount(0);
  await expect(panel.locator('[data-this-computer]')).toHaveCount(0);
  await expect(panel.getByRole('switch', { name: 'Public network' })).toHaveCount(0);
  await (await workspaceControl(page, 'settings')).click();
  const answerer = page.locator('[data-settings-answerer]');
  await expect(answerer.locator(`[data-answered-by="${origin}"]`)).toBeVisible();
  await answerer.locator('[data-use-network]').click();
  await expect(page.locator('[data-settings-answerer] [data-answered-by="network"]')).toBeVisible({ timeout: 30000 });
  expect(new URL(page.url()).searchParams.has('server')).toBe(false);
  await expect(page.locator('[data-settings-answerer] [data-use-network]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// A desktop's fresh pairing link is covered by chat-material.spec.js ('a fresh mobile pairing link opens one action…').

/** Start sampling the element's box on every frame, from the frame after its first paint. */
async function watchBox(locator) {
  await locator.evaluate(node => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    const box = () => { const rect = node.getBoundingClientRect(); return [rect.x, rect.width]; };
    const watch = window.__poolBoxWatch = { first: box(), worst: 0, running: true };
    const tick = () => {
      if (!watch.running) return;
      const current = box();
      watch.worst = Math.max(watch.worst, ...current.map((value, index) => Math.abs(value - watch.first[index])));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    resolve();
  }))));
}

/** Rows whose icon, text or trailing control is off the row's centre line. */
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

for (const [name, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } })) {
  test(`the React Computers page stays horizontally anchored while loading and expanding (${name})`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await react(page); await offline(page, baseURL);
    await page.goto('/?view=computers');
    const panel = pane(page);
    await expect(panel).toBeVisible({ timeout: 30000 });
    await watchBox(panel);
    await page.waitForTimeout(2500);
    await selectComputersTab(page, 'contribute');
    await panel.locator('[data-production-device] > summary').click();
    await panel.getByRole('switch', { name: 'Help computers connect' }).focus();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => { const watch = window.__poolBoxWatch; watch.running = false; return watch.worst; })).toBe(0);
    expect(await misalignedRows(panel)).toEqual([]);
    await page.setViewportSize({ ...viewport, width: viewport.width === 390 ? 360 : 1200 });
    const fits = await panel.evaluate(node => {
      const { left, right } = node.getBoundingClientRect();
      return left >= -1 && right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
    });
    expect(fits).toBe(true);
  });
}

// A contributor's own computer over an injected session (no peer, model or GPU): the page keeps apart what is opted in,
// what is downloaded, what it answers with now and file sharing, names the automatic choice, and opts out by keyboard.
const contributorModel = (id, name, extra = {}) => ({ id, name, selectionId: id, identity: 'sha256:' + id.padEnd(64, '0'), provider: 'doppler',
  source: { baseUrl: 'https://models.invalid/' + id }, providerIds: [], ...extra });

async function contributorFixture(page, scenario) {
  await page.goto('/?room=reploid-default');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible({ timeout: 30000 });
  await page.evaluate(async scenario => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const { mountPoolday } = await import('/ui/react/app.js');
    const root = document.createElement('div'); document.body.replaceChildren(root);
    const state = { defaultModel: { id: scenario.models[0].id }, threads: [], runningIds: [], discoveryPhase: 'observed', ...scenario,
      network: { paused: false, consumer: { peerId: 'local', connectionState: 'connected', peers: [{ peerId: 'remote-a' }] },
        models: scenario.models.map(({ id, name, identity }) => ({ id, name, identity })), ...scenario.network } };
    const listeners = new Set(), notify = () => listeners.forEach(listener => listener(state));
    const commands = [];
    // The switches write the saved choice; stopping withdraws what was served, as the swarm does (work-swarm.js stop, stopFiles).
    const session = { getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
      async connect() {}, async disconnect() {}, setIntroductionAssistance(enabled) { state.network.introductionAssistance = enabled; notify(); },
      async setComputeContribution(enabled) {
        commands.push(['compute', enabled]);
        state.network = { ...state.network, computeEnabled: enabled, contributionChosen: true, ...(enabled ? {} : { sharing: false, contribution: undefined }) }; notify();
      },
      async setCachedFileContribution(enabled) {
        commands.push(['files', enabled]);
        state.network = { ...state.network, contributionChosen: true, files: enabled ? { ...state.network.files, enabled } : { enabled: false, sharing: false } }; notify();
      },
      async pauseContribution() {
        commands.push(['pause-all']);
        state.network = { ...state.network, computeEnabled: false, contributionChosen: true, sharing: false, contribution: undefined,
          files: { enabled: false, sharing: false } }; notify();
      },
      // Reached only from a confirmed review. A switch must never get here: the opt-out journey asserts the exact commands.
      async getModelDownload() { return { sizeBytes: 555000000 }; },
      async setSharing(enabled, selection, approved) { commands.push(['share', enabled, selection, approved]); },
      async setFileSharing() { throw Error('A contribution switch started a download'); } };
    window.contributor = { commands };
    mountPoolday(root, { host: { chat: session, close: async () => {} } });
  }, scenario);
  await (await workspaceControl(page, 'computers')).click();
  await expect(pane(page)).toBeVisible();
}

test('measured output tokens are visible in Computers and Answer on at phone width', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await offline(page, baseURL);
  await contributorFixture(page, {
    models: [contributorModel('small', 'Small')],
    computerUsage: {
      supplied: { available: true, requests: 2, outputTokens: 45 },
      consumed: { available: true, requests: 3, outputTokens: 90 },
    },
    network: { consumer: { peerId: 'local', connectionState: 'connected',
      peers: [{ peerId: 'remote-a', contribution: { providedOutputTokens: 17 } }] } },
  });
  const self = pane(page).locator('[data-local-roster-computer]');
  const details = page.locator('[data-computer-details-dialog]');
  await expect(details).toBeHidden();
  await expect(self).not.toContainText('Output tokens');
  const rowHeight = await self.evaluate(row => row.getBoundingClientRect().height);
  expect(rowHeight).toBeLessThanOrEqual(64);
  await self.focus();
  await self.press('Enter');
  await expectComputersTab(page, 'contribute');
  await expect(pane(page).locator('[data-contribution-usage]')).toHaveText('Output tokens · 45 supplied · 90 consumed');
  await selectComputersTab(page, 'network');
  const quiet = pane(page).locator('[data-quiet-computers]');
  if (await quiet.isVisible()) await quiet.click();
  const peer = pane(page).locator('[data-computer-id="remote-a"]');
  await expect(peer).not.toContainText('Output tokens');
  await peer.click();
  await expect(details).toContainText('Output tokens provided17');
  await expect(details).toContainText('Output tokens consumedNot reported');
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(pane(page).getByText('Why not used')).toHaveCount(0);
  await (await workspaceControl(page, 'chat')).click();
  await page.getByRole('button', { name: /^Answer on/ }).click();
  await expect(page.locator('[data-execution-choice="local"] [data-computer-token-counts]'))
    .toHaveText('Output tokens: 90 consumed · 45 provided');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

for (const width of [320, 390, 1280]) {
  test(`a computer's details at ${width}px name the model it serves, not the chat selection`, async ({ page, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await offline(page, baseURL);
    const served = (id, name, peerId) => contributorModel(id, name, { providerIds: [peerId], reachableProviderIds: [peerId], networkAvailability: 'ready' });
    const models = [served('qwen', 'Qwen 3.6 35B A3B', 'remote-b'), served('inkling', 'Inkling 2 Mini', 'remote-a')];
    const peers = models.map(model => ({ peerId: model.providerIds[0], model: model.id, modelIdentity: model.identity, readiness: 'ready', hasInference: true,
      availableSlots: 1, identityProtocol: 1, admissionProtocol: 2, attemptId: 'try-' + model.id }));
    const connections = peers.map(peer => ({ id: peer.peerId, phase: 'connected', channelState: 'open', iceState: 'connected', attemptId: peer.attemptId }));
    await contributorFixture(page, { models, network: { connections, consumer: { peerId: 'local', connectionState: 'connected', peers, connections } } });
    const row = pane(page).locator('[data-computer-id="remote-a"]');
    // The composer still holds the other model; only the wording of the details changed.
    await expect(row).toHaveAttribute('data-computer-eligibility', 'other-model');
    await expect(row).toContainText('Inkling 2 Mini');
    await row.click();
    const details = page.locator('[data-computer-details-dialog]');
    await expect(details).toContainText('Inkling 2 Mini');
    await expect(details).toContainText('ReachableYes');
    await expect(details).not.toContainText('Ready for');
    await expect(details).not.toContainText('Qwen');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('details.png') });
  });
}

const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1
  && [...document.querySelectorAll('[data-this-computer] *')].every(node => node.getBoundingClientRect().right <= innerWidth + 1));

for (const width of [320, 390]) {
  test(`a new contributor at ${width}px reads the defaults and opts out by keyboard`, async ({ page, baseURL }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.setViewportSize({ width, height: 844 });
    await offline(page, baseURL);
    await contributorFixture(page, { models: [contributorModel('small', 'Small', { providerIds: ['remote-a'] }), contributorModel('large', 'Large')],
      network: { sharing: false, computeEnabled: true, contributionChosen: false, introductionAssistance: true, files: { enabled: true, sharing: false } } });
    await selectComputersTab(page, 'contribute');
    const device = pane(page).locator('[data-this-computer]');
    // Opted in is not serving: the switches are on, nothing is downloaded and nothing is answered.
    const disclosure = device.locator('[data-contribution-disclosure]');
    await expect(disclosure).toBeVisible();
    const download = device.locator('[data-download-local-model]');
    await download.click();
    await expect(page.locator('[data-download-confirm]')).toBeVisible();
    expect(await page.evaluate(() => window.contributor.commands)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(download).toBeFocused();
    // The models it could share say what choosing one does and what Suggested means.
    await device.locator('[data-production-device] > summary').focus();
    await page.keyboard.press('Enter');
    await expect(device.locator('[data-production-model="large"]')).toBeVisible();
    expect(await fits(page)).toBe(true);

    // Opt out of answering with the keyboard: the switch is reachable, shows focus and Space turns it off.
    const answer = device.getByRole('switch', { name: 'Answer requests' });
    await pane(page).locator('[data-computers-heading="contribute"]').click();
    let reached = false;
    for (let presses = 0; presses < 40 && !reached; presses++) {
      await page.keyboard.press('Tab');
      reached = await answer.evaluate(node => node === document.activeElement);
    }
    expect(reached).toBe(true);
    // Reached by Tab, it is in view and shows a focus ring (on the switch or on the row that wraps it).
    expect(await answer.evaluate(node => {
      const ring = element => { const style = getComputedStyle(element); return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0; };
      const box = node.getBoundingClientRect();
      return node.matches(':focus-visible') && (ring(node) || [...node.parentElement.children, node.parentElement].some(ring)) && box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    await page.keyboard.press('Space');
    await expect(answer).toHaveAttribute('aria-checked', 'false');
    // No active offer to pause. Both saved choices still work independently.
    await expect(device.locator('[data-device-pause-all]')).toHaveCount(0);
    const files = device.getByRole('switch', { name: 'Share model files' });
    await files.focus();
    await page.keyboard.press('Space');
    await expect(files).toHaveAttribute('aria-checked', 'false');
    expect(await page.evaluate(() => window.contributor.commands)).toEqual([['compute', false], ['files', false]]);
    expect(await fits(page)).toBe(true);
    expect(errors).toEqual([]);
  });

  test(`a contributor with two downloaded models at ${width}px sees which one is answered with and why`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 844 });
    await offline(page, baseURL);
    await contributorFixture(page, { models: [contributorModel('small', 'Small', { providerIds: ['remote-a'], localCached: true, localReady: true }),
      contributorModel('large', 'Large', { localCached: true })],
    network: { sharing: true, computeEnabled: true, contributionChosen: false, contribution: { modelId: 'small', phase: 'ready', ready: true, completed: 0 },
      files: { enabled: true, sharing: true, mode: 'cached-only', model: { id: 'small', name: 'Small' } }, localOffers: [{ kind: 'inference', paused: false }, { kind: 'weight-supply', paused: false }] } });
    await selectComputersTab(page, 'contribute');
    const device = pane(page).locator('[data-this-computer]');
    await device.locator('[data-production-device] > summary').click();
    // The automatic choice is the first downloaded model in catalog order, not the suggested one.
    const change = device.getByRole('button', { name: 'Change model' });
    await change.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('[data-production-model-dialog]');
    await expect(dialog.locator('[data-production-model="small"]')).toBeVisible();
    await expect(dialog.locator('[data-production-model="large"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(await dialog.evaluate(node => [...node.querySelectorAll('button')].every(button => { const box = button.getBoundingClientRect(); return box.left >= -1 && box.right <= innerWidth + 1; }))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog.locator('[data-production-model="small"]')).toBeHidden();
    await expect(change).toBeFocused();
    // File sharing alone is never worded as answering.
    await device.getByRole('switch', { name: 'Answer requests' }).focus();
    await page.keyboard.press('Space');
    await expect(device.getByRole('switch', { name: 'Answer requests' })).toHaveAttribute('aria-checked', 'false');
    const pause = device.getByRole('button', { name: 'Pause all' });
    await pause.focus();
    await page.keyboard.press('Enter');
    await expect(device.getByRole('switch', { name: 'Share model files' })).toHaveAttribute('aria-checked', 'false');
    await expect(pause).toHaveCount(0);
    expect(await page.evaluate(() => window.contributor.commands)).toEqual([['compute', false], ['pause-all']]);
    expect(await fits(page)).toBe(true);
  });
}

test('a browser that cannot run models says so on the Answer requests switch at 320px', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await offline(page, baseURL);
  const issue = 'This browser cannot run models locally. Use a browser with WebGPU or reconnect to network capacity.';
  await contributorFixture(page, { localDownloadIssue: issue, models: [contributorModel('small', 'Small', { providerIds: ['remote-a'] }), contributorModel('large', 'Large')],
    network: { sharing: false, computeEnabled: true, contributionChosen: false, files: { enabled: true, sharing: false } } });
  await selectComputersTab(page, 'contribute');
  const device = pane(page).locator('[data-this-computer]');
  await expect(device.locator('[data-device-unavailable]')).toHaveText(issue);
  await expect(device.locator('[data-run-on-desktop]')).toBeVisible();
  await expect(device.locator('[data-device-pause-all], [data-download-local-model]')).toHaveCount(0);
  await device.locator('[data-production-device] > summary').click();
  await expect(device.locator('[data-production-model="small"]')).toBeDisabled();
  expect(await fits(page)).toBe(true);
});

// Family → base → LoRA: Computers lists one row per base model; its adapter is chosen in the review and shared by its exact selection.
test('a contributor picks a LoRA inside its base model\'s review at 390px, by keyboard', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await offline(page, baseURL);
  const base = contributorModel('small', 'Small');
  const lora = { ...base, selectionId: 'small/ner', name: 'Small NER', adapters: [{ id: 'ner', name: 'NER', identity: 'sha256:' + 'b'.repeat(64) }] };
  await contributorFixture(page, { models: [base, lora, contributorModel('large', 'Large')],
    network: { sharing: false, computeEnabled: true, contributionChosen: false, files: { enabled: true, sharing: false } } });
  await selectComputersTab(page, 'contribute');
  const device = pane(page).locator('[data-this-computer]');
  await device.locator('[data-production-device] > summary').click();
  // The family shows once, as its base model.
  expect(await device.locator('[data-production-model]').evaluateAll(rows => rows.map(row => row.getAttribute('data-production-model')))).toEqual(['small', 'large']);
  await device.locator('[data-production-model="small"]').focus();
  await page.keyboard.press('Enter');
  const confirm = page.locator('[data-download-confirm]');
  await expect(confirm).toBeEnabled();
  await expect(page.locator('[data-download-title]')).toHaveText('Small');
  // The review offers the base model and its LoRA; the LoRA is chosen there.
  const adapters = page.locator('[data-download-adapters]');
  await expect(adapters.locator('[data-download-adapter-choice]')).toHaveCount(2);
  const choice = adapters.locator('[data-download-adapter-choice="small/ner"]');
  await choice.locator('input').focus();
  await page.keyboard.press('Space');
  await expect(choice.locator('input')).toBeChecked();
  await expect(confirm).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await confirm.focus();
  await page.keyboard.press('Enter');
  await expect(confirm).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.contributor.commands)).toEqual([['share', true, 'small/ner', true]]);
});

// Computers is its own page, so the review a model choice opens must show there, not later on Chat.
for (const width of [320, 390, 1280]) {
  test(`choosing a model to share at ${width}px opens its review on the Computers page`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 844 });
    await react(page); await offline(page, baseURL);
    await page.goto(privateRoom('react-contribute-review'));
    await expect(page.locator('[data-react-shell] [data-chat-workspace]')).toBeVisible({ timeout: 30000 });
    await (await workspaceControl(page, 'computers')).click();
    const panel = pane(page);
    await selectComputersTab(page, 'contribute');
    await panel.locator('[data-production-device] > summary').click();
    const row = panel.locator('[data-production-model]').first();
    const name = (await row.innerText()).split('\n')[0].trim();
    expect(name).not.toBe('');
    await row.focus();
    await page.keyboard.press('Enter');
    // The review states the model, what confirming starts and the sharing choices, before anything is stored.
    const confirm = page.locator('[data-download-confirm]');
    await expect(confirm).toBeVisible();
    await expect(panel).toBeVisible();
    await expect(page.locator('[data-download-title]')).toHaveText(name);
    await expect(page.locator('[data-download-compute] input')).toBeChecked();
    expect(await page.evaluate(() => {
      const dialog = document.querySelector('[data-download-confirm]').closest('dialog');
      return document.documentElement.scrollWidth <= innerWidth + 1
        && [...dialog.querySelectorAll('button, input')].every(node => { const box = node.getBoundingClientRect(); return !box.width || (box.left >= -1 && box.right <= innerWidth + 1); });
    })).toBe(true);
    // Escape cancels: nothing was downloaded or switched, and focus returns to the model that was chosen.
    await page.keyboard.press('Escape');
    await expect(confirm).toBeHidden();
    await expect(row).toBeFocused();
    // Cancelling changed no choice: the saved Answer requests default is still on (drawn off here: no GPU, c28b91a5e).
    expect(await page.evaluate(() => localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'))).not.toBe('false');
    await expect(panel.getByRole('switch', { name: 'Share model files' })).toBeChecked();
  });
}

  });

  test.describe("contribution-journey", () => {


/**
 * Journey 3 acceptance (docs/critical-user-journeys.json, "Contribution acceptance"): a visitor downloads a model
 * after opting out of sharing, explicitly offers storage, compute or both, reaches Ready, another peer sees and uses the
 * offer, and Pause withdraws it. Real page, real catalog model files and, for compute, real WebGPU inference on
 * this machine, in a private room on the local signaling server. Nothing reaches the public mesh.
 *
 *   REPLOID_E2E_CONTRIBUTION=1 REPLOID_E2E_BASE_URL=http://localhost:<port> REPLOID_E2E_MODEL_CACHE=<dir> \
 *   REPLOID_E2E_SHOTS=<dir> npx playwright test --config tests/playwright.config.js \
 *     tests/e2e/cuj-04-contribute.spec.js --project chromium -g 'contribution-journey'
 *
 * It uses the smallest catalog model (about 1.2 GB). REPLOID_E2E_MODEL_CACHE keeps the catalog-origin bytes on disk
 * so each fresh browser profile is served them locally after the first download; every byte is still verified by the
 * page. Opt-in only: it is far too heavy for CI. Each journey sentence is recorded as pass, fail or not shown in
 * <shots>/results-<viewport>-<offer>.json; a test fails when any sentence fails.
 *
 * Peers: A contributes. B asks (compute). Storage is checked by fresh peers C that acquire verified model pieces
 * within a small allowance ("Download within a limit"); a piece that did not come from the catalog origin came from
 * a peer, and A is the only other computer in the room.
 */
const RUN = process.env.REPLOID_E2E_CONTRIBUTION === '1';
const CACHE = process.env.REPLOID_E2E_MODEL_CACHE || '';
const SHOTS = process.env.REPLOID_E2E_SHOTS || '';
const ONLY = (process.env.REPLOID_E2E_CONTRIBUTION_ONLY || '').split(',').filter(Boolean);
const MODEL = 'qwen-3-5-0-8b-q4k-ef16-af32-vf16';
const ORIGIN = `https://replo.id/model-files/${MODEL}/`;
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, mobile: { width: 390, height: 844 } };
const OFFERS = { storage: ['files'], compute: ['compute'], both: ['compute', 'files'] };
const ALLOWANCE_MIB = 16;

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30000 });
test.skip(!RUN, 'Set REPLOID_E2E_CONTRIBUTION=1: downloads a real model and uses this GPU.');

/** Catalog-origin model files, kept on disk across profiles. Ranges are served from the whole file. */
async function routeModelFiles(context, log) {
  const pending = new Map();
  const whole = async (route, url) => {
    const name = createHash('sha256').update(url).digest('hex');
    const path = CACHE ? join(CACHE, name) : '';
    if (path && await stat(path).then(() => true, () => false)) return readFile(path);
    if (!pending.has(url)) pending.set(url, (async () => {
      const headers = { ...route.request().headers() };
      delete headers.range;
      const response = await route.fetch({ headers, timeout: 0 });
      if (response.status() !== 200) throw new Error(`${url}: HTTP ${response.status()}`);
      const body = await response.body();
      if (path) { await mkdir(CACHE, { recursive: true }); await writeFile(path, body); }
      return body;
    })().finally(() => setTimeout(() => pending.delete(url), 0)));
    return pending.get(url);
  };
  await context.route(`${ORIGIN}**`, async route => {
    const url = route.request().url(), range = route.request().headers().range;
    log.push({ path: url.slice(ORIGIN.length), range: range || null });
    try {
      const body = await whole(route, url);
      const match = range && /bytes=(\d+)-(\d*)/.exec(range);
      if (!match) return route.fulfill({ status: 200, body, headers: { 'content-length': String(body.length), 'access-control-allow-origin': '*' } });
      const start = Number(match[1]), end = match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
      return route.fulfill({ status: 206, body: body.subarray(start, end + 1), headers: {
        'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': String(end - start + 1),
        'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' } });
    } catch { return route.abort(); }
  });
}

async function openPeer(browser, viewport, room, label) {
  const context = await browser.newContext({ viewport, ...(viewport.width < 600 ? { isMobile: true, hasTouch: true } : {}) });
  const origin = [];
  await routeModelFiles(context, origin);
  // Automatic download on an unanswered Send would make the asking peer download the model itself.
  await context.addInitScript(() => { try { localStorage.setItem('reploid.auto-download.v1', 'off'); } catch { /* fresh profile */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(room);
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  return { context, page, origin, errors, label };
}

// Panes slide in; wait for the motion to settle so the picture shows the pane, not the transition.
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(800); await page.screenshot({ path: join(SHOTS, name + '.png') }); } };
const textOf = (page, selector) => page.evaluate(selector => document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, selector);

async function openPane(page, section) {
  const pane = page.locator(`[data-inspector-pane="${section}"]`);
  if (!await pane.isVisible()) await navigateWorkspace(page, section === 'participants' ? 'computers' : section);
  await expect(pane).toBeVisible();
  return pane;
}

async function openThisComputer(page) {
  await openPane(page, 'participants');
  await selectComputersTab(page, 'contribute');
  const device = page.locator('[data-production-device]');
  if (!await device.evaluate(node => node.open)) await device.locator(':scope > summary').click();
  await expect(page.locator('[data-this-computer]')).toBeVisible();
}

/**
 * The model's row under "This computer". Before any model is configured the rows are inline ("Choose a model to
 * share"); once one is downloaded or offered they move into the "Change model" sheet.
 */
async function modelRow(page) {
  await openThisComputer(page);
  const row = page.locator(`[data-production-model="${MODEL}"]:visible`);
  if (!await row.isVisible()) {
    const options = page.locator('[data-production-model-options]');
    await expect(options).toBeVisible({ timeout: 15 * 60000 });
    await options.click();
  }
  await expect(row).toBeVisible();
  return row;
}

async function closeModelSheet(page) {
  const sheet = page.locator('[data-production-model-dialog]');
  if (await sheet.isVisible()) await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
}

/** The two independent choices and the actual offers are now together under Contribute. */
async function deviceState(page) {
  await openThisComputer(page);
  return page.evaluate(() => {
    const text = selector => document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
    const fact = (root, term) => [...(root?.querySelectorAll('dt') || [])].find(dt => dt.textContent.trim() === term)?.nextElementSibling?.textContent?.trim() ?? null;
    return { offers: fact(document.querySelector('[data-this-computer]'), 'Offers'),
      summary: text('[data-contribution-summary] p'), sharing: text('[data-tab-sharing-summary]'),
      notice: text('[data-contribution-disclosure]'), pause: Boolean(document.querySelector('[data-device-pause-all]')),
      files: document.querySelector('[data-toggle-device-files]')?.getAttribute('aria-checked') ?? null,
      filesStatus: text('[data-device-files-row] [id$="-status"]') ?? text('[data-device-files-row]'),
      compute: document.querySelector('[data-toggle-contribution]')?.getAttribute('aria-checked') ?? null,
      computeStatus: text('[data-compute-sharing-row] [id$="-status"]') ?? text('[data-compute-sharing-row]'),
      progress: text('[data-contribution-progress]'), history: text('[data-production-history-count]') };
  });
}

/** Contribute → Download a local model. Pick the exact model and opt out of both defaults in review. */
async function downloadWithoutSharing(peer) {
  const { page } = peer;
  await openThisComputer(page);
  await page.locator('[data-download-local-model]').click();
  const models = page.locator('[data-download-model]');
  const model = models.locator(`input[value="${MODEL}"]`);
  const folded = models.locator('details:not([open])').filter({ has: page.locator(`input[value="${MODEL}"]`) });
  if (await folded.isVisible()) await folded.locator(':scope > summary').click();
  await model.check();
  await expect(model).toBeChecked();
  for (const value of ['compute', 'files']) {
    const option = page.locator(`[data-download-${value}] input`);
    await expect(option).toBeChecked();
    await option.uncheck();
  }
  const confirm = page.locator('[data-download-confirm]');
  await expect(confirm).toBeEnabled({ timeout: 60000 });
  const label = await confirm.textContent();
  const ticked = await page.evaluate(() => ['compute', 'files'].filter(value => document.querySelector(`[data-download-${value}] input`)?.checked));
  await shot(page, `${peer.label}-1a-download-dialog`);
  await confirm.click();
  await expect(page.locator('[data-download-confirm]')).toBeHidden();
  await expect(page.locator('[data-device-downloaded]')).toBeVisible({ timeout: 15 * 60000 });
  await expect(await modelRow(page)).toContainText(/Downloaded|Ready/);
  await closeModelSheet(page);
  return { ticked, label };
}

/** Computers → Choose a model to share → the model → tick exactly `offer` → confirm. */
async function enable(peer, offer) {
  const { page } = peer;
  await (await modelRow(page)).click();
  const confirm = page.locator('[data-download-confirm]');
  for (const value of ['compute', 'files']) {
    const box = page.locator(`[data-download-${value}] input`);
    if (await box.isChecked() !== offer.includes(value)) await box.click();
    if (offer.includes(value)) await expect(box).toBeChecked(); else await expect(box).not.toBeChecked();
  }
  await expect(confirm).toBeEnabled({ timeout: 60000 });
  const dialog = { confirm: await confirm.textContent(), explanation: await textOf(page, '[data-download-explanation]') };
  await shot(page, `${peer.label}-2a-enable-dialog`);
  await confirm.click();
  await expect(confirm).toBeHidden();
  return dialog;
}

async function waitDevice(page, test, timeout) {
  let last = null;
  await expect.poll(async () => { last = await deviceState(page); return test(last); }, { timeout, intervals: [2000] }).toBe(true).catch(() => {});
  return last;
}

/** The roster row B shows for A, found by A's local computer label. */
async function rosterRow(observer, contributorName) {
  await openPane(observer.page, 'participants');
  await selectComputersTab(observer.page, 'network');
  // A computer offering files alone stays folded with idle computers.
  const quiet = observer.page.locator('[data-quiet-computers]');
  if (await quiet.isVisible() && await quiet.getAttribute('aria-expanded') !== 'true') await quiet.click();
  return observer.page.evaluate(name => {
    const text = node => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const pane = document.querySelector('[data-inspector-pane="participants"]');
    const rows = [...pane.querySelectorAll('[data-computer-id]:not([data-computer-id="this-computer"])')];
    // A name is "<words> · <four hex>"; the observer may show the words only or with the suffix.
    const row = rows.find(node => text(node.querySelector('[data-computer-name]')).startsWith(name));
    const offers = row?.getAttribute('data-computer-offers') ?? null;
    return { found: !!row, offers, text: text(row).slice(0, 400), status: text(row?.querySelector('[data-computer-status]')) || null,
      state: row?.getAttribute('data-computer-state') ?? null, readiness: text(pane.querySelector('[data-peer-readiness]')) || null,
      others: rows.map(node => text(node.querySelector('[data-computer-name]')) + ' · ' + text(node.querySelector('[data-computer-status]'))) };
  }, contributorName);
}

async function localName(page) {
  await openThisComputer(page);
  return (await textOf(page, '[data-local-computer]'))?.split(' · ').slice(0, 2).join(' · ') ?? '';
}

/** Read the actual ready model choice. The network selector itself stays usable with an empty roster. */
async function contributorChoice(peer) {
  const { page } = peer;
  if (!await page.locator('[data-open-model]').isVisible()) await navigateWorkspace(page, 'chat');
  await page.locator('[data-open-model]').click();
  await expect(page.locator('[data-model-picker]')).toBeVisible();
  const choice = page.locator('[data-execution-choice=network]');
  await choice.locator('input').check();
  const label = (await choice.textContent())?.replace(/\s+/g, ' ').trim();
  const model = page.locator(`[data-choice-group=ready] [data-model-choice="${MODEL}"] input`);
  const enabled = await model.isVisible() && await model.isEnabled();
  return { label, enabled };
}

/** B asks through a contributor and waits for the answer's execution line. */
async function askContributor(peer) {
  const { page } = peer;
  const { label, enabled } = await contributorChoice(peer);
  if (!enabled) { await page.keyboard.press('Escape'); return { label, status: 'contributors unavailable' }; }
  await page.locator(`[data-choice-group=ready] [data-model-choice="${MODEL}"] input`).click();
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  await page.locator('[data-composer-input]').fill('Name one primary color.');
  await page.locator('[data-composer-send]').click();
  const allow = page.locator('[data-remote-permission] [data-remote-permission-allow]');
  const trigger = page.locator('[data-execution-trigger]').last();
  await expect.poll(async () => {
    if (await allow.isVisible()) await allow.click();
    const status = await trigger.count() ? await trigger.getAttribute('aria-label') : null;
    const failure = await textOf(page, '[data-system-status]');
    return failure || (status && /^(Complete|Failed|Stopped|Interrupted|Disconnected)/.test(status) ? status : '');
  }, { timeout: 5 * 60000, intervals: [2000] }).not.toBe('');
  return { label, status: await trigger.getAttribute('aria-label').catch(() => null), failure: await textOf(page, '[data-system-status]'),
    answer: (await page.locator('[data-text-block]').last().textContent().catch(() => ''))?.slice(0, 200) };
}

/**
 * C: a fresh peer acquiring verified pieces within a small allowance (Settings → Share model files → Download within a
 * limit). Returns where its weight pieces came from: catalog-origin weight requests, and pieces it holds.
 */
async function acquirePieces(browser, viewport, room, label) {
  const c = await openPeer(browser, viewport, room, label);
  const { page } = c;
  await openPane(page, 'settings');
  const options = page.locator('[data-model-sharing-limits]');
  if (!await options.evaluate(node => node.open)) await options.locator(':scope > summary').click();
  await page.locator('input[data-file-mode="bounded-acquisition"]').check();
  await chooseDownloadModel(page, MODEL);
  await page.locator('[data-file-download] input, input[data-file-download]').first().fill(String(ALLOWANCE_MIB));
  // Peer discovery first: a piece another computer offers is taken from it, otherwise from the catalog origin.
  await page.waitForTimeout(8000);
  await confirmFileDownload(page);
  const progress = new Set();
  let final = null;
  await expect.poll(async () => {
    const value = await page.evaluate(() => ({ status: document.querySelector('[data-file-sharing-row] [id$="-status"]')?.textContent?.trim() ?? '',
      progress: document.querySelector('[data-file-progress]')?.textContent?.trim() ?? '' }));
    if (value.progress) progress.add(value.progress);
    final = value;
    return /^Sharing$|cannot|error|No verified|exhausted|failed/i.test(value.status) ? value.status : '';
  }, { timeout: 5 * 60000, intervals: [1000] }).not.toBe('').catch(() => {});
  await shot(page, `${label}-pieces`);
  const originWeights = c.origin.filter(row => /^shard_/.test(row.path));
  const result = { status: final?.status ?? null, progress: [...progress], originWeightRequests: originWeights.length,
    originRequests: c.origin.map(row => row.path + (row.range ? ' ' + row.range : '')),
    fromPeers: [...progress].filter(line => line.startsWith('Receiving from peers')).length };
  await c.context.close();
  return result;
}

/** Pause all withdraws the active offers from the Contribute tab. */
async function pauseOffer(peer) {
  const { page } = peer;
  await openThisComputer(page);
  const pause = page.locator('[data-device-pause-all]');
  const shown = await pause.isVisible();
  if (shown) await pause.click();
  return { pauseAllShown: shown };
}

for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
  for (const [offerName, offer] of Object.entries(OFFERS)) {
    const id = `${viewportName}-${offerName}`;
    test(`journey 3: ${id}`, async ({ browser, baseURL }) => {
      test.skip(ONLY.length > 0 && !ONLY.includes(id), 'not selected');
      test.setTimeout(60 * 60000);
      const results = [];
      const record = (step, sentence, status, detail) => { results.push({ step, sentence, status, detail }); console.log(`[${id}] ${step} ${status}: ${sentence} ${JSON.stringify(detail).slice(0, 300)}`); };
      const save = () => SHOTS ? writeFile(join(SHOTS, `results-${id}.json`), JSON.stringify({ id, at: new Date().toISOString(), results }, null, 2)) : null;
      const room = baseURL + privateRoom(`contrib-${id}`);
      const compute = offer.includes('compute'), files = offer.includes('files');
      const a = await openPeer(browser, viewport, room, `${id}-A`);
      const b = await openPeer(browser, viewport, room, `${id}-B`);
      try {
        // 1. Fresh profiles share cached resources by default. Opt out before storing anything.
        const fresh = await deviceState(a.page);
        record(1, 'Fresh choices are on, but an empty cache offers nothing',
          fresh.compute === 'true' && fresh.files === 'true' && fresh.notice && !fresh.sharing && fresh.offers === null && !fresh.pause ? 'pass' : 'fail', fresh);
        const downloaded = await downloadWithoutSharing(a);
        record(1, 'Opting out of both choices offers a download without sharing',
          downloaded.ticked.length === 0 && downloaded.label === 'Download model' ? 'pass' : 'fail', downloaded);
        const afterDownload = await deviceState(a.page);
        await shot(a.page, `${id}-A-1b-after-download`);
        record(1, 'After the download the device offers nothing (compute off, files off)',
          afterDownload.compute === 'false' && afterDownload.files === 'false' && !afterDownload.sharing ? 'pass' : 'fail', afterDownload);
        record(1, 'The summary reflects the explicit opt-out after storing the model',
          afterDownload.summary === 'Paused' && !afterDownload.pause && afterDownload.offers === null ? 'pass' : 'fail', afterDownload);
        const aName = await localName(a.page);
        const rosterBefore = await rosterRow(b, aName.split(' · ')[0]);
        await shot(b.page, `${id}-B-1c-roster-before`);
        record(1, 'Second peer: the roster does not show the device as ready', !/^Ready/.test(rosterBefore.status ?? '') ? 'pass' : 'fail', rosterBefore);
        if (compute) {
          const choice = await contributorChoice(b); await b.page.keyboard.press('Escape');
          record(1, 'Second peer: no contributor is available for an answer', !choice.enabled ? 'pass' : 'fail', choice);
        }
        if (files) {
          const pieces = await acquirePieces(browser, viewport, room, `${id}-C1`);
          record(1, 'Second peer: no model piece comes from the device (pieces come from the catalog origin)', pieces.fromPeers === 0 ? 'pass' : 'fail', pieces);
        }
        await save();

        // 2. Explicitly enable; the page states what is offered and whether it is available.
        const dialog = await enable(a, offer);
        record(2, 'The enable dialog names the chosen offer', (compute ? /Start sharing/ : /Share model files/).test(dialog.confirm ?? '') ? 'pass' : 'fail', dialog);
        const ready = await waitDevice(a.page, s => (!compute || s.computeStatus === 'Ready') && (!files || s.filesStatus === 'Sharing'), 10 * 60000);
        await shot(a.page, `${id}-A-2b-ready`);
        if (compute) record(2, 'Compute reaches Ready', ready.computeStatus === 'Ready' ? 'pass' : 'fail', ready);
        if (files) record(2, 'Storage reaches Sharing (its ready state)', ready.filesStatus === 'Sharing' ? 'pass' : 'fail', ready);
        const wantOffer = (seen) => !!seen && /Compute/.test(seen) === compute && /Model files/.test(seen) === files;
        record(2, 'The page states what the device offers (compute, files or both)',
          wantOffer(ready.offers) && (!compute || /· compute/.test(ready.sharing ?? '')) && (!files || /· files/.test(ready.sharing ?? '')) ? 'pass' : 'fail', { offers: ready.offers, sharing: ready.sharing });
        record(2, 'The page states whether the offer is available',
          (compute ? /^Ready to answer/ : /· sharing /i).test(ready.summary ?? '') ? 'pass' : 'fail', { summary: ready.summary });
        if (!compute) record(2, 'Storage only never starts compute', ready.compute === 'false' && !/compute/.test(ready.sharing ?? '') ? 'pass' : 'fail', ready);
        // A contributing browser joins as a separate supplier connection, linked to its requester key; This computer
        // keeps the requester's name, which other peers give the one row for both connections.
        const servingName = await localName(a.page);
        await shot(a.page, `${id}-A-2c-this-computer`);
        record(2, 'This computer names the connection other peers see serving',
          aName && aName === servingName ? 'pass' : 'fail', { before: aName, serving: servingName });
        await save();

        // 3. The second peer sees the offer and uses it.
        // Advertisements travel over the mesh: give the second peer up to 90 s to list the offer, then record what it shows.
        // Files are announced by the device's requester connection, compute by its supplier connection; other peers
        // list both under one row for the computer.
        const short = name => name.split(' · ')[0];
        let filesRow = null, computeRow = null;
        const offeredNow = async () => {
          if (files) filesRow = await rosterRow(b, short(aName));
          if (compute) computeRow = await rosterRow(b, short(servingName));
          return (!files || /Model files · Sharing/.test(filesRow.offers ?? '')) && (!compute || /Compute · Ready/.test(computeRow.offers ?? ''));
        };
        await expect.poll(offeredNow, { timeout: 90000, intervals: [3000] }).toBe(true).catch(() => {});
        await shot(b.page, `${id}-B-3a-roster`);
        const rows = [filesRow, computeRow].filter(Boolean);
        record(3, 'Second peer: the roster lists the device', rows.every(row => row.found) ? 'pass' : 'fail', { rows });
        if (compute) record(3, 'Second peer: the roster shows the device Ready', /^Ready/.test(computeRow.status ?? '') ? 'pass' : 'fail', { status: computeRow.status, offers: computeRow.offers });
        record(3, 'Second peer: the roster says whether the device offers storage, compute or both',
          (!files || /Model files · Sharing/.test(filesRow.offers ?? '')) && (!compute || /Compute · Ready/.test(computeRow.offers ?? '')) ? 'pass' : 'fail',
          { files: filesRow?.offers, compute: computeRow?.offers });
        if (compute && files) record(3, 'Second peer: one roster row shows both offers for the device',
          short(aName) === short(servingName) && wantOffer(computeRow.offers) ? 'pass' : 'not shown', { requester: aName, supplier: servingName, files: filesRow.offers, compute: computeRow.offers });
        if (compute) {
          const asked = await askContributor(b);
          await shot(b.page, `${id}-B-3b-answer`);
          const served = await deviceState(a.page);
          record(3, 'Second peer gets an answer from the device', /^Complete/.test(asked.status ?? '') ? 'pass' : 'fail', { ...asked, servedHistory: served.history });
        }
        if (files) {
          const pieces = await acquirePieces(browser, viewport, room, `${id}-C2`);
          record(3, 'Second peer fetches a model piece from the device (no catalog-origin weight request)',
            pieces.fromPeers > 0 && pieces.originWeightRequests === 0 && pieces.status === 'Sharing' ? 'pass' : 'fail', pieces);
          record(3, 'Second peer: the page shows that a piece came from another computer', pieces.fromPeers > 0 ? 'pass' : 'not shown', { progress: pieces.progress });
        }
        await save();

        // 4. Pause; the page shows paused and the offer is withdrawn for the second peer.
        const pausing = await pauseOffer(a);
        record(4, 'Pause is in one place: This computer offers Pause all for what is on', pausing.pauseAllShown ? 'pass' : 'fail', pausing);
        const paused = await waitDevice(a.page, s => s.compute === 'false' && s.files === 'false' && !s.sharing, 2 * 60000);
        await shot(a.page, `${id}-A-4a-paused`);
        record(4, 'The page shows the device paused', /Paused/.test(paused.summary ?? '') ? 'pass' : 'fail', paused);
        record(4, 'Nothing is offered after Pause', paused.compute === 'false' && paused.files === 'false' && !paused.sharing && paused.offers === null ? 'pass' : 'fail', paused);
        record(4, 'Pause all is hidden after both offers stop', !paused.pause ? 'pass' : 'fail', paused);
        let rowsAfter = [];
        const withdrawn = row => !row.found || row.offers === 'Nothing';
        await expect.poll(async () => {
          rowsAfter = [];
          for (const name of new Set([short(aName), short(servingName)])) rowsAfter.push(await rosterRow(b, name));
          return rowsAfter.every(withdrawn);
        }, { timeout: 90000, intervals: [3000] }).toBe(true).catch(() => {});
        await shot(b.page, `${id}-B-4b-roster-after`);
        record(4, 'Second peer: the device is no longer Ready', rowsAfter.every(row => !/^Ready/.test(row.status ?? '')) ? 'pass' : 'fail', { rows: rowsAfter });
        record(4, 'Second peer: the roster shows the device offering nothing', rowsAfter.every(withdrawn) ? 'pass' : 'fail', { rows: rowsAfter.map(row => ({ found: row.found, offers: row.offers })) });
        if (compute) {
          const asked = await askContributor(b);
          await shot(b.page, `${id}-B-4c-ask-after`);
          record(4, 'Second peer: the device is not chosen for an answer', !/^Complete/.test(asked.status ?? '') ? 'pass' : 'fail', asked);
        }
        if (files) {
          const pieces = await acquirePieces(browser, viewport, room, `${id}-C3`);
          record(4, 'Second peer: nothing is fetched from the device', pieces.fromPeers === 0 ? 'pass' : 'fail', pieces);
        }
      } finally {
        await save();
        await a.context.close(); await b.context.close();
      }
      expect(results.filter(row => row.status === 'fail'), JSON.stringify(results, null, 1)).toEqual([]);
    });
  }
}

  });
