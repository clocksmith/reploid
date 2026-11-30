// Computers is a full-page workspace on both narrow and wide screens.
import { test, expect } from '@playwright/test';
import { workspaceControl } from '../fixtures/workspace-navigation.js';
import { privateRoom } from '../fixtures/current-contribution.js';

const react = async page => page.addInitScript(() => {
  localStorage.setItem('reploid.auto-download.v1', 'off');
});

async function offline(page, baseURL) {
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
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
    await expect(page).toHaveURL(/view=computers/);
    const panel = pane(page);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Computers', exact: true })).toBeVisible();

    // Connect a desktop opens its link field.
    const pairing = panel.locator('[data-owner-pairing]');
    await pairing.locator(':scope > summary').click();
    await expect(panel.getByLabel('Pairing link')).toBeVisible();
    await panel.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel.locator('[data-owner-pairing-status]')).toHaveText('Paste the pairing link from your desktop, or enter its ID and code by hand.');
    await expect(panel.locator('[data-pairing-manual]')).toHaveAttribute('open', '');

    // Public network: the discovery switch states its connection; external traffic is blocked, so none is found.
    await expect(panel.getByRole('switch', { name: 'Public network' })).toBeVisible();
    await expect(panel.locator('[data-peer-readiness]')).toHaveText('0 computers ready');
    await expect(panel.locator('[data-mesh-invite]')).toHaveText('Copy private invitation');
    const self = panel.locator('[data-insp-device-list] [data-local-roster-computer]');
    await expect(self.locator('[data-computer-name]')).toHaveText('This computer');
    await self.locator('[data-computer-details] > summary').click();
    await expect(self).toContainText('Output tokens served');
    await expect(self).toContainText('Output tokens received');
    await expect(self).toContainText('Verified shard pieces stored');
    await expect(self).toContainText('Adapters ready for inference');

    // This computer: the contribution switches and the models this device could share.
    await panel.locator('[data-production-device] > summary').click();
    await expect(panel.getByRole('switch', { name: 'Answer requests' })).toHaveAttribute('aria-checked', 'true');
    await expect(panel.getByRole('switch', { name: 'Share model files' })).toBeChecked();
    await expect(panel.getByRole('switch', { name: 'Help peers connect' })).toBeVisible();
    await expect(panel.locator('[data-device-usage-scope]')).toContainText('Output tokens from up to the latest');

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
    await panel.locator('[data-production-device] > summary').click();
    await panel.getByRole('switch', { name: 'Help peers connect' }).focus();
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
