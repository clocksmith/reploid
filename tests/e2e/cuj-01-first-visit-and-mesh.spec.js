// CUJ-01: First visit, boot recovery, and mesh discovery (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { once } from "node:events";
import express from "express";
import { WebSocketServer } from "ws";
import policy from "../../shared/config/swarm-bootstrap.json" with { type: 'json' };
import limits from "../../packages/reploid/src/transport/introduction-policy.json" with { type: 'json' };
import { privateRoom } from "../fixtures/current-contribution.js";
import { navigateWorkspace, selectComputersTab, workspaceControl } from "../fixtures/workspace-navigation.js";
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowserTree } from '../../server/browser-tree.js';
import { LIBRARY_ROOT } from '../../server/browser-roots.js';
import { awakenWithoutGoal, bootRouteWithServiceWorker, sanitizeInstanceId, selectLabUpgradeBeforeBoot } from './reploid-lab-helpers.js';

  test.describe("first-visitor", () => {


// Block real external traffic. The acquisition fixture supplies the model download.
async function localOnly(page, baseURL) {
  const origin = new URL(baseURL).origin;
  await page.addInitScript(() => localStorage.setItem('reploid.auto-download.v1', 'off'));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
}

// The composer's "Answer on" sheet holds the Computer rows; each row applies on tap and the sheet stays open.
async function chooseComputer(page, choice) {
  await page.locator('[data-open-model]').click();
  await expect(page.locator('[data-picker-title]')).toBeVisible();
  await page.locator(`[data-execution-choice=${choice}]`).click();
  await expect(page.locator(`[data-execution-choice=${choice}] input`)).toBeChecked();
  await page.locator('[data-model-picker-close]').click();
  await expect(page.locator('[data-model-picker]')).toBeHidden();
}

// "Who can read it" is the composer's privacy chip; "Let it choose", under Advanced, keeps automatic placement.
async function allowOpenNetwork(page) {
  await page.locator('[data-composer-field] [data-open-privacy]').click();
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  const policy = page.locator('[data-privacy-dialog]');
  await expect(policy).toBeVisible();
  await policy.locator('[data-privacy-detail] > summary').click();
  await policy.locator('[data-privacy-route][value=auto]').check();
  await policy.locator('[data-privacy-apply]').click();
  await expect(policy).toBeHidden();
}

test('fresh public route stays on contributors, keeps quiet during interrupted discovery, and keeps this computer a choice', async ({ page, baseURL }, info) => {
  await localOnly(page, baseURL);
  // The disconnected public route has no manual retry or error panel.
  const message = page.locator('[data-model-status]');
  await expect(page.locator('[data-open-model]')).toHaveAttribute('aria-label', /Contributors/);
  await expect(page.locator('[data-retry-connection]')).toHaveCount(0);
  await expect(page.locator('[data-review-shared-model]')).toBeHidden();
  const download = page.locator('[data-download-local]');
  await expect(download).toBeHidden();
  // This computer stays one choice away, with its reviewed download.
  await chooseComputer(page, 'local');
  await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
  if (await page.evaluate(() => !!navigator.gpu && !!navigator.storage?.getDirectory && !!navigator.locks)) {
    await expect(download).toBeVisible();
    await download.click();
    // The catalog's local, verified manifest supplies size without weight downloads.
    await expect(page.locator('[data-download-confirm]')).toBeEnabled();
    await expect(page.locator('[data-download-size]')).toHaveText(/[\d,.]+ (?:MiB|GiB)/);
    const dialog = page.getByRole('dialog', { name: /Download/ });
    const compute = dialog.getByRole('checkbox', { name: 'Answer other people’s requests' });
    const files = dialog.getByRole('checkbox', { name: 'Share cached model files' });
    const confirm = dialog.locator('[data-download-confirm]');
    await expect(compute).toBeChecked();
    await expect(files).toBeChecked();
    await compute.uncheck();
    await files.uncheck();
    await dialog.locator('[data-download-cancel]').click();
    await download.click();
    await expect(compute).toBeChecked();
    await expect(files).toBeChecked();
    await dialog.locator('[data-download-cancel]').click();
  } else await expect(message).not.toBeEmpty();
  await page.screenshot({ path: info.outputPath('actual-empty-route.png') });
});

// Explicit acquisition/runtime fixtures exercise UI behavior without claiming model inference.
async function installFixture(page, theme) {
  await page.evaluate(async theme => {
    const { mountPoolday } = await import('/ui/react/app.js');
    const { createChatSession, CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { createModelAcquisition } = await import('/host/model-acquisition.js');
    localStorage.setItem('reploid.appearance.v1', theme);
    const model = CANONICAL_CHAT_MODELS[0], host = createChatSession({ storage: null, models: [model] });
    const listeners = new Set();
    let state = { ...host.getState(), peerDiscoveryTimedOut: true, discoveryPhase: 'observed', localDownloadIssue: null,
      network: { consumer: { connectionState: 'connected', peers: [] } } };
    const notify = () => listeners.forEach(listener => listener(state));
    let report, complete;
    const owner = createModelAcquisition({ capabilities: () => ({ gpu: true, storage: true, locks: navigator.locks }),
      load: async () => ({ ensureModelCachedSource: (_id, _base, progress, { signal }) => new Promise((resolve, reject) => {
        report = progress; complete = () => resolve({ manifest: { modelId: model.id }, manifestHash: model.identity.slice(7), storageContext: { close: async () => {} } });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }) }), onChange: () => { state = { ...state, acquisition: owner.getState() }; notify(); } });
    const api = { ...host, getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
      connect: async () => {}, getModelDownload: async id => ({ id, sizeBytes: 123000000 }),
      async downloadLocalModel() {
        report = null;
        await owner.start(model, true, 123000000);
        state = { ...state, models: [{ ...state.models[0], availability: 'cached', localCached: true }] }; notify();
      }, cancelModelDownload: () => owner.cancel() };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    mountPoolday(root, { host: { chat: api, close: async () => {} }, viewState: { chosenModel: model } });
    window.firstVisitor = {
      ready: () => typeof report === 'function',
      search() { state = { ...state, discoveryPhase: 'searching', peerDiscoveryTimedOut: false }; notify(); },
      alternate(reachable) {
        const alternative = { ...CANONICAL_CHAT_MODELS[1], availability: 'ready', networkAvailability: 'ready',
          providerIds: ['alternate-peer'], reachableProviderIds: reachable ? ['alternate-peer'] : [] };
        state = { ...state, models: [state.models[0], alternative] }; notify();
      },
      progress(totalBytes) { report({ stage: 'downloading', downloadedBytes: 30000000, totalBytes }); }, complete: () => complete(),
      peer() { state = { ...state, models: [{ ...state.models[0], availability: 'ready', networkAvailability: 'ready',
        providerIds: ['fixture-peer'], reachableProviderIds: ['fixture-peer'] }] }; notify(); }
    };
  }, theme);
}

test('queues Send while public computers are found and cancels back to an editable draft', async ({ page, baseURL }) => {
  await localOnly(page, baseURL); await installFixture(page, 'light');
  await page.evaluate(() => window.firstVisitor.search());
  const cancel = page.locator('[data-cancel-queued-send]'), send = page.locator('[data-composer-send]');
  const input = page.locator('[data-composer-input]');
  // Send itself queues; there is no separate opt-in button.
  await expect(page.locator('[data-queue-send]')).toBeHidden();
  await input.fill('Explain ocean tides.');
  // A first Send asks nothing (FIRST-02, docs/critical-user-journeys.md): while computers are being found it waits for one.
  // This fixture starts with a model already chosen, so the wait names it.
  await expect(cancel).toBeHidden();
  await send.click();
  await expect(page.locator('[data-model-picker]')).toBeHidden();
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(cancel).toBeHidden();
  await page.evaluate(() => window.firstVisitor.peer());
  await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
  await expect(input).toHaveValue('Explain ocean tides.');
  await expect(page.locator('[data-message-stream]')).toBeEmpty();
});

test('reviews a reachable alternate model before changing the public destination', async ({ page, baseURL }) => {
  await localOnly(page, baseURL); await installFixture(page, 'light');
  const review = page.locator('[data-review-shared-model]');
  const picker = page.locator('[data-model-picker]'), apply = page.locator('[data-change-model]');
  const opener = page.locator('[data-open-model]');
  const alternateName = await page.evaluate(async () => {
    const { CANONICAL_CHAT_MODELS } = await import('/host/chat-session.js');
    const { modelVariantLabel } = await import('/ui/components/model-select.js');
    return modelVariantLabel(CANONICAL_CHAT_MODELS[1]);
  });
  await chooseComputer(page, 'network');
  const originalName = await opener.getAttribute('data-composer-model-name');
  expect(originalName).toBeTruthy();
  expect(originalName).not.toBe(alternateName);
  await page.evaluate(() => window.firstVisitor.alternate(false));
  await expect(review).toBeHidden();
  await page.evaluate(() => window.firstVisitor.alternate(true));
  await expect(review).toBeVisible();
  await review.click();
  await expect(picker).toBeVisible();
  await expect(opener).toHaveText(originalName);
  await expect(opener).toHaveAttribute('data-availability', 'unavailable');
  await page.evaluate(() => window.firstVisitor.alternate(false));
  await expect(apply).toBeDisabled();
  await page.locator('[data-model-picker-close]').click();
  await page.evaluate(() => window.firstVisitor.alternate(true));
  await review.click(); await apply.click();
  await expect(picker).toBeHidden();
  await expect(opener).toHaveAttribute('data-composer-model-source', 'Contributors');
  await expect(opener).toHaveAttribute('data-availability', 'ready');
  await expect(page.locator('[data-composer-model-name]')).toHaveAttribute('data-composer-model-name', alternateName);
  await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
});

for (const [theme, width, height] of [['light', 1440, 1000], ['light', 390, 844], ['dark', 390, 844]]) {
  test(`${theme} ${width}px download, unknown total, cancellation and late peer controls`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height }); await localOnly(page, baseURL); await installFixture(page, theme);
    // On automatic placement the download is optional inside Answer on; a late network peer can still answer.
    await allowOpenNetwork(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const download = page.locator('[data-model-picker] :is([data-optional-download], [data-answer-action="download"])');
    const cancel = page.locator('[data-cancel-download]');
    await expect(page.locator('[data-composer-area] [data-optional-download]')).toHaveCount(0);
    const picker = page.locator('[data-open-model]');
    const toolbar = page.locator('[data-composer-toolbar]');
    const send = toolbar.locator('[data-composer-send]');
    await expect(page.locator('[data-prompt-disclosure]')).toHaveCount(0);
    expect(Math.abs((await picker.boundingBox()).y - (await send.boundingBox()).y)).toBeLessThan(4);
    await page.screenshot({ path: info.outputPath('empty.png') });
    await picker.click(); await expect(download).toBeVisible();
    const startDownload = async () => {
      await download.click(); await expect(page.locator('[data-download-confirm]')).toBeEnabled();
      await page.locator('[data-download-confirm]').click();
      const closePicker = page.locator('[data-model-picker-close]');
      if (await closePicker.isVisible()) await closePicker.click();
      await expect(cancel).toBeVisible();
    };
    await startDownload();
    await expect.poll(() => page.evaluate(() => window.firstVisitor.ready())).toBe(true);
    await page.evaluate(() => window.firstVisitor.progress(null));
    await expect(page.locator('[data-acquisition-progress]')).not.toHaveAttribute('value');
    await expect(page.locator('[data-acquisition-status]')).not.toContainText('%');
    await page.evaluate(() => window.firstVisitor.progress(120000000));
    await expect(page.locator('[data-acquisition-status]')).toContainText('25%');
    await page.screenshot({ path: info.outputPath('downloading.png') });
    await cancel.click();
    await page.screenshot({ path: info.outputPath('interrupted.png') });
    await picker.click(); await expect(download).toBeVisible();
    await startDownload();
    await expect.poll(() => page.evaluate(() => window.firstVisitor.ready())).toBe(true);
    await page.evaluate(() => window.firstVisitor.peer());
    await expect(page.locator('[data-composer-send]')).toBeEnabled(); await expect(cancel).toBeVisible();
    await page.evaluate(() => window.firstVisitor.complete());
    await expect(cancel).toBeHidden();
    await page.screenshot({ path: info.outputPath('completed.png') });
    const dimensions = await page.locator('[data-composer-area]').boundingBox();
    expect(dimensions.x).toBeGreaterThanOrEqual(0); expect(dimensions.x + dimensions.width).toBeLessThanOrEqual(width + 1);
  });
}

  });

  test.describe("product-bootstrap-recovery", () => {


async function gate(page, name, origin) {
  await page.goto(origin);
  const contact = await page.evaluate(async name => {
    const mesh = await import('/tests/fixtures/public-mesh-failover-peer.js');
    window.mesh = mesh;
    return mesh.start(name, '', null);
  }, name);
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: limits.maxMessageBytes });
  await once(server, 'listening');
  let socket = null, requester = null, admissions = 0;
  await page.exposeFunction('deliverInvitation', envelope => {
    if (envelope.record.body.to !== requester) throw new Error('Bootstrap reply recipient changed');
    socket.send(JSON.stringify({ type: 'signal', envelope }));
    return true;
  });
  server.on('connection', client => {
    client.on('message', async data => {
      try {
        const message = JSON.parse(data);
        if (message.type === 'contact' && !socket && message.contact?.body?.roomId === policy.publicRoomId) {
          socket = client; requester = message.contact.body.peerId; admissions++;
          client.send(JSON.stringify({ type: 'contact', contact }));
        } else if (client === socket && message.type === 'signal' && message.envelope?.record.body.from === requester
          && message.envelope.record.body.to === name) {
          await page.evaluate(envelope => window.mesh.receive(envelope), message.envelope);
        } else { client.close(1008); }
      } catch { client.close(1008); }
    });
    client.on('close', () => { if (socket === client) { requester = null; socket = null; } });
  });
  return { entry: { id: name, url: 'ws://127.0.0.1:' + server.address().port, expectedParticipantId: contact.body.participantId },
    admissions: () => admissions, async close() {
      for (const client of server.clients) client.terminate();
      if (server.address()) await new Promise(resolve => server.close(resolve));
      await page.context().close();
    } };
}

test('a Poolday requester automatically reacquires a signed introduction after losing its only peer', async ({ browser }) => {
  test.setTimeout(125000);
  let routes = [];
  const app = express();
  app.get('/', (_req, res) => res.send('<!doctype html><title>Poolday bootstrap test</title>'));
  app.get('/shared/config/swarm-bootstrap.json', (_req, res) => res.json({ ...policy, introductionRoutes: routes,
    signalingUrl: 'ws://127.0.0.1:1/swarm', rtcConfigUrl: 'http://127.0.0.1:1/rtc-config' }));
  app.use('/packages/reploid/src', express.static('packages/reploid/src'));
  app.use('/vendor/doppler', express.static('shared/vendor/doppler'));
  for (const root of ['shared', 'apps/poolday', 'tests/fixtures']) app.use('/' + root, express.static(root));
  const host = app.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const origin = 'http://127.0.0.1:' + host.address().port;
  const gates = [];
  const requester = await browser.newContext();
  try {
    for (const name of ['laptop', 'alternate']) {
      const context = await browser.newContext();
      gates.push(await gate(await context.newPage(), name, origin));
    }
    routes = gates.map(item => item.entry);
    const page = await requester.newPage();
    await page.goto(origin);
    await page.evaluate(async () => {
      window.REPLOID_POOL_RTC_CONFIG = { iceServers: [] };
      const { createProductSession } = await import('/apps/poolday/host/product-session.js');
      window.product = await createProductSession({ storage: localStorage });
    });
    const peers = () => page.evaluate(() => window.product.swarm.getTrainingPeers().map(peer => peer.id));
    await expect.poll(peers, { timeout: 15000 }).toEqual(['laptop']);
    expect(gates[1].admissions()).toBe(0);
    await gates[0].close();
    await expect.poll(peers, { timeout: 90000, intervals: [100] }).toEqual([]);
    await expect.poll(peers, { timeout: 15000 }).toEqual(['alternate']);
    expect(gates[1].admissions()).toBe(1);
    await page.evaluate(() => window.product.close());
  } finally {
    await requester.close();
    await Promise.all(gates.map(item => item.close()));
    host.closeAllConnections();
    await new Promise(resolve => host.close(resolve));
  }
});

  });

  test.describe("@ui workspace-navigation", () => {


for (const [width, height] of [[1440, 900], [1280, 720]]) {
  test(`workspace navigation, keyboard and history at ${width}px`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height });
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto(privateRoom('workspace-navigation'));
    // The address names no page, so Mesh opens. Chat is one press away.
    const mesh = page.getByRole('heading', { name: 'Mesh', level: 1 });
    await expect(mesh).toBeVisible();
    const rail = page.getByRole('navigation', { name: 'Workspace destinations' });
    await expect(rail.getByRole('link')).toHaveText(['Mesh', 'Jobs', 'Chat', 'Settings']);
    await expect(rail.getByRole('link', { name: 'Mesh' })).toHaveAttribute('aria-current', 'page');
    await navigateWorkspace(page, 'chat');
    await expect(page).toHaveURL(/view=chat/);
    const input = page.locator('[data-composer-input]');
    await expect(input).toBeVisible();
    await input.fill('Keep my draft');

    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await expect(menu).toHaveCount(0);
    await expect(rail.getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page');

    const threads = await workspaceControl(page, 'threads');
    await threads.press('Enter');
    const threadPanel = page.locator('[data-threads-dialog]');
    await expect(threadPanel).toBeVisible();
    await expect(threadPanel.locator('h2')).toBeFocused();
    await expect(page).toHaveURL(/view=threads/);
    await expect(threadPanel.locator('[data-new-thread]')).toBeVisible();
    {
      // Threads is a pane in its own column: the header stays above both, and neither covers the other.
      const layout = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const bar = box('nav.pool-workspace-bar'), pane = box('[data-threads-dialog]'), main = box('.pool-workspace-main');
        return { barWide: bar.width > bar.height * 4, below: pane.top >= bar.bottom && main.top >= bar.bottom, beside: pane.right <= main.left };
      });
      expect(layout).toEqual({ barWide: true, below: true, beside: true });
    }
    await page.keyboard.press('Escape');
    await expect(threadPanel).toBeHidden();
    await expect(page.locator('[data-toggle-thread-rail]:visible')).toBeFocused();
    await expect(input).toHaveValue('Keep my draft');

    await navigateWorkspace(page, 'jobs');
    await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
    await expect(input).toBeHidden();
    await navigateWorkspace(page, 'computers');
    await expect(mesh).toBeVisible();
    await expect(page.locator('[data-computers-heading="network"]')).toBeVisible();
    await selectComputersTab(page, 'contribute');
    await expect(page.locator('[data-toggle-contribution]')).toBeInViewport();
    await selectComputersTab(page, 'devices');
    const pairing = page.locator('[data-owner-pairing]');
    await pairing.locator(':scope > summary').click();
    await expect(pairing.getByLabel('Pairing link', { exact: true })).toBeVisible();
    const settings = await workspaceControl(page, 'settings');
    await settings.press('Enter');
    await expect(page).toHaveURL(/view=settings/);
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await page.goBack();
    await expect(page.locator('h1[data-computers-heading="devices"]')).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await navigateWorkspace(page, 'chat');
    await expect(input).toHaveValue('Keep my draft');

    // Opening a model still has its own dialog and leaves the navigation closed.
    await page.locator('[data-open-model]').click();
    const picker = page.locator('[data-model-picker]');
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(input).toHaveValue('Keep my draft');
    await expect(page.locator('[data-wordmark]:visible svg').first()).toBeVisible();
    // Docs left the desktop chat canvas in c28b91a5e; the Developer Guide test below opens it from Settings > Advanced.
    await page.screenshot({ path: info.outputPath(`workspace-${width}.png`), animations: 'disabled' });
  });
}

for (const [width, height] of [[390, 844], [320, 740]]) {
  const start = async (page, baseURL, path) => {
    await page.setViewportSize({ width, height });
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto(path);
  };

  test(`phone: a bottom bar holds Mesh, Jobs, Chat and Settings, and Chat holds its threads at ${width}px`, async ({ page, baseURL }, info) => {
    await start(page, baseURL, privateRoom('phone-tabs'));
    const mesh = page.getByRole('heading', { name: 'Mesh', level: 1 });
    await expect(mesh).toBeVisible();
    expect(Math.round((await mesh.boundingBox()).x)).toBe(16);
    const header = page.locator('[data-chat-rail-toolbar]');
    const tabs = page.getByRole('navigation', { name: 'Workspace destinations' });
    await expect(tabs.getByRole('link')).toHaveText(['Mesh', 'Jobs', 'Chat', 'Settings']);
    await expect(tabs.getByRole('link', { name: 'Mesh' })).toHaveAttribute('aria-current', 'page');
    // Every destination is a thumb-sized target on the bottom edge, and none is under a menu.
    const bar = await tabs.boundingBox();
    expect([Math.round(bar.x), Math.round(bar.width), Math.round(bar.y + bar.height)]).toEqual([0, width, height]);
    for (const link of await tabs.getByRole('link').all()) {
      const target = await link.boundingBox();
      expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveCount(0);
    await expect(header.getByRole('button')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('mesh.png'), animations: 'disabled' });

    // Threads belong to Chat: their button is in the header only while Chat shows.
    await navigateWorkspace(page, 'chat');
    const input = page.locator('[data-composer-input]');
    await input.fill('Keep my draft');
    const threads = header.getByRole('button');
    const drawer = page.locator('[data-threads-dialog]');
    await expect(threads).toHaveCount(1);
    await expect(threads).toHaveAccessibleName('Threads');
    const threadsBox = await threads.boundingBox();
    expect(Math.min(threadsBox.width, threadsBox.height)).toBeGreaterThanOrEqual(44);
    expect(threadsBox.y).toBeLessThan(60);
    const composer = await page.locator('[data-composer-area]').boundingBox();
    expect(composer.y).toBeGreaterThan(threadsBox.y + threadsBox.height);
    expect(composer.y + composer.height).toBeLessThanOrEqual(bar.y);
    expect(Math.round(composer.x)).toBe(16);

    await threads.press('Enter');
    await expect(drawer).toBeVisible();
    await expect(threads).toHaveAttribute('aria-expanded', 'true');
    await expect(drawer.getByRole('heading')).toBeFocused();
    expect(await drawer.evaluate(node => {
      const style = getComputedStyle(node);
      return [style.paddingLeft, style.paddingRight, style.animationName, style.backdropFilter];
    })).toEqual(['16px', '16px', 'none', 'none']);
    // It takes the page's place, between the header and the bottom bar; the page beneath leaves the tab order.
    await expect(page.locator('.pool-workspace-main')).toHaveAttribute('inert', '');
    const headerBox = await header.boundingBox();
    await expect(drawer.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
    await expect(drawer.locator('[data-thread-panel] > :first-child')).toHaveAttribute('data-new-thread', '');
    await expect.poll(async () => {
      const box = await drawer.boundingBox();
      return box && [Math.round(box.x), Math.round(box.width), box.y >= headerBox.y + headerBox.height, box.y + box.height <= bar.y];
    }).toEqual([16, width - 32, true, true]);
    expect(await drawer.evaluate(node => {
      const nodes = ['[data-new-thread]', '[data-thread-list]', '[data-show-archived]'].map(selector => node.querySelector(selector));
      return nodes.every((item, index) => !index || !!(nodes[index - 1].compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING));
    })).toBe(true);
    await page.screenshot({ path: info.outputPath('drawer.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(threads).toBeFocused();
    await expect(input).toHaveValue('Keep my draft');

    // Back goes to the page before, never to an open drawer.
    await navigateWorkspace(page, 'jobs');
    await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
    await navigateWorkspace(page, 'computers');
    await expect(mesh).toBeVisible();
    await navigateWorkspace(page, 'settings');
    const settings = page.getByRole('heading', { name: 'Settings', level: 1 });
    await expect(settings).toBeVisible();
    await expect(mesh).toHaveCount(0);
    await page.goBack();
    await expect(mesh).toBeVisible();
    await expect(drawer).toBeHidden();
    await page.goForward();
    await expect(settings).toBeVisible();
    await page.reload();
    await expect(settings).toBeVisible();

    await navigateWorkspace(page, 'chat');
    await expect(input).toHaveValue('Keep my draft');
    await expect(tabs.getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test(`phone: with no saved threads, leaving and returning keeps the first unsent draft at ${width}px`, async ({ page, baseURL }) => {
    await start(page, baseURL, `${privateRoom('phone-first-draft')}&view=chat`);
    const input = page.locator('[data-composer-input]');
    await input.fill('My very first message');
    for (const view of ['computers', 'jobs', 'settings']) {
      await navigateWorkspace(page, view);
      await expect(input).toBeHidden();
      await navigateWorkspace(page, 'chat');
      await expect(input).toHaveValue('My very first message');
    }
    // New thread on an unsent first draft does not throw it away, from Chat or on the way back from another page.
    const newChat = page.locator('[data-threads-dialog]').getByRole('button', { name: 'New chat', exact: true });
    await navigateWorkspace(page, 'threads');
    await newChat.click();
    await expect(input).toHaveValue('My very first message');
    await navigateWorkspace(page, 'settings');
    await navigateWorkspace(page, 'threads');
    await newChat.click();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('My very first message');
    await navigateWorkspace(page, 'threads');
    await expect(page.locator('[data-thread-empty]')).toBeVisible();
  });

  test(`phone: specialist pages have the same four destinations at ${width}px`, async ({ page, baseURL }) => {
    await start(page, baseURL, '/ask');
    for (const route of ['/ask', '/compute', '/records', '/examples']) {
      await page.goto(route);
      await page.locator('[data-route-page]').waitFor();
      await expect(page.locator('[data-threads-dialog], [data-header-new-thread]')).toHaveCount(0);
      const tabs = page.getByRole('navigation', { name: 'Workspace destinations' });
      await expect(tabs.getByRole('link')).toHaveText(['Mesh', 'Jobs', 'Chat', 'Settings']);
      await expect(tabs.locator('[aria-current]')).toHaveCount(0);
      await tabs.getByRole('link', { name: 'Chat', exact: true }).click();
      await expect(page.locator('[data-composer-input]')).toBeVisible();
    }
  });
}

test('the destinations move between the bottom bar and the header at the desktop breakpoint, one set at a time', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 800 });
  await page.goto('/examples');
  const destinations = page.getByRole('navigation', { name: 'Workspace destinations' });
  const place = async () => {
    await expect(destinations).toHaveCount(1);
    await expect(destinations.getByRole('link')).toHaveText(['Mesh', 'Jobs', 'Chat', 'Settings']);
    // Between the two there is a moment with neither laid out: poll on, rather than fail on it.
    const box = await destinations.boundingBox();
    return box ? (box.y > 400 ? 'bottom' : 'top') : 'moving';
  };
  await expect.poll(place).toBe('bottom');
  await page.setViewportSize({ width: 761, height: 800 });
  await expect.poll(place).toBe('top');
  await page.setViewportSize({ width: 760, height: 800 });
  await expect.poll(place).toBe('bottom');
});

test('phone with keyboard open: open Details and return via Close and Back with draft intact and pinch-zoom stable', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    let vvHeight = window.innerHeight;
    let vvScale = 1;
    const listeners = { resize: new Set(), scroll: new Set() };
    const fakeVV = {
      get width() { return window.innerWidth; },
      get height() { return vvHeight; },
      get offsetTop() { return 0; },
      get offsetLeft() { return 0; },
      get pageTop() { return 0; },
      get pageLeft() { return 0; },
      get scale() { return vvScale; },
      addEventListener(type, fn) { listeners[type]?.add(fn); },
      removeEventListener(type, fn) { listeners[type]?.delete(fn); },
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fakeVV });
    window.__setPhoneViewport = ({ height, scale = 1, event = 'resize' }) => {
      vvHeight = height;
      vvScale = scale;
      for (const fn of listeners[event] ?? []) fn(new Event(event));
    };
  });
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto(`${privateRoom('phone-details-keyboard')}&view=chat`);

  const input = page.locator('[data-composer-input]');
  await expect(input).toBeVisible();
  await input.click();
  await page.evaluate(() => window.__setPhoneViewport({ height: 440, event: 'scroll' }));
  await expect(page.locator('.pool-workspace')).toHaveAttribute('data-compact', '');
  // The bottom bar gives its room to the keyboard and the composer.
  await expect(page.getByRole('navigation', { name: 'Workspace destinations' })).toHaveCount(0);
  await input.fill('Follow-up draft with keyboard open');

  const composerFits = await page.evaluate(() => {
    const r = document.querySelector('[data-composer-field]').getBoundingClientRect();
    return { bottom: Math.round(r.bottom), overflowX: document.documentElement.scrollWidth > window.innerWidth };
  });
  expect(composerFits.bottom).toBeLessThanOrEqual(440);
  expect(composerFits.overflowX).toBe(false);

  // Pinch-zoom must not shrink the workspace frame.
  await page.evaluate(() => window.__setPhoneViewport({ height: 220, scale: 2, event: 'resize' }));
  const frameHeightAfterZoom = await page.evaluate(() => Math.round(document.querySelector('.pool-workspace').getBoundingClientRect().height));
  expect(frameHeightAfterZoom).toBe(440);
  await page.evaluate(() => window.__setPhoneViewport({ height: 440, scale: 1, event: 'resize' }));

  // Open Details while keyboard is open; header, Close button, and body stay inside the 440px viewport.
  await page.evaluate(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'conversation');
    window.history.pushState(null, '', url.pathname + url.search);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  const detailsDialog = page.locator('dialog[open][data-inspector-pane="conversation"]');
  await expect(detailsDialog).toBeVisible();
  const sheetBounds = await page.evaluate(() => {
    const d = document.querySelector('dialog[open][data-inspector-pane="conversation"]').getBoundingClientRect();
    const close = document.querySelector('dialog[open] [data-dialog-close]').getBoundingClientRect();
    return { top: Math.round(d.top), bottom: Math.round(d.bottom), closeBottom: Math.round(close.bottom), overflowX: document.documentElement.scrollWidth > window.innerWidth };
  });
  expect(sheetBounds.top).toBeGreaterThanOrEqual(0);
  expect(sheetBounds.bottom).toBeLessThanOrEqual(440);
  expect(sheetBounds.closeBottom).toBeLessThanOrEqual(440);
  expect(sheetBounds.overflowX).toBe(false);

  // Closing Details returns to Chat with the draft intact.
  await detailsDialog.locator('[data-dialog-close]').click();
  await expect(detailsDialog).toHaveCount(0);
  await expect(input).toHaveValue('Follow-up draft with keyboard open');

  // Re-opening Details and pressing browser Back also returns cleanly with the draft intact.
  await page.evaluate(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'conversation');
    window.history.pushState(null, '', url.pathname + url.search);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(detailsDialog).toBeVisible();
  await page.goBack();
  await expect(detailsDialog).toHaveCount(0);
  await expect(input).toHaveValue('Follow-up draft with keyboard open');
});

test('changed workspace modules pass the Verification Worker', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  const result = await page.evaluate(async () => {
    // The host decisions and model modules the React workspace renders (its built entry bundles the framework).
    const paths = ['/host/decisions/conversation-controller.js', '/host/decisions/model-choices.js',
      '/ui/pool-home/model-providers.js', '/ui/pool-home/model-adapters.js'];
    const snapshot = Object.fromEntries(await Promise.all(paths.map(async path => [path, await (await fetch(path)).text()])));
    return new Promise((resolve, reject) => {
      const worker = new Worker('/core/verification-worker.js');
      const timer = setTimeout(() => { worker.terminate(); reject(Error('Verification timeout')); }, 15000);
      worker.onmessage = event => { clearTimeout(timer); worker.terminate(); resolve(event.data); };
      worker.onerror = event => { clearTimeout(timer); worker.terminate(); reject(Error(event.message)); };
      worker.postMessage({ type: 'VERIFY', snapshot });
    });
  });
  expect(result.passed, JSON.stringify(result)).toBe(true);
});

test('Examples links to product routes and the former Mesh Lab is gone', async ({ page }) => {
  await page.goto('/examples' + privateRoom('live-examples').slice(1));
  await expect(page.getByRole('link', { name: 'Mesh Lab', exact: true })).toHaveCount(0);
  expect((await page.request.get('/mesh-lab.html')).status()).toBe(404);
});

test('1280px Settings and Threads panels keep their box and row alignment while controls change', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const origin = new URL(baseURL).origin;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('reploid.auto-download.v1', 'off'));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  const watchBox = locator => locator.evaluate(node => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    const box = () => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
    const watch = window.__poolBoxWatch = { first: box(), worst: 0, running: true };
    const tick = () => {
      if (!watch.running) return;
      watch.worst = Math.max(watch.worst, ...box().map((v, i) => Math.abs(v - watch.first[i])));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    resolve();
  }))));
  const boxChange = () => page.evaluate(() => { const w = window.__poolBoxWatch; w.running = false; return w.worst; });
  const misalignedRows = root => root.evaluate(scope => {
    const centre = rect => (rect.top + rect.bottom) / 2;
    const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const problems = [];
    for (const row of scope.querySelectorAll('.pool-option, .pool-toggle-row, .pool-action-row')) {
      if (!visible(row)) continue;
      const rect = row.getBoundingClientRect(), style = getComputedStyle(row);
      const middle = (rect.top + parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth) + rect.bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth)) / 2;
      for (const child of row.children) {
        if (child.matches('input') || !visible(child)) continue;
        const offset = Math.abs(centre(child.getBoundingClientRect()) - middle);
        if (offset > 1) problems.push(`${row.textContent.trim().slice(0, 40)}: ${offset.toFixed(1)}px off centre`);
      }
    }
    return problems;
  });

  await page.goto('/?view=settings');
  const settings = page.locator('[data-inspector-pane="settings"]');
  await expect(settings).toBeVisible();
  await page.waitForTimeout(500);
  await settings.locator('[data-pool-theme-choice=dark]').check();
  await settings.locator('[data-pool-theme-choice=light]').check();
  await settings.locator('[data-settings-advanced] > summary').click();
  await page.waitForTimeout(300);
  expect(await misalignedRows(settings)).toEqual([]);

  await page.goto('/?view=threads');
  const threads = page.locator('[data-threads-dialog]');
  await expect(threads).toBeVisible();
  await watchBox(threads);
  await page.waitForTimeout(500);
  await page.locator('[data-show-archived]').click();
  await page.waitForTimeout(300);
  expect(await boxChange()).toBe(0);
  expect(await misalignedRows(threads)).toEqual([]);
});

test('main page displays REPLOID vector branding and links to the Developer Guide (/docs)', async ({ page }) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    const wordmarkSvg = page.locator('[data-wordmark]:visible svg.pool-wordmark-svg').first();
    await expect(wordmarkSvg).toBeVisible();
    const brandImage = wordmarkSvg.locator('image');
    await expect(brandImage).toBeVisible();
    const faviconUrl = await page.locator('link[rel="icon"]').evaluate(link => link.href);
    const brandUrl = await brandImage.evaluate(image => new URL(image.href.baseVal, document.baseURI).href);
    expect(brandUrl).toBe(faviconUrl);
    expect((await page.request.get(brandUrl)).ok()).toBe(true);

    // Docs is in Settings > Advanced at every width.
    await navigateWorkspace(page, 'settings');
    await page.locator('[data-settings-advanced] > summary').click();
    const docsLink = page.locator('[data-open-docs]:visible').first();
    await expect(docsLink).toHaveAttribute('href', '/docs');
    await docsLink.click();
    await expect(page).toHaveURL(/\/docs$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('[data-wordmark] svg.pool-wordmark-svg')).toBeVisible();
    await expect(page.locator('[data-doc-section]')).toHaveCount(8);
    await expect(page.locator('[data-doc-section] pre').first()).toBeVisible();
    await expect(page.locator('[data-docs-open-app]')).toHaveAttribute('href', '/');
    await expect(page.locator('[data-docs-open-design]')).toHaveAttribute('href', '/design');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
  }
});

  });

// Each surface runs on a tree that holds only its own files, the shared code and the library: Poolday
// without self/, Zero and X without apps/poolday/. A request for a file of the other surface fails,
// a runtime dependency that static import checks can miss.
const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url));
const POOLDAY = { name: 'Poolday', roots: ['apps/poolday', 'shared', LIBRARY_ROOT], foreign: 'self' };
const AGENT = { name: 'Zero and X', roots: ['self', 'shared', LIBRARY_ROOT], foreign: 'apps/poolday' };

let surfaceTree;
let surfaceServer;

/** Serves one surface's roots on its own port for the length of a test; returns its origin. */
async function serve(surface, port) {
  surfaceTree ||= await openBrowserTree();
  surfaceServer = spawn(process.execPath, ['tests/helpers/browser-tree-server.js', String(port), surface.roots.join(',')],
    { cwd: REPOSITORY, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    surfaceServer.stdout.on('data', chunk => String(chunk).includes('fixture on') && resolve());
    surfaceServer.once('exit', code => reject(new Error(`${surface.name} tree server exited ${code}`)));
  });
  return `http://127.0.0.1:${port}`;
}

/** Records every request this page makes for a file that only the other surface's root serves. */
function watchForeign(page, surface) {
  const foreign = [];
  page.on('request', request => {
    const served = decodeURIComponent(new URL(request.url()).pathname).replace(/^\/+/, '');
    if (served && surfaceTree.has(served) && surfaceTree.owner(served) === surface.foreign) foreign.push(served);
  });
  return foreign;
}

test.describe('@ui surface trees', () => {
  test.afterEach(() => surfaceServer?.kill('SIGTERM'));

  test('Poolday runs without self/', async ({ page }) => {
    const origin = await serve(POOLDAY, 8781);
    const foreign = watchForeign(page, POOLDAY);
    for (const route of ['/compute', '/docs', '/']) {
      await page.goto(origin + route);
      await expect(page.locator('body')).not.toBeEmpty();
    }
    await expect(page.locator('[data-computers-heading="network"]')).toBeVisible();
    for (const view of ['jobs', 'settings', 'chat']) await navigateWorkspace(page, view);
    await expect(page.locator('[data-composer-input]')).toBeVisible();
    expect(foreign).toEqual([]);
  });

  const AGENT_CASES = [
    { name: 'Zero', route: '/zero', port: 8782, ready: page => expect(page.locator('.zero-capsule h1')).toHaveText('Zero') },
    { name: 'X at spark', route: '/x', port: 8783, ready: page => expect(page.locator('.zero-capsule h1')).toHaveText('X') },
    { name: 'X upgraded to reflection', route: '/x', port: 8784, upgrade: 'reflection', ready: awakenWithoutGoal }
  ];
  for (const agentCase of AGENT_CASES) {
    test(`${agentCase.name} runs without apps/poolday/`, async ({ page }, testInfo) => {
      const origin = await serve(AGENT, agentCase.port);
      const foreign = watchForeign(page, AGENT);
      const instanceId = sanitizeInstanceId(`surface-tree-${agentCase.port}-${testInfo.project.name}-${Date.now()}`);
      if (agentCase.upgrade) await selectLabUpgradeBeforeBoot(page, instanceId, agentCase.upgrade);
      await bootRouteWithServiceWorker(page, origin + agentCase.route, instanceId);
      await agentCase.ready(page);
      expect(foreign).toEqual([]);
    });
  }
});
