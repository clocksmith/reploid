/** Every dialog's footer stays above the system navigation bar and the keyboard, with a body that scrolls. No GPU. */
import { test, expect } from "@playwright/test";

export function register() {
  test.describe("sheet-viewport", () => {


const geometry = page => page.locator('dialog[open]').evaluate(dialog => {
  const box = node => node.getBoundingClientRect();
  const actions = [...dialog.querySelectorAll('.pool-dialog-footer button')].map(box);
  const body = dialog.querySelector('.pool-dialog-body');
  return { top: box(dialog).top, lastAction: Math.max(...actions.map(rect => rect.bottom)), smallest: Math.min(...actions.map(rect => rect.height)),
    bodyScrolls: body.scrollHeight <= body.clientHeight + 1 || getComputedStyle(body).overflowY === 'auto', bodyHeight: box(body).height };
});

for (const [width, height, inset] of [[412, 915, 48], [390, 664, 34], [320, 568, 48]]) {
  test(`the footer clears a ${inset}px navigation bar at ${width}x${height}, with Advanced open`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset, bottomMax: inset } });
    await page.goto('/');
    await page.locator('[data-open-privacy]').click();
    const dialog = page.locator('[data-privacy-dialog]');
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: info.outputPath('closed.png'), animations: 'disabled' });
    await dialog.locator('[data-privacy-detail] > summary').click();
    await page.waitForTimeout(250);
    const seen = await geometry(page);
    expect(seen.top).toBeGreaterThanOrEqual(0);
    expect(seen.lastAction).toBeLessThanOrEqual(height - inset);
    expect(seen.smallest).toBeGreaterThanOrEqual(44);
    expect(seen.bodyScrolls).toBe(true);
    expect(seen.bodyHeight).toBeGreaterThan(80);
    for (const action of ['[data-privacy-cancel]', '[data-privacy-apply]']) {
      expect(await dialog.locator(action).evaluate(node => { const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2)); })).toBe(true);
    }
    await page.screenshot({ path: info.outputPath('advanced.png'), animations: 'disabled' });
  });
}

test('the sheet rises above a keyboard that covers the page without resizing it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('[data-open-privacy]').click();
  await expect(page.locator('[data-privacy-dialog]')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 500 });
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => (await geometry(page)).lastAction).toBeLessThanOrEqual(500);
  expect((await geometry(page)).top).toBeGreaterThanOrEqual(0);
});

test('"Who can read it?" answers first, offers one audience control and keeps the rest in Advanced', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('[data-open-privacy]').click();
  const dialog = page.locator('[data-privacy-dialog]');
  await expect(dialog.getByRole('heading')).toHaveText(['Who can read it?']);
  await expect(dialog.locator('[data-privacy-answer]')).toHaveText(/can read|could read|Nothing leaves/);
  await expect(dialog.getByRole('switch')).toHaveCount(2);
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  for (const gone of [/who may run it/i, 'Standard', /Unavailable options/]) await expect(dialog.getByText(gone)).toHaveCount(0);
  const left = await dialog.evaluate(node => ['[data-privacy-answer]', '[data-device-only-choice] .pool-row-title', '[data-participant-choices] .pool-row-title', '[data-privacy-detail] > summary .pool-row-title, [data-privacy-detail] > summary']
    .map(selector => { const target = node.querySelector(selector); const range = document.createRange(); range.selectNodeContents(target); return Math.round(range.getBoundingClientRect().left); }));
  expect(Math.max(...left) - Math.min(...left)).toBeLessThanOrEqual(1);
  // The answer follows what is staged, before Apply. Unavailable split routes are not controls.
  await dialog.locator('[data-privacy-detail] > summary').click();
  await expect(dialog.getByRole('radio')).toHaveCount(3);
  await expect(dialog.locator('[data-privacy-route][value=split-local-edges]')).toHaveCount(0);
  await dialog.locator('[data-privacy-route][value=local]').check();
  await expect(dialog.locator('[data-privacy-answer]')).toHaveText('Nothing leaves this device.');
  await dialog.locator('[data-privacy-route][value=auto]').check();
  await expect(dialog.locator('[data-privacy-answer]')).toHaveText(/can read|could read/);
});

  });
}
