import { test, expect } from '@playwright/test';
import { privateRoom } from '../fixtures/current-contribution.js';
import { navigateWorkspace, workspaceControl } from '../fixtures/workspace-navigation.js';

for (const [width, height] of [[1440, 900], [1280, 720]]) {
  test(`workspace navigation, keyboard and history at ${width}px`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height });
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto(privateRoom('workspace-navigation'));
    const input = page.locator('[data-composer-input]');
    await expect(input).toBeVisible();
    await input.fill('Keep my draft');

    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await expect(menu).toHaveCount(0);
    const rail = page.getByRole('navigation', { name: 'Workspace destinations' });
    await expect(rail.getByRole('link')).toHaveCount(3);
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

    await navigateWorkspace(page, 'computers');
    await expect(page.getByRole('heading', { name: 'Computers', level: 1 })).toBeVisible();
    // This device's contribution switches come first and are reachable without opening anything.
    await expect(page.locator('[data-toggle-contribution]')).toBeInViewport();
    const pairing = page.locator('[data-owner-pairing]');
    await pairing.locator(':scope > summary').click();
    await expect(pairing.getByLabel('Pairing link', { exact: true })).toBeVisible();
    const settings = await workspaceControl(page, 'settings');
    await settings.press('Enter');
    await expect(page).toHaveURL(/view=settings/);
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Share model files' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Computers', level: 1 })).toBeVisible();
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

  test(`phone: one drawer holds threads, Computers and Settings at ${width}px`, async ({ page, baseURL }, info) => {
    await start(page, baseURL, privateRoom('phone-drawer'));
    const input = page.locator('[data-composer-input]');
    await input.fill('Keep my draft');
    const header = page.getByRole('navigation', { name: 'Workspace destinations' });
    const menu = header.getByRole('button', { name: 'Menu', exact: true });
    const drawer = page.locator('[data-threads-dialog]');
    // Two actions and no words in the header; nothing at the bottom but the composer.
    await expect(header.getByRole('button')).toHaveCount(2);
    await expect(header).toHaveText('');
    for (const name of ['Menu', 'New thread']) {
      const box = await header.getByRole('button', { name, exact: true }).boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeLessThan(60);
      if (name === 'Menu') expect(box.x).toBeLessThan(width / 4); else expect(box.x + box.width).toBeGreaterThan(width * 0.75);
    }
    const composer = await page.locator('[data-composer-area]').boundingBox();
    expect(height - composer.y - composer.height).toBeLessThanOrEqual(16);

    await menu.press('Enter');
    await expect(drawer).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(drawer.getByRole('heading')).toBeFocused();
    await expect(drawer.locator('[data-new-thread]')).toBeVisible();
    await expect(drawer.locator('.pool-drawer-footer').getByRole('link')).toHaveText(['Computers', 'Settings']);
    expect(await drawer.evaluate(node => {
      const nodes = ['[data-new-thread]', '[data-thread-list]', '[data-show-archived]', '.pool-drawer-footer'].map(selector => node.querySelector(selector));
      return nodes.every((item, index) => !index || !!(nodes[index - 1].compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING));
    })).toBe(true);
    await page.screenshot({ path: info.outputPath('drawer.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(input).toHaveValue('Keep my draft');

    // The drawer opens over any page and leaves it beneath.
    await navigateWorkspace(page, 'computers');
    const computers = page.getByRole('heading', { name: 'Computers', level: 1 });
    await expect(computers).toBeVisible();
    await expect(drawer).toBeHidden();
    await page.screenshot({ path: info.outputPath('computers.png'), animations: 'disabled' });
    await menu.click();
    await expect(page).toHaveURL(/view=computers.*threads=open/);
    await expect(drawer.locator('[data-thread-panel]')).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'Computers' })).toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(computers).toBeVisible();

    // Back goes to the page before, never to an open drawer.
    await navigateWorkspace(page, 'settings');
    const settings = page.getByRole('heading', { name: 'Settings', level: 1 });
    await expect(settings).toBeVisible();
    await page.goBack();
    await expect(computers).toBeVisible();
    await expect(drawer).toBeHidden();
    await page.goForward();
    await expect(settings).toBeVisible();
    await page.reload();
    await expect(settings).toBeVisible();

    await header.getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(input).toHaveValue('Keep my draft');
    await expect(header.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test(`phone: with no saved threads, leaving and returning keeps the first unsent draft at ${width}px`, async ({ page, baseURL }) => {
    await start(page, baseURL, privateRoom('phone-first-draft'));
    const input = page.locator('[data-composer-input]');
    await input.fill('My very first message');
    for (const view of ['computers', 'settings']) {
      await navigateWorkspace(page, view);
      await page.locator('[data-chat-rail-toolbar]').getByRole('button', { name: 'Chat', exact: true }).click();
      await expect(input).toHaveValue('My very first message');
    }
    // New thread on an unsent first draft does not throw it away, from Chat or from another page.
    await page.locator('[data-header-new-thread]').click();
    await expect(input).toHaveValue('My very first message');
    await navigateWorkspace(page, 'settings');
    await page.locator('[data-header-new-thread]').click();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('My very first message');
    await page.locator('[data-workspace-menu]').click();
    await expect(page.locator('[data-thread-empty]')).toBeVisible();
  });

  test(`phone: specialist pages keep their own menu at ${width}px`, async ({ page, baseURL }) => {
    await start(page, baseURL, '/ask');
    for (const route of ['/ask', '/compute', '/records', '/examples']) {
      await page.goto(route);
      await page.locator('[data-route-page]').waitFor();
      await expect(page.locator('[data-threads-dialog], [data-header-new-thread]')).toHaveCount(0);
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      await menu.click();
      const panel = page.locator('[popover]:popover-open');
      await expect(panel.getByRole('link')).toHaveText(['Chat', 'Computers', 'Settings']);
      await panel.getByRole('link', { name: 'Chat', exact: true }).click();
      await expect(page.locator('[data-composer-input]')).toBeVisible();
    }
  });
}

test('a phone menu closes across the desktop breakpoint and stays closed when the window narrows', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 800 });
  await page.goto('/examples');
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  await menu.press('Enter');
  const panel = page.locator('[popover]:popover-open').filter({ has: page.getByRole('link', { name: 'Computers' }) });
  await expect(panel).toBeVisible();
  await page.setViewportSize({ width: 761, height: 800 });
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Chat', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(menu).toBeVisible();
  await expect(page.getByRole('link', { name: 'Chat', exact: true })).toHaveCount(0);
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
  await page.goto(privateRoom('phone-details-keyboard'));

  const input = page.locator('[data-composer-input]');
  await expect(input).toBeVisible();
  await input.click();
  await page.evaluate(() => window.__setPhoneViewport({ height: 440, event: 'scroll' }));
  await expect(page.locator('.pool-workspace')).toHaveAttribute('data-compact', '');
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

test('Examples opens the standalone Mesh Lab and separates provider lookup from projections', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/examples' + privateRoom('mesh-lab').slice(1));
  await page.getByRole('link', { name: 'Mesh Lab', exact: true }).click();
  await expect(page).toHaveURL(/\/mesh-lab\.html$/);

  const mode = page.locator('#mode-note');
  const status = page.getByRole('status');
  const lookup = page.getByRole('button', { name: 'Find provider' });
  await expect(mode).toContainText('Protocol simulation');
  await lookup.click();
  await expect(status).toContainText('Provider found');
  await expect(page.getByRole('cell', { name: 'lookup-hit', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Isolate region' }).click();
  await expect(status).toContainText('Region 1 isolated');
  await page.getByRole('button', { name: 'Heal region 1' }).click();
  await expect(status).toContainText('Partition healed');

  await page.locator('#profile').selectOption('projection');
  await expect(mode).toContainText('Topology only');
  await page.locator('#population').selectOption('10000');
  await expect(page.getByRole('button', { name: 'Step', exact: true })).toBeEnabled();
  await expect(lookup).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
