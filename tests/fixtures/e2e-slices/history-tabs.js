/** One conversation history per browser, in real tabs. No model: nothing is sent. */
import { test, expect } from "@playwright/test";

export function register() {
  test.describe("history-tabs", () => {


const open = async (context, baseURL) => {
  const page = await context.newPage();
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.goto('/');
  await page.locator('[data-composer-input]').waitFor();
  return page;
};
const notice = page => page.locator('[data-history-handover]');
const lockHeld = page => page.evaluate(async () => (await navigator.locks.query()).held.some(lock => lock.name.startsWith('reploid:chat-history:')));
// Headless Chromium keeps every tab visible, so a background tab is simulated with its event.
const show = (page, visible) => page.evaluate(state => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}, visible ? 'visible' : 'hidden');

test('a second tab says so once, and "Use here" switches while keeping the typed draft', async ({ context, baseURL }) => {
  const first = await open(context, baseURL), second = await open(context, baseURL);
  await expect(notice(second)).toContainText('Open in another tab.');
  await second.locator('[data-composer-input]').fill('typed while waiting');
  await expect(second.locator('[data-chat-error]')).toBeEmpty();
  await expect(second.getByText(/Another tab owns/)).toHaveCount(0);
  await second.getByRole('button', { name: 'Use here' }).click();
  await expect(notice(second)).toBeEmpty({ timeout: 20000 });
  await expect(second.locator('[data-composer-input]')).toHaveValue('typed while waiting');
  await expect(notice(first)).toContainText('Moved to another tab.');
});

test('a waiting tab takes over when the other tab closes and keeps the typed draft', async ({ context, baseURL }) => {
  const first = await open(context, baseURL), second = await open(context, baseURL);
  await expect(notice(second)).toContainText('Open in another tab.');
  await second.locator('[data-composer-input]').fill('still here');
  await first.close();
  await expect(notice(second)).toBeEmpty({ timeout: 20000 });
  await expect(second.locator('[data-composer-input]')).toHaveValue('still here');
});

test('an idle background tab lets a new tab open normally, and returning to it shows the newer draft', async ({ context, baseURL }) => {
  const first = await open(context, baseURL);
  await first.locator('[data-composer-input]').fill('older draft');
  await expect.poll(() => lockHeld(first)).toBe(true);
  await show(first, false);
  await expect.poll(() => lockHeld(first)).toBe(false);
  const second = await open(context, baseURL);
  await expect(notice(second)).toBeEmpty();
  await expect(second.locator('[data-composer-input]')).toHaveValue('older draft');
  await second.locator('[data-composer-input]').fill('newer draft');
  await second.waitForTimeout(500);
  await show(second, false);
  await show(first, true);
  await expect(first.locator('[data-composer-input]')).toHaveValue('newer draft', { timeout: 20000 });
  await expect(notice(first)).toBeEmpty();
});

test('a background tab nobody replaced carries on without a reload', async ({ context, baseURL }) => {
  const page = await open(context, baseURL);
  await page.evaluate(() => { window.sameDocument = true; });
  await show(page, false);
  await expect.poll(() => lockHeld(page)).toBe(false);
  await show(page, true);
  await expect.poll(() => lockHeld(page)).toBe(true);
  await page.locator('[data-composer-input]').fill('carry on');
  expect(await page.evaluate(() => window.sameDocument)).toBe(true);
  await expect(page.locator('[data-chat-error]')).toBeEmpty();
});

  });
}
