import { test, expect } from '@playwright/test';
import { privateRoom } from '../fixtures/current-contribution.js';
import { navigateWorkspace, workspaceControl } from '../fixtures/workspace-navigation.js';

for (const [width, height] of [[1440, 900], [1280, 720], [390, 844], [320, 740]]) {
  test(`workspace navigation, keyboard and history at ${width}px`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height });
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto(privateRoom('workspace-navigation'));
    const input = page.locator('[data-composer-input]');
    await expect(input).toBeVisible();
    await input.fill('Keep my draft');

    const mobile = width <= 760;
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    const links = page.locator('[data-workspace-view]:not([data-toggle-thread-rail]):visible');
    if (mobile) {
      await expect(menu).toBeVisible();
      await expect(links).toHaveCount(0);
      const bottomNavigation = await page.evaluate(() => {
        const bounds = document.querySelector('nav.pool-workspace-bar')?.getBoundingClientRect();
        return !!bounds?.height && bounds.top > innerHeight / 2;
      });
      expect(bottomNavigation).toBe(false);
      const bounds = await menu.boundingBox();
      expect(bounds.x).toBeLessThan(width / 4);
      expect(bounds.y).toBeLessThan(60);
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      const url = page.url();
      await menu.press('Enter');
      await expect(page.getByRole('link', { name: 'Computers', exact: true })).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.locator('[data-workspace-view]:focus')).toBeVisible();
      const options = await links.evaluateAll(items => items.map(item => item.dataset.workspaceView));
      expect(options.sort()).toEqual(['chat', 'computers', 'settings']);
      await expect(page.getByRole('link', { name: 'Threads', exact: true })).toBeVisible();
      const current = page.getByRole('link', { name: 'Chat', exact: true });
      await expect(current).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', /view=settings/);
      await page.keyboard.press('Escape');
      await expect(links).toHaveCount(0);
      await expect(menu).toBeFocused();
      expect(page.url()).toBe(url);
      await menu.click();
      await input.click();
      await expect(links).toHaveCount(0);
    } else {
      await expect(menu).toHaveCount(0);
      const rail = page.getByRole('navigation', { name: 'Workspace destinations' });
      await expect(rail.getByRole('link')).toHaveCount(3);
      await expect(rail.getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page');
    }

    const threads = await workspaceControl(page, 'threads');
    await threads.press('Enter');
    const threadPanel = page.locator('[data-threads-dialog]');
    await expect(threadPanel).toBeVisible();
    await expect(threadPanel.locator('h2')).toBeFocused();
    await expect(page).toHaveURL(/view=threads/);
    await expect(threadPanel.locator('[data-new-thread]')).toBeVisible();
    if (!mobile) {
      // Threads is a pane in its own column: the header stays above both, and neither covers the other.
      const layout = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const bar = box('nav.pool-workspace-bar'), pane = box('[data-threads-dialog]'), main = box('.pool-workspace-main');
        return { barWide: bar.width > bar.height * 4, below: pane.top >= bar.bottom && main.top >= bar.bottom, beside: pane.right <= main.left };
      });
      expect(layout).toEqual({ barWide: true, below: true, beside: true });
    }
    if (mobile) {
      await menu.press('Enter');
      const openThreads = page.getByRole('link', { name: 'Threads', exact: true });
      await expect(openThreads).toHaveAttribute('aria-expanded', 'true');
      await expect(openThreads).toHaveAttribute('aria-controls', 'workspace-threads');
      await expect(page.locator('[data-workspace-view][aria-current="page"]:visible')).toHaveCount(1);
      await expect(page.getByRole('link', { name: 'Chat', exact: true })).toHaveAttribute('aria-current', 'page');
      await page.keyboard.press('Escape');
      await expect(threadPanel).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(threadPanel).toBeHidden();
    await expect(mobile ? menu : page.locator('[data-toggle-thread-rail]:visible')).toBeFocused();
    await expect(input).toHaveValue('Keep my draft');

    await navigateWorkspace(page, 'computers');
    await expect(page.getByRole('heading', { name: 'Computers', level: 1 })).toBeVisible();
    // This device's contribution switches come first and are reachable without opening anything.
    await expect(page.locator('[data-toggle-contribution]')).toBeInViewport();
    const pairing = page.locator('[data-owner-pairing]');
    await pairing.locator(':scope > summary').click();
    await expect(pairing.getByLabel('Pairing link', { exact: true })).toBeVisible();
    const settings = await workspaceControl(page, 'settings');
    if (mobile) {
      await expect(page.getByRole('link', { name: 'Computers', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('link', { name: 'Threads', exact: true })).toHaveCount(0);
    }
    await settings.press('Enter');
    await expect(page).toHaveURL(/view=settings/);
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Share model files' })).toBeVisible();
    if (mobile) {
      await expect(links).toHaveCount(0);
      await menu.press('Enter');
      await expect(page.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    }
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Computers', level: 1 })).toBeVisible();
    if (mobile) await expect(links).toHaveCount(0);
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
