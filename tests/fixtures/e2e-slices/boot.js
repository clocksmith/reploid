/**
 * E2E Test: Boot Flow
 * Covers the current wizard homepage and product mode switch.
 */
import { test, expect } from "@playwright/test";
import { navigateWorkspace } from "../workspace-navigation.js";
import { createHash } from "node:crypto";
import { DEFAULT_DOPPLER_MODEL_ID } from "../../../shared/config/doppler-local-models.js";
import { bootLegacyZeroInstance, bootRouteWithServiceWorker, readInstanceVfs, sanitizeInstanceId, selectLabUpgradeBeforeBoot } from "../../e2e/reploid-lab-helpers.js";

export function register() {
  test.describe("boot", () => {


const APP_PATH = '/index.html';
const HOME_PATH = '/index.html?profile=reploid-home';
const PRODUCT_HOME_PATH = '/';
// Every product route, and pool-entry.html, loads the React product.
const PRODUCT_BUNDLES = '**/ui/react/app.js';
const DEFAULT_HOME_GOAL_SNIPPET = 'Start from the blueprint index';

async function openBoot(page) {
  await page.goto(APP_PATH);
  await page.waitForSelector('.boot-mode-btn[data-mode="reploid"]', { timeout: 20000 });
}

async function openHome(page) {
  await page.goto(HOME_PATH);
  await page.waitForSelector('.inference-bar', { timeout: 20000 });
}

async function expectProductionReady(page) {
  await expect(page.locator('[data-chat-workspace]')).toBeVisible({ timeout: 5000 });
  // Exercise a bound control to distinguish a
  // usable production view from markup left behind by incomplete initialization.
  await navigateWorkspace(page, 'settings');
  await expect(page.locator('[data-inspector-pane="settings"]')).toBeVisible({ timeout: 5000 });
  await navigateWorkspace(page, 'chat');
}

async function unlockGoalSection(page) {
  await openBoot(page);
  await page.click('[data-action="choose-browser"]');
  await page.click(`[data-model="${DEFAULT_DOPPLER_MODEL_ID}"]`);
  await expect(page.locator('#goal-input')).toBeVisible();
}

async function unlockAwakenSection(page) {
  await unlockGoalSection(page);
  await page.locator('#goal-input').fill('Boot into capsule');
  await expect(page.locator('#awaken-btn')).toBeVisible();
}

test.describe('Boot Screen', () => {
  test('loads with product modes and no duplicate mode heading', async ({ page }) => {
    await openBoot(page);

    await expect(page).toHaveTitle(/Reploid/i);
    await expect(page.locator('.wizard-mode-title')).toHaveCount(0);
    await expect(page.locator('.wizard-mode-copy .type-h1')).toHaveText('Choose runtime mode');
    await expect(page.locator('.boot-mode-btn.selected[data-mode="reploid"] .boot-mode-label')).toContainText('Reploid');

    const bootModes = page.locator('.boot-mode-btn[data-mode]');
    await expect(bootModes).toHaveCount(3);
  });

  test('has Reploid selected by default', async ({ page }) => {
    await openBoot(page);
    await page.waitForSelector('.boot-mode-btn.selected[data-mode="reploid"]', { timeout: 10000 });

    await expect(page.locator('.boot-mode-btn.selected[data-mode="reploid"] .boot-mode-label')).toContainText('Reploid');
  });

  test('ignores stale saved mode and genesis on first load', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('REPLOID_MODE', 'zero');
      localStorage.setItem('REPLOID_GENESIS_LEVEL', 'full');
    });

    await openBoot(page);
    await page.waitForSelector('.boot-mode-btn.selected[data-mode="reploid"]', { timeout: 10000 });

    await expect(page.locator('.boot-mode-btn.selected[data-mode="reploid"] .boot-mode-label')).toContainText('Reploid');
    await page.click('[data-action="choose-browser"]');
    await page.click(`[data-model="${DEFAULT_DOPPLER_MODEL_ID}"]`);
    await page.locator('#goal-input').fill('Verify default mode mapping');
    await page.click('[data-action="advanced-settings"]');
    await expect(page.locator('#advanced-genesis-level')).toHaveValue('capsule');
  });

  test('shows all three product modes', async ({ page }) => {
    await openBoot(page);

    await expect(page.locator('.boot-mode-btn[data-mode="reploid"]')).toBeVisible();
    await expect(page.locator('.boot-mode-btn[data-mode="zero"]')).toBeVisible();
    await expect(page.locator('.boot-mode-btn[data-mode="x"]')).toBeVisible();
  });

  test('allows switching modes with single selection', async ({ page }) => {
    await openBoot(page);

    const zeroMode = page.locator('.boot-mode-btn[data-mode="reploid"]');
    const xMode = page.locator('.boot-mode-btn[data-mode="x"]');

    await expect(zeroMode).toHaveClass(/selected/);
    await xMode.click();
    await expect(xMode).toHaveClass(/selected/);
    await expect(zeroMode).not.toHaveClass(/selected/);
  });
});

test.describe('Route Entry Points', () => {
  for (const path of [PRODUCT_HOME_PATH, '/pool-entry.html']) {
    test(`bounds public-route recovery when session storage is unavailable: ${path}`, async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'sessionStorage', { configurable: true,
          get() { throw new DOMException('Storage denied', 'SecurityError'); } });
      });
      let requests = 0;
      await page.route(PRODUCT_BUNDLES, route => {
        requests++;
        return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Temporarily unavailable' });
      });
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.pool-boot-failure')).toBeVisible({ timeout: 3000 });
      expect(requests).toBe(2);
      await expect(page.locator('[data-chat-workspace]')).toHaveCount(0);
    });

    test(`opens public-route history from production while inference module downloads are stalled: ${path}`, async ({ page }) => {
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      await page.route('**/vendor/doppler/**', async route => { await pending; await route.abort().catch(() => {}); });
      try {
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        await expectProductionReady(page);
        expect(await page.evaluate(() => location.search)).not.toContain('reploidBootRetry');
        // Follow the real requester entry point while inference is unavailable.
        await expect(page.locator('[data-chat-workspace]')).toBeVisible({ timeout: 5000 });
        await expect(page.locator('[data-contextual-inspector]:visible')).toHaveCount(0);
        const draft = 'Keep this question while inference is unavailable';
        await page.locator('[data-composer-input]').fill(draft);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('[data-composer-input]')).toHaveValue(draft, { timeout: 5000 });
        expect(await page.evaluate(() => location.search)).not.toContain('reploidBootRetry');
      } finally { release(); }
    });

    test(`bounds public-route initialization after the bundle has loaded: ${path}`, async ({ page }) => {
      await page.addInitScript(() => {
        const original = window.setTimeout;
        window.setTimeout = (callback, delay, ...args) => original(callback, delay === 10000 ? 100 : delay, ...args);
      });
      let requests = 0;
      await page.route(PRODUCT_BUNDLES, route => {
        requests++;
        return route.fulfill({ contentType: 'application/javascript', body: 'export const initPoolHome = () => new Promise(() => {});' });
      });
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.pool-boot-failure')).toBeVisible({ timeout: 3000 });
      expect(requests).toBe(2);
    });
  }

  test('recovers once from a transient public-route module failure', async ({ page }) => {
    let failedRequests = 0;
    await page.route(PRODUCT_BUNDLES, async (route) => {
      if (failedRequests === 0) {
        failedRequests += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript',
          body: 'export const truncatedModule ='
        });
        return;
      }
      await route.continue();
    });

    await page.goto(PRODUCT_HOME_PATH);
    await expectProductionReady(page);

    expect(failedRequests).toBe(1);
    expect(new URL(page.url()).searchParams.has('reploidBootRetry')).toBe(false);
    await expect(page.locator('.pool-boot-failure')).toHaveCount(0);
  });

  test('stops after one public-route recovery when the product bundle stays unavailable', async ({ page }) => {
    let requests = 0;
    await page.route(PRODUCT_BUNDLES, route => {
      requests++;
      return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Temporarily unavailable' });
    });
    await page.goto(PRODUCT_HOME_PATH);
    await expect(page.locator('.pool-boot-failure')).toHaveText('Reploid could not load. Reload the page to try again.');
    expect(requests).toBe(2);
    await expect(page.locator('[data-chat-workspace]')).toHaveCount(0);
  });

  test('home keeps the task composer below connected activity navigation', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto(PRODUCT_HOME_PATH);
    await page.waitForSelector('.pool-home', { timeout: 20000 });

    const layout = await page.evaluate(() => {
      const task = document.querySelector('.pool-work-composer-shell').getBoundingClientRect();
      const form = document.querySelector('[data-work-form]').getBoundingClientRect();
      return {
        formCenterDelta: Math.abs((form.left + form.width / 2) - (task.left + task.width / 2)),
        belowNav: form.top >= document.querySelector('.pool-primary-nav').getBoundingClientRect().bottom,
        formInsideViewport: form.top >= 0 && form.top < window.innerHeight
      };
    });
    expect(layout.belowNav).toBe(true);
    expect(layout.formCenterDelta).toBeLessThanOrEqual(1);
    expect(layout.formInsideViewport).toBe(true);
    await page.locator('[data-work-start]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-work-start]')).toBeInViewport();
    await expect(page.locator('[data-work-start]')).toHaveText('Start');
    const nav = page.getByRole('navigation', { name: 'Reploid', exact: true });
    await expect(nav.locator('.pool-nav-link')).toHaveCount(3);
    await expect(nav.getByRole('link', { name: 'Agents', exact: true })).toHaveAttribute('href', '#reploid-agents');
    await expect(nav.getByRole('link', { name: 'Activity', exact: true })).toHaveAttribute('href', '#reploid-activity');
    await expect(nav.getByRole('link', { name: 'Improvements', exact: true })).toHaveAttribute('href', '#reploid-improvements');
    await expect(page.locator('[data-agent-list]')).toBeVisible();
    await expect(page.locator('[data-pool-drawer-section]')).toHaveCount(0);
  });

  test('product root renders Work with explicit task and permission inputs', async ({ page }) => {
    await page.goto(PRODUCT_HOME_PATH);
    await expect(page).toHaveTitle(/^Reploid$/i);
    await expect(page.locator('.pool-home')).toHaveAttribute('data-pool-route-id', 'home');
    await expect(page.locator('[data-work-form]')).toBeVisible();
    await expect(page.locator('[data-work-goal]')).toHaveValue('');
    await expect(page.locator('[data-work-model]')).toHaveValue('qwen-3-5-2b-q4k-ef16-af32');
    await expect(page.locator('[data-work-peers]')).not.toBeChecked();
    await expect(page.locator('[data-work-recall]')).not.toBeChecked();
    await expect(page.locator('[data-work-start]')).toHaveText('Start');
    await expect(page.locator('[data-work-details]')).not.toHaveAttribute('open', '');
    await expect(page.locator('[data-pool-research-room]')).toHaveCount(0);
  });

  test('product navigation remains compact and complete on desktop and mobile', async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const nav = page.getByRole('navigation', { name: 'Reploid', exact: true });
      await expect(nav).toBeVisible();
      await expect(nav.locator('.pool-nav-link')).toHaveCount(3);
      await expect(nav.getByRole('link', { name: 'Agents', exact: true })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Activity', exact: true })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Improvements', exact: true })).toBeVisible();
      await expect(nav.locator('.pool-nav-toggle')).toHaveCount(0);

      const geometry = await page.evaluate(() => {
        const nav = document.querySelector('nav.pool-primary-nav').getBoundingClientRect();
        return {
          left: nav.left,
          right: nav.right,
          width: nav.width,
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
        };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(viewport.width);
      expect(Math.abs((geometry.left + geometry.right) / 2 - viewport.width / 2)).toBeLessThanOrEqual(1);
      expect(geometry.width).toBeGreaterThanOrEqual(viewport.width * 0.75);
      expect(geometry.overflowX).toBe(false);
    }

    await page.locator('.pool-work-more > summary').click();
    await page.getByRole('link', { name: 'Network settings', exact: true }).click();
    await expect(page).toHaveURL(/\/network\?room=reploid-default$/);
    await expect(page.locator('.pool-home')).toHaveAttribute('data-pool-route-id', 'network');
    await page.locator('.pool-work-more > summary').click();
    await page.getByRole('link', { name: 'Improvement history', exact: true }).click();
    await expect(page).toHaveURL(/\/improve\?room=reploid-default$/);
    await expect(page.locator('.pool-home')).toHaveAttribute('data-pool-route-id', 'improve');
    await expect(page.getByRole('link', { name: 'Overview', exact: true })).toBeVisible();
  });

  test('product routes retain peer and storage context through navigation and reload', async ({ page }) => {
    const context = { room: 'navigation-room', swarm: 'navigation-swarm',
      swarmToken: 'navigation-test-capability-0123456789', instance: 'navigation-instance' };
    await page.goto('/?' + new URLSearchParams(context));
    for (const [label, path] of [['Network settings', '/network'], ['Improvement history', '/improve']]) {
      await page.locator('.pool-work-more > summary').click();
      const link = page.getByRole('link', { name: label, exact: true });
      const target = new URL(await link.getAttribute('href'), page.url());
      for (const [key, value] of Object.entries(context)) expect(target.searchParams.get(key)).toBe(value);
      await link.click();
      expect(new URL(page.url()).pathname).toBe(path);
      await page.reload();
      await expect(page.locator('.pool-home')).toHaveAttribute('data-pool-route-id', path.slice(1));
      for (const [key, value] of Object.entries(context)) expect(new URL(page.url()).searchParams.get(key)).toBe(value);
    }
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Agent network', exact: true })).toBeVisible();
    for (const [key, value] of Object.entries(context)) expect(new URL(page.url()).searchParams.get(key)).toBe(value);
  });

  test('desktop navigation leaves the task column unobstructed', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.waitForSelector('nav.pool-nav-rail', { timeout: 20000 });
    const layout = await page.evaluate(() => {
      const nav = document.querySelector('nav.pool-nav-rail')?.getBoundingClientRect();
      const dock = document.querySelector('[data-work-form]')?.getBoundingClientRect();
      const centerOf = (rect) => rect ? rect.left + (rect.width / 2) : null;
      const atDockCenter = dock ? document.elementFromPoint(centerOf(dock), dock.top + (dock.height / 2)) : null;
      return {
        navBottom: nav?.bottom ?? null,
        dockTop: dock?.top ?? null,
        dockCenter: centerOf(dock),
        taskCenter: centerOf(document.querySelector('.pool-work-composer-shell').getBoundingClientRect()),
        dockBlockedByNav: !!atDockCenter?.closest?.('.pool-nav-rail')
      };
    });

    expect(layout.dockTop).toBeGreaterThanOrEqual((layout.navBottom || 0) - 1);
    expect(Math.abs((layout.dockCenter || 0) - layout.taskCenter)).toBeLessThanOrEqual(2);
    expect(layout.dockBlockedByNav).toBe(false);
  });

  test('product routes fit a narrow mobile viewport without horizontal clipping', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });

    for (const route of ['/', '/ask', '/compute', '/records', '/room-1', '/history', '/network']) {
      await page.goto(route);
      await page.waitForSelector('.pool-home, [data-route-page], [data-chat-workspace]', { timeout: 20000 });

      const layout = await page.evaluate(() => {
        const root = document.documentElement;
        const offenders = [...document.querySelectorAll('body *')].map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            tagName: element.tagName,
            text: element.textContent?.trim().slice(0, 80) || '',
            id: element.id || '',
            className: String(element.className || ''),
            left: rect.left,
            right: rect.right,
            width: rect.width
          };
        }).filter((item) => item.width > 1 && (item.left < -1 || item.right > window.innerWidth + 1));
        const nav = document.querySelector('nav.pool-nav-rail, [data-app-bar]')?.getBoundingClientRect();
        const routeHeading = document.querySelector('.pool-page-heading, [aria-label="Network"] h2, [data-route-page] h1')?.getBoundingClientRect() || null;
        const ask = document.querySelector('[data-pool-run-submit], [data-composer-send]')?.getBoundingClientRect() || null;
        return {
          ask: ask ? { height: ask.height, width: ask.width } : null,
          nav: nav ? { height: nav.height, left: nav.left, width: nav.width } : null,
          routeHeadingLeft: routeHeading?.left || null,
          offenders: offenders.slice(0, 5),
          overflowX: root.scrollWidth > root.clientWidth + 1
        };
      });

      expect(layout.overflowX, route).toBe(false);
      expect(layout.offenders, route).toEqual([]);
      expect(layout.nav?.width, route).toBeGreaterThanOrEqual(320 * 0.85);
      expect(layout.nav?.height, route).toBeGreaterThanOrEqual(48);
      if (route === '/' || route === '/ask' || route === '/room-1') {
        // A page's main action is at the action height; the composer's Send keeps the 44 px touch target.
        const minimum = route === '/' ? 44 : 48;
        expect(layout.ask?.width).toBeGreaterThanOrEqual(minimum);
        expect(layout.ask?.height).toBeGreaterThanOrEqual(minimum);
      } else {
        expect(layout.routeHeadingLeft, route).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test('product routes hide raw payloads and hosted controls by default', async ({ page }) => {
    for (const route of ['/ask', '/compute', '/records', '/room-1', '/history', '/network']) {
      await page.goto(route);
      await page.waitForSelector('.pool-home, [data-route-page], [data-chat-workspace]', { timeout: 20000 });

      await expect(page.locator('details.pool-raw-details[open], [data-pool-raw-details][open]')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('Firestore');
      await expect(page.locator('body')).not.toContainText('firestore');
      await expect(page.getByRole('button', { name: 'Register', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Heartbeat', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Next Job', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Deploy Check', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Metrics', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Points', exact: true })).toHaveCount(0);
    }
  });

  test('compatibility routes resolve into the three Reploid product flows', async ({ page }) => {
    await page.goto('/ask');
    await page.waitForSelector('[data-route-page]', { timeout: 20000 });
    await expect(page.locator('[data-route-page]')).toHaveAttribute('data-route-page', 'ask');
    await expect(page.getByRole('heading', { name: 'Run a model', exact: true })).toBeVisible();
    await expect(page.locator('[data-pool-run-submit]')).toHaveText('Run');

    await page.goto('/compute');
    await page.waitForSelector('[data-route-page]', { timeout: 20000 });
    await expect(page.locator('[data-route-page]')).toHaveAttribute('data-route-page', 'compute');
    // The app bar's brand is the way home from a specialist page.
    await expect(page.locator('[data-app-bar] [data-pool-route-link="/"]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sequence provider', exact: true })).toBeVisible();
    await expect(page.locator('.pool-page-heading .pool-eyebrow')).toHaveCount(0);
    await expect(page.locator('[data-pool-simulation]')).toHaveCount(0);
    await expect(page.locator('[data-pool-provider-status]')).toHaveText('Idle');
    await expect(page.locator('[data-pool-provider-worker-toggle]')).toBeVisible();
    await expect(page.locator('[data-pool-provider-worker-toggle]')).toHaveText('Start sharing');
    await expect(page.locator('[data-pool-provider-worker-toggle]')).toHaveAttribute('data-contribution-action', 'start');
    await expect(page.locator('#pool-provider-load')).toHaveCount(0);
    await expect(page.locator('#pool-provider-profile')).toHaveCount(0);
    await expect(page.locator('#pool-agent-submit')).toHaveCount(0);
    await expect(page.locator('[data-pool-node-grid]')).toHaveCount(0);

    await page.goto('/room-1');
    await page.waitForSelector('[data-route-page]', { timeout: 20000 });
    await expect(page.locator('[data-route-page]')).toHaveAttribute('data-route-page', 'room-1');
    await expect(page.getByRole('heading', { name: 'Research Room-1', exact: true })).toBeVisible();
    await expect(page.locator('[data-pool-room-1-request]')).toBeVisible();

    await page.goto('/history');
    await page.waitForSelector('[data-route-page]', { timeout: 20000 });
    await expect(page.locator('[data-route-page]')).toHaveAttribute('data-route-page', 'records');
    await expect(page.getByRole('heading', { name: 'Recent jobs', exact: true })).toBeVisible();
    await expect(page.locator('.pool-page-heading .pool-eyebrow')).toHaveCount(0);
    await expect(page.locator('[data-pool-record-ledger]')).toBeVisible();
    await expect(page.locator('[data-pool-peer-ledger]')).toBeHidden();
    await expect(page.locator('[data-pool-research-room]')).toHaveCount(0);

    await page.goto('/network');
    await page.waitForSelector('.pool-home', { timeout: 20000 });
    await expect(page.getByRole('region', { name: 'Network', exact: true })).toBeVisible();
    await page.getByText('Specialized model jobs', { exact: true }).click();
    await expect(page.locator('[data-operation-sharing]')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Overview', exact: true })).toBeVisible();
  });

  test('home route boots without early VFS misses for instance-scoped runtime modules', async ({ page }) => {
    const vfsMisses = [];
    page.on('console', (message) => {
      const text = message.text();
      if (text.includes('[SW] Missing module in VFS:')) {
        vfsMisses.push(text);
      }
    });

    await openHome(page);
    await page.waitForTimeout(250);

    expect(
      vfsMisses.filter((text) => (
        text.includes('/self/instance.js') || text.includes('/core/utils.js')
      ))
    ).toEqual([]);
  });

  test('home route boots Reploid with minimal ring controls', async ({ page }) => {
    await openHome(page);

    await expect(page.locator('.boot-mode-btn[data-mode]')).toHaveCount(0);
    await expect(page.locator('.wizard-brand')).toHaveCount(0);
    await expect(page).toHaveTitle(/^Reploid$/i);
    await expect(page.locator('.wizard-intro')).toContainText('blueprint-first runtime');
    await expect(page.locator('.inference-bar .type-h2')).toHaveText('Runtime');
    await expect(page.locator('.inference-bar-label')).toHaveText('Seed');
    await expect(page.locator('.inference-bar-model')).toContainText('peer-assisted');
    await expect(page.locator('.inference-bar-note')).toContainText('Waiting for remote host slots');
    await expect(page.locator('.ring-slot-token')).toHaveCount(0);
    await expect(page.locator('.rgr-status-strip')).toContainText('Mode');
    await expect(page.locator('.rgr-status-strip')).toContainText('7 remote');
    await expect(page.locator('.rgr-status-strip')).toContainText('consumer');
    await expect(page.locator('.rgr-status-strip')).toContainText('waiting for host');
    await expect(page.locator('.rgr-status-strip')).not.toContainText('Dream');
    await expect(page.locator('.dream-instance-panel')).toHaveCount(0);
    await expect(page.getByText('Dream instance')).toHaveCount(0);
    await expect(page.locator('.inference-bar-shared-details')).toHaveCount(0);
    await expect(page.locator('#reploid-use-own-inference')).toBeVisible();
    await expect(page.locator('#reploid-swarm-enabled')).toBeVisible();
    await expect(page.locator('#reploid-swarm-enabled')).toBeChecked();
    await expect(page.locator('[data-action="advanced-settings"]')).toHaveCount(0);
    await expect(page.locator('[data-action="choose-browser"]')).toHaveCount(0);
    await expect(page.locator('#goal-input')).toHaveValue(new RegExp(DEFAULT_HOME_GOAL_SNIPPET));
    await expect(page.locator('[data-action="generate-goal"]')).toBeVisible();
    await expect(page.locator('[data-action="shuffle-goals"]')).toHaveCount(0);
    await expect(page.locator('[data-action="toggle-goal-category"]')).toHaveCount(0);
    await expect(page.locator('.goal-level-dropdown')).toHaveCount(0);
    await expect(page.locator('.seed-browser-panel')).not.toHaveAttribute('open', '');
    await expect(page.locator('#awaken-btn')).toBeEnabled();
    await expect(page.locator('.seed-browser-actions #awaken-btn')).toBeVisible();
    await expect(page.locator('.wizard-awaken')).toHaveCount(0);
    await expect(page.locator('#environment-input')).toHaveCount(0);
    await expect(page.locator('.seed-browser-panel')).toContainText('Seed files');
    await expect(page.getByRole('link', { name: 'fresh peer' })).toBeVisible();
  });

  test('home route clears direct inference keys when disabled', async ({ page }) => {
    await openHome(page);

    await page.locator('#reploid-use-own-inference').click();
    await page.locator('#direct-key').fill('test-secret-key');
    await expect.poll(async () => page.evaluate(() => (
      Object.keys(localStorage)
        .filter((key) => key.endsWith('SELECTED_MODELS'))
        .map((key) => localStorage.getItem(key))
    ))).toEqual([expect.stringContaining('test-secret-key')]);

    await page.locator('#reploid-use-own-inference').click();
    await expect(page.locator('#direct-key')).toHaveCount(0);
    await expect.poll(async () => page.evaluate(() => (
      Object.keys(localStorage).filter((key) => key.endsWith('SELECTED_MODELS'))
    ))).toEqual([]);
  });

  test('home route self browser previews selected files', async ({ page }) => {
    await openHome(page);

    await page.locator('.seed-browser-panel summary').click();
    await expect(page.locator('.seed-viewer-panel')).toContainText('/self/self.json');
    await expect(page.locator('.seed-file-viewer')).toContainText('"visibleToolsByMode"');

    await page.locator('[data-action="select-self-path"][data-path="/self/runtime.js"]').click();
    await expect(page.locator('.seed-viewer-panel')).toContainText('/self/runtime.js');
    await expect(page.locator('.seed-viewer-panel')).toContainText('source preview');
    const source = await page.request.get(new URL('/runtime.js', page.url()).href);
    expect(source.ok()).toBe(true);
    await expect(page.locator('.seed-file-viewer')).toHaveText(await source.text());
  });

  test('home route recovers from awaken failure', async ({ page }) => {
    await openHome(page);
    await page.evaluate(() => {
      window.triggerAwaken = async () => {
        throw new Error('<img src=x onerror=alert(1)> bad awaken');
      };
    });

    await page.locator('#goal-input').fill('Force awaken failure');
    await page.locator('#awaken-btn').click();
    await expect(page.locator('#awaken-btn')).toHaveText('Awaken');
    await expect(page.locator('#awaken-btn')).toBeEnabled();
    await expect(page.locator('.goal-toolbar-status')).toContainText('Awaken failed: <img src=x onerror=alert(1)> bad awaken');
    await expect(page.locator('.goal-toolbar-status img')).toHaveCount(0);
  });

  test('home route can draft a seeded goal before inference is configured', async ({ page }) => {
    await openHome(page);

    const goalInput = page.locator('#goal-input');
    await goalInput.fill('');
    await page.locator('[data-action="generate-goal"]').click();

    await expect(goalInput).not.toHaveValue('');
    await expect(page.locator('.goal-toolbar-status')).toHaveText('');
  });

  test('home route preserves the goal input node while typing', async ({ page }) => {
    await openHome(page);

    const goalInput = page.locator('#goal-input');
    await goalInput.click();
    await page.evaluate(() => {
      window.__bootGoalInput = document.getElementById('goal-input');
    });

    await goalInput.pressSequentially(' faster');

    expect(await page.evaluate(() => (
      window.__bootGoalInput === document.getElementById('goal-input')
    ))).toBe(true);
    await expect(goalInput).toHaveValue(/faster/);
  });

  test('home route can awaken with remote slots and no local inference', async ({ page }) => {
    await openHome(page);

    const swarmCheckbox = page.locator('#reploid-swarm-enabled');
    await page.locator('#goal-input').fill('Wait for remote host slots');
    await expect(swarmCheckbox).toBeChecked();
    expect(await swarmCheckbox.evaluate((input) => {
      const styles = getComputedStyle(input);
      return styles.appearance || styles.getPropertyValue('-webkit-appearance') || '';
    })).not.toBe('none');
    await expect(page.locator('.inference-bar-label')).toHaveText('Seed');
    await expect(page.locator('.inference-bar-model')).toContainText('peer-assisted');
    await expect(page.locator('.inference-bar-note')).toContainText('Waiting for remote host slots');
    await expect(page.locator('.rgr-status-strip')).toContainText('7 remote');
    await expect(page.locator('#awaken-btn')).toBeEnabled();
    await expect(page.locator('.wizard-awaken')).toHaveCount(0);
  });

  test('fresh /zero boots its hash-bound capsules without the legacy graph', async ({ page }, testInfo) => {
    const instanceId = sanitizeInstanceId(`fresh-zero-${testInfo.project.name}-${Date.now()}`);
    const pageErrors = [], legacyRequests = [], providerRequests = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (/^\/(?:self\/)?(?:lab\/|infrastructure\/di-container\.js|kernel\/boot\.js)/.test(pathname)) {
        legacyRequests.push(request.url());
      }
      if (request.method() === 'POST' || /^\/(?:zero\/gemini|api\/external-brain)(?:\/|$)/.test(pathname)) {
        providerRequests.push(request.url());
      }
    });

    await bootRouteWithServiceWorker(page, '/zero', instanceId);
    await expect(page).toHaveTitle('Zero');
    await expect(page.locator('html.pool-page')).toHaveCount(1);
    await expect(page.locator('.zero-capsule.pool-home')).toBeVisible();
    await expect(page.locator('.zero-state')).toHaveText('idle');
    await expect(page.locator('[data-zero-connection]')).toContainText('Reploid network');
    await expect(page.locator('[data-zero-advanced]')).not.toHaveAttribute('open', '');
    await expect(page.getByLabel('What should Zero build?')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Awaken', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeDisabled();
    await expect(page.locator('.zero-message')).toHaveCount(0);
    await expect(page.locator('.zero-error')).toBeEmpty();
    await expect(page.locator('.wizard-home-provider, .boot-mode-btn, .zero-shell')).toHaveCount(0);
    expect(await page.evaluate(() => ({
      mode: window.getReploidMode(),
      instance: window.REPLOID_INSTANCE_ID,
      controlled: !!navigator.serviceWorker.controller,
      hasLegacyContainer: !!window.REPLOID?.container,
      hasLegacyAwaken: typeof window.triggerAwaken === 'function'
    }))).toEqual({ mode: 'zero', instance: instanceId, controlled: true,
      hasLegacyContainer: false, hasLegacyAwaken: false });

    const files = await readInstanceVfs(page, 'zero', instanceId);
    const source = JSON.parse(files['/zero/source.json']);
    expect(source.schema).toBe('reploid.zero.source/v1');
    expect(source.files.length).toBeGreaterThan(0);
    expect(Object.keys(files).sort()).toEqual(['/zero/source.json', ...source.files.map(file => `/${file.path}`)].sort());
    for (const entry of source.files) {
      const content = files[`/${entry.path}`];
      expect(typeof content, entry.path).toBe('string');
      expect(Buffer.byteLength(content, 'utf8'), entry.path).toBe(entry.bytes);
      expect(createHash('sha256').update(content).digest('hex'), entry.path).toBe(entry.sha256);
      expect(entry.path, 'fresh source excludes the legacy graph').not.toMatch(/^(?:self\/)?(?:lab\/|infrastructure\/di-container\.js|kernel\/boot\.js)/);
    }
    const config = JSON.parse(files[`/${source.boot.config}`]);
    expect(config.schema).toBe('reploid.zero.boot/v1');
    expect(config.provider).toBe('reploid');
    await expect(page.locator('.zero-audience')).toHaveText('The answering computer can read this.');
    for (const key of ['main', 'agent', 'ui']) {
      expect(config[key], key).toBe(source.boot[key]);
      expect(files[`/${config[key]}`], key).toEqual(expect.any(String));
    }
    expect(legacyRequests).toEqual([]);
    expect(providerRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('saved legacy /zero locks the boot mode to Zero (sentinel fixture)', async ({ page }, testInfo) => {
    const instanceId = sanitizeInstanceId(`legacy-zero-mode-${testInfo.project.name}-${Date.now()}`);
    const startupDiscoveryRequests = [];
    await page.addInitScript(() => {
      window.__zeroPreHydrationBootVisible = false;
      // Minimal legacy boot seeds its complete selected closure without a full
      // hydration/mirror pass. The wizard must still wait for that seed to finish.
      const hydrationDone = () => window.REPLOID_VFS_SEED_PROGRESS?.scope === 'boot'
        && window.REPLOID_VFS_SEED_PROGRESS?.phase === 'done';
      const inspectBootContainer = () => {
        if (hydrationDone()) return;
        const el = document.getElementById('wizard-container');
        if (!el) return;
        const hasRenderedBoot = el.children.length > 0 || String(el.textContent || '').trim().length > 0;
        if (!hasRenderedBoot) return;
        const visible = window.getComputedStyle(el).display !== 'none';
        if (visible) {
          window.__zeroPreHydrationBootVisible = true;
        }
      };
      const observer = new MutationObserver(inspectBootContainer);
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class']
      });
      document.addEventListener('DOMContentLoaded', inspectBootContainer);
    });
    page.on('request', (request) => {
      const url = request.url();
      if (
        url.includes('localhost:11434/api/tags')
        || url.includes('localhost:8000/api/health')
        || url.includes('localhost:8080/api/health')
        || url.includes('/doppler/src/client/doppler-provider.js')
      ) {
        startupDiscoveryRequests.push(url);
      }
    });
    await bootLegacyZeroInstance(page, instanceId);
    await page.waitForSelector('.wizard-home-provider [data-zero-reploid-network]', { timeout: 20000 });
    expect(await page.evaluate(() => window.__zeroPreHydrationBootVisible)).toBe(false);

    await expect(page.locator('html.pool-page')).toHaveCount(1);
    await expect(page.locator('.pool-home.zero-boot-home')).toBeVisible();
    await expect(page.locator('.boot-mode-btn[data-mode]')).toHaveCount(0);
    await expect(page.locator('.wizard-brand')).toHaveCount(0);
    await expect(page).toHaveTitle(/^Zero$/i);
    await expect(page.locator('[data-zero-reploid-network] .zero-audience')).toHaveText('The answering computer can read this.');
    await expect(page.locator('[data-action="choose-proxy"]')).toHaveCount(0);
    await expect(page.locator('[data-action="choose-browser"]')).toHaveCount(0);
    await expect(page.locator('[data-zero-advanced]')).not.toHaveAttribute('open', '');
    await expect(page.locator('#goal-input')).toBeVisible();
    await page.locator('#goal-input').fill('');
    await page.locator('[data-action="shuffle-goal"]').click();
    await expect(page.locator('#goal-input')).not.toHaveValue('');
    await expect(page.locator('#goal-input')).not.toHaveValue('[object Object]');
    await expect(page.locator('#awaken-btn')).toBeEnabled();
    await expect(page.locator('#reploid-swarm-enabled')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'new peer' })).toHaveCount(0);
    await expect(page.locator('[data-action="advanced-settings"]')).toHaveCount(0);
    await expect.poll(async () => page.evaluate(() => window.getReploidMode())).toBe('zero');
    expect(startupDiscoveryRequests).toEqual([]);
    const verification = await page.evaluate(async () => {
      const source = await (await fetch('/config/zero-inference.js')).text();
      const worker = new Worker('/core/verification-worker.js');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { worker.terminate(); reject(new Error('Verification Worker timeout')); }, 10000);
        worker.onmessage = (event) => { clearTimeout(timer); worker.terminate(); resolve(event.data); };
        worker.onerror = (event) => { clearTimeout(timer); worker.terminate(); reject(new Error(event.message)); };
        worker.postMessage({ type: 'VERIFY', snapshot: { '/config/zero-inference.js': source } });
      });
    });
    expect(verification.passed, JSON.stringify(verification.errors)).toBe(true);
  });

  test('saved legacy /zero awakens with the complete DI dependency closure (sentinel fixture)', async ({ page }, testInfo) => {
    const instanceId = sanitizeInstanceId(`legacy-zero-di-${testInfo.project.name}-${Date.now()}`);
    const pageErrors = [];
    const selfVfsMisses = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      const text = message.text();
      if (text.includes('[SW] Missing module in VFS: /self/')) {
        selfVfsMisses.push(text);
      }
    });

    await bootLegacyZeroInstance(page, instanceId);
    await page.waitForSelector('.wizard-home-provider [data-zero-reploid-network]', { timeout: 20000 });
    await page.locator('#goal-input').fill('Inspect the live seed and stop after the first observation.');
    await page.locator('#awaken-btn').click();

    await page.waitForFunction(() => !!window.REPLOID?.container, { timeout: 30000 });
    await expect(page.locator('body')).not.toContainText(/Boot Failure|Module not found/i);

    const resolvedServices = await page.evaluate(async () => {
      const container = window.REPLOID?.container;
      const names = [
        'ContextManager',
        'PersonaManager',
        'CircuitBreaker',
        'ToolWriter',
        'DopplerToolbox',
        'ErrorStore',
        'SubstrateLoader',
        'TelemetryTimeline'
      ];
      const results = {};
      for (const name of names) {
        try {
          results[name] = container.hasModule(name) && !!(await container.resolve(name));
        } catch (error) {
          results[name] = error?.message || String(error);
        }
      }
      try {
        const toolRunner = await container.resolve('ToolRunner');
        results.tools = toolRunner.list();
      } catch (error) {
        results.tools = error?.message || String(error);
      }
      return results;
    });

    expect(resolvedServices.ContextManager).toBe(true);
    expect(resolvedServices.PersonaManager).toBe(true);
    expect(resolvedServices.CircuitBreaker).toBe(true);
    expect(resolvedServices.ToolWriter).toBe(true);
    expect(resolvedServices.DopplerToolbox).toBe(false);
    expect(resolvedServices.ErrorStore).toBe(false);
    expect(resolvedServices.SubstrateLoader).toBe(false);
    expect(resolvedServices.TelemetryTimeline).toBe(false);
    expect(resolvedServices.tools).toEqual(['CreateTool']);
    expect(resolvedServices.tools).not.toEqual(expect.arrayContaining([
      'ReadFile',
      'WriteFile',
      'EditFile',
      'ListFiles',
      'Grep',
      'ListTools',
      'LoadModule',
      'Promote'
    ]));
    expect(resolvedServices.tools).not.toEqual(expect.arrayContaining([
      'DeleteFile',
      'MakeDirectory',
      'CopyFile',
      'MoveFile',
      'Head',
      'Tail',
      'Find',
      'git'
    ]));

    const liveToolResult = await page.evaluate(async () => {
      const container = window.REPLOID?.container;
      const toolRunner = await container.resolve('ToolRunner');
      const vfs = window.REPLOID?.vfs;
      const createCode = `
export const tool = {
  name: 'EchoProbe',
  description: 'E2E probe tool',
  activation: {
    checks: [{
      name: 'echoes a value',
      args: { value: 'activation' },
      expected: { echo: 'activation' }
    }]
  },
  inputSchema: { type: 'object', properties: { value: { type: 'string' } } }
};

export default async function(args) {
  return { echo: args.value || '' };
}
`;
      const created = await toolRunner.execute('CreateTool', {
        name: 'EchoProbe',
        code: createCode
      });
      const hasEchoAfterCreate = toolRunner.list().includes('EchoProbe');
      const echoResult = await toolRunner.execute('EchoProbe', { value: 'zero' });
      return {
        created,
        hasEchoAfterCreate,
        echoResult,
        tools: toolRunner.list(),
        hasZeroSelfUi: await vfs.exists('/ui/zero/index.js'),
        hasZeroSelfStyles: await vfs.exists('/styles/zero.css')
      };
    });

    expect(liveToolResult.created).toMatchObject({
      success: true,
      name: 'EchoProbe',
      path: '/shadow/tools/EchoProbe.js',
      staged: true,
      activated: true,
      targetPath: '/self/tools/EchoProbe.js',
      activationChecksPassed: true,
      replayPassed: true,
      toolLoaded: true
    });
    expect(liveToolResult.hasEchoAfterCreate).toBe(true);
    expect(liveToolResult.echoResult).toEqual({ echo: 'zero' });
    expect(liveToolResult.tools).toContain('EchoProbe');
    expect(liveToolResult.tools).not.toContain('LoadedProbe');
    expect(liveToolResult.hasZeroSelfUi).toBe(true);
    expect(liveToolResult.hasZeroSelfStyles).toBe(true);
    expect(selfVfsMisses).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('/x boots Zero capsule at spark and loads upgrades only when selected', async ({ page }, testInfo) => {
    const pageErrors = [];
    const startupDiscoveryRequests = [];
    const legacyRequestsBeforeUpgrade = [];
    let allowLegacyRequests = false;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('request', (request) => {
      const url = request.url();
      const { pathname } = new URL(url);
      if (
        url.includes('localhost:11434/api/tags')
        || url.includes('localhost:8000/api/health')
        || url.includes('localhost:8080/api/health')
        || url.includes('/doppler/src/client/doppler-provider.js')
      ) {
        startupDiscoveryRequests.push(url);
      }
      if (!allowLegacyRequests && /^\/(?:self\/)?(?:lab\/|infrastructure\/di-container\.js|kernel\/boot\.js)/.test(pathname)) {
        legacyRequestsBeforeUpgrade.push(url);
      }
    });
    for (const [index, route] of ['/x', '/x/'].entries()) {
      const instanceId = sanitizeInstanceId(`fresh-x-${index}-${testInfo.project.name}-${Date.now()}`);
      await bootRouteWithServiceWorker(page, route, instanceId);

      await expect(page.locator('html.pool-page')).toHaveCount(1);
      await expect(page.locator('.boot-mode-btn[data-mode]')).toHaveCount(0);
      await expect(page.locator('.wizard-brand')).toHaveCount(0);
      await expect(page).toHaveTitle(/^X$/i);
      await expect(page.locator('.zero-capsule.pool-home h1')).toHaveText('X');
      await expect(page.locator('.zero-audience')).toHaveText('The answering computer can read this.');
      await expect(page.locator('.zero-state')).toHaveText('idle');
      await expect(page.getByLabel('What should X build?')).toBeVisible();
      await expect(page.locator('#zero-upgrade-level')).toHaveValue('spark');
      await expect(page.locator('#zero-upgrade-level option:checked')).toHaveText('None: Zero core');
      await expect(page.locator('body')).not.toContainText(/Boot Failure|Boot failed|Module not found/i);
      await expect.poll(async () => page.evaluate(() => window.getReploidMode())).toBe('x');
      await expect.poll(async () => page.evaluate(() => window.getReploidRouteMode())).toBe('x');
      expect(await page.evaluate(() => !!window.REPLOID?.container)).toBe(false);
    }
    expect(legacyRequestsBeforeUpgrade).toEqual([]);
    expect(startupDiscoveryRequests).toEqual([]);

    allowLegacyRequests = true;
    await page.locator('#zero-prompt').fill('Carry goal into reflection upgrade');
    await page.selectOption('#zero-upgrade-level', 'reflection');
    await expect(page.locator('.wizard-home-provider [data-zero-reploid-network]')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.pool-home.zero-boot-home')).toBeVisible();
    await expect(page.locator('[data-zero-reploid-network] .zero-audience')).toHaveText('The answering computer can read this.');
    await expect(page.locator('#zero-upgrade-level')).toHaveValue('reflection');
    await expect(page.locator('#goal-input')).toHaveValue('Carry goal into reflection upgrade');
    expect(pageErrors).toEqual([]);
  });

  for (const level of ['zero', 'spark', 'reflection', 'cognition', 'substrate', 'full']) {
    test(`answers on ${level} through an explicit fixture API after displaying the default recipient`, async ({ page }, testInfo) => {
      const route = level === 'zero' ? '/zero' : '/x';
      const capsule = level === 'zero' || level === 'spark';
      const instance = sanitizeInstanceId(`ui-api-${level}-${testInfo.workerIndex}-${Date.now()}`);
      const answer = `Verified ${level} answer`;
      // A loopback-only transport, including after the service worker takes control.
      await page.addInitScript(({ answer, capsule }) => {
        const fetchNormally = window.fetch.bind(window);
        window.fixtureCalls = [];
        window.fetch = async (url, init) => {
          if (String(url) !== location.origin + '/ui-fixture/chat/completions') return fetchNormally(url, init);
          const body = JSON.parse(init.body);
          window.fixtureCalls.push({ model: body.model, messages: body.messages });
          const content = capsule ? JSON.stringify({ content: answer, toolCalls: [] }) : `DONE: ${answer}`;
          if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content } }] });
          return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })
            + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
        };
      }, { answer, capsule });
      if (!capsule) await selectLabUpgradeBeforeBoot(page, instance, level);
      await bootRouteWithServiceWorker(page, route, instance);
      await expect(page.locator('.zero-audience').first()).toHaveText('The answering computer can read this.');
      if (level !== 'zero') await expect(page.locator('#zero-upgrade-level')).toHaveValue(level);
      for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
        await page.setViewportSize({ width, height });
        for (const theme of ['light', 'dark']) {
          const layout = await page.evaluate(theme => {
            const root = document.documentElement;
            root.dataset.reploidTheme = theme;
            return { width: root.scrollWidth, viewport: innerWidth, scheme: getComputedStyle(root).colorScheme };
          }, theme);
          expect(layout.width, `${level}, ${width}px, ${theme}`).toBeLessThanOrEqual(layout.viewport);
          expect(layout.scheme).toContain(theme);
        }
      }
      if (capsule) await page.locator('.zero-inspect-panel > summary').click();
      await page.locator('[data-zero-advanced] > summary').click();
      const prefix = capsule ? 'zero-override' : 'direct';
      await page.locator(`#${prefix}-model`).fill('fixture-model');
      await page.locator(`#${prefix}-key`).fill('fixture-key');
      await page.locator(capsule ? '#zero-override-url' : '#direct-base-url').fill(new URL('/ui-fixture', page.url()).href);
      await page.locator(capsule ? '[data-zero-override-apply]' : '[data-action="apply-direct-override"]').click();
      await expect(page.locator('.zero-audience').first()).toHaveText('The selected API provider can read this.');
      const prompt = page.locator(capsule ? '#zero-prompt' : '#goal-input');
      const goal = `Return the fixture marker for ${level}`;
      await prompt.fill(goal);
      await prompt.press('Enter');
      await expect.poll(() => page.evaluate(() => window.fixtureCalls.length), { timeout: 25000 }).toBeGreaterThan(0);
      expect(await page.evaluate(() => window.fixtureCalls[0].model)).toBe('fixture-model');
      expect(await page.evaluate(() => JSON.stringify(window.fixtureCalls[0].messages))).toContain(goal);
      await expect(page.locator(capsule ? '.zero-messages' : '#zero-conversation')).toContainText(answer);
    });
  }

  test('/zero and /x keep Poolday design-system primitives, focus rings, and zero horizontal overflow on desktop and phone', async ({ page }, testInfo) => {
    const viewports = [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
      { width: 320, height: 640 }
    ];
    for (const route of ['/zero', '/x']) {
      const instanceId = sanitizeInstanceId(`layout-${route.slice(1)}-${testInfo.project.name}-${Date.now()}`);
      await bootRouteWithServiceWorker(page, route, instanceId);
      await expect(page.locator('html.pool-page')).toHaveCount(1);
      await expect(page.locator('.zero-capsule.pool-home')).toBeVisible();
      await expect(page.locator('.zero-composer.pool-input.pool-glass.pool-activity-edge.pool-focus-within.pool-input-group')).toBeVisible();

      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${route} at ${viewport.width}px`).toBeLessThanOrEqual(0);
      }

      await page.locator('#zero-prompt').focus();
      const composerFocused = await page.evaluate(() => {
        const composer = document.querySelector('.zero-composer.pool-focus-within');
        const style = composer ? getComputedStyle(composer) : null;
        return Boolean(style && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0);
      });
      expect(composerFocused, `${route} composer focus ring`).toBe(true);
    }
  });
});

test.describe('Same-Origin Multi-Peer', () => {
  test('opens a new peer in the same browser context with isolated instance, identity, and self state', async ({ browser }) => {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      localStorage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify({
        peerId: 'peer:legacy-shared',
        publicJwk: { x: 'legacy' },
        privateJwk: { d: 'legacy' },
        contribution: {}
      }));
    });
    const page = await context.newPage();

    const getPeerState = async (targetPage) => targetPage.evaluate(async () => {
      const instanceId = window.getReploidInstanceId?.() || window.REPLOID_INSTANCE_ID || null;
      const snapshot = window.REPLOID?.runtime?.getSnapshot?.() || null;
      const dbName = instanceId
        ? `reploid-vfs-v0--poolday--${instanceId}`
        : 'reploid-vfs-v0--poolday';

      const openDb = () => new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName, 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const readEntry = async (db, path) => new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const request = tx.objectStore('files').get(path);
        request.onsuccess = () => resolve(request.result?.content || null);
        request.onerror = () => reject(request.error);
      });

      const db = await openDb();
      return {
        instanceId,
        dbName,
        snapshot: snapshot ? {
          instanceId: snapshot.instanceId,
          peerId: snapshot.swarm?.peerId || null
        } : null,
        selfJson: await readEntry(db, '/self/self.json')
      };
    });

    try {
      await openHome(page);

      const [peerPage] = await Promise.all([
        context.waitForEvent('page'),
        page.getByRole('link', { name: 'new peer' }).click()
      ]);

      await peerPage.waitForLoadState('domcontentloaded');
      await peerPage.waitForSelector('.inference-bar', { timeout: 20000 });

      const firstInstanceId = await page.evaluate(() => window.getReploidInstanceId?.() || window.REPLOID_INSTANCE_ID || null);
      const secondInstanceId = await peerPage.evaluate(() => window.getReploidInstanceId?.() || window.REPLOID_INSTANCE_ID || null);

      expect(firstInstanceId).toBeTruthy();
      expect(secondInstanceId).toBeTruthy();
      expect(firstInstanceId).not.toBe(secondInstanceId);

      await page.locator('#goal-input').fill('Peer alpha objective');
      await page.locator('#reploid-swarm-enabled').check();
      await page.locator('#awaken-btn').click();

      await peerPage.locator('#goal-input').fill('Peer beta objective');
      await peerPage.locator('#reploid-swarm-enabled').check();
      await peerPage.locator('#awaken-btn').click();

      await page.waitForSelector('#app.active', { timeout: 20000 });
      await peerPage.waitForSelector('#app.active', { timeout: 20000 });
      await expect.poll(async () => page.evaluate(() => (
        window.REPLOID?.runtime?.getSnapshot?.()?.instanceId || null
      )), { timeout: 20000 }).toBe(firstInstanceId);
      await expect.poll(async () => peerPage.evaluate(() => (
        window.REPLOID?.runtime?.getSnapshot?.()?.instanceId || null
      )), { timeout: 20000 }).toBe(secondInstanceId);

      const firstPeer = await getPeerState(page);
      const secondPeer = await getPeerState(peerPage);
      const firstSelf = JSON.parse(firstPeer.selfJson);
      const secondSelf = JSON.parse(secondPeer.selfJson);

      expect(firstPeer.instanceId).toBe(firstInstanceId);
      expect(secondPeer.instanceId).toBe(secondInstanceId);
      expect(firstPeer.dbName).not.toBe(secondPeer.dbName);
      expect(firstPeer.snapshot?.instanceId).toBe(firstInstanceId);
      expect(secondPeer.snapshot?.instanceId).toBe(secondInstanceId);
      expect(firstPeer.snapshot?.peerId).toBeTruthy();
      expect(secondPeer.snapshot?.peerId).toBeTruthy();
      expect(firstPeer.snapshot?.peerId).not.toBe(secondPeer.snapshot?.peerId);
      expect(firstSelf.goal).toContain('Peer alpha objective');
      expect(secondSelf.goal).toContain('Peer beta objective');
      expect(firstSelf.instanceId).toBe(firstInstanceId);
      expect(secondSelf.instanceId).toBe(secondInstanceId);
    } finally {
      await context.close();
    }
  });

  test('rotates the active peer identity after awaken instead of keeping the legacy peer', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify({
        peerId: 'peer:legacy-shared',
        publicJwk: { x: 'legacy' },
        privateJwk: { d: 'legacy' },
        contribution: {}
      }));
    });

    await openHome(page);
    await page.locator('#goal-input').fill('Rotate the active peer identity');
    await page.locator('#reploid-swarm-enabled').check();
    await page.locator('#awaken-btn').click();
    await page.waitForSelector('#app.active', { timeout: 20000 });

    await expect.poll(async () => page.evaluate(() => (
      window.REPLOID?.runtime?.getSnapshot?.()?.swarm?.peerId || null
    ))).toBe('peer:legacy-shared');

    const rotateButton = page.getByRole('button', { name: 'Rotate peer ID' });
    await expect(rotateButton).toBeEnabled();
    await rotateButton.click();

    await expect.poll(async () => page.evaluate(() => (
      window.REPLOID?.runtime?.getSnapshot?.()?.swarm?.peerId || null
    ))).not.toBe('peer:legacy-shared');
  });

  test('same-origin provider and consumer discover each other over swarm transport', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    const getSwarmSnapshot = async (targetPage) => targetPage.evaluate(() => {
      const swarm = window.REPLOID?.runtime?.getSnapshot?.()?.swarm || null;
      return swarm ? {
        role: swarm.role,
        peerCount: swarm.peerCount,
        providerCount: swarm.providerCount,
        transport: swarm.transport,
        connectionState: swarm.connectionState,
        peerId: swarm.peerId
      } : null;
    });

    try {
      await openHome(page);

      const [peerPage] = await Promise.all([
        context.waitForEvent('page'),
        page.getByRole('link', { name: 'new peer' }).click()
      ]);

      await peerPage.waitForLoadState('domcontentloaded');
      await peerPage.waitForSelector('.inference-bar', { timeout: 20000 });

      await page.locator('#goal-input').fill('Serve swarm peers');
      await page.locator('#reploid-use-own-inference').click();
      await page.selectOption('#direct-provider', 'gemini');
      await expect(page.locator('#direct-model')).toHaveValue('gemini-3.5-flash');
      await page.locator('#direct-key').fill('test-key');
      await page.locator('#reploid-swarm-enabled').check();
      await page.locator('#awaken-btn').click();

      await peerPage.locator('#goal-input').fill('Borrow swarm inference');
      await peerPage.locator('#reploid-swarm-enabled').check();
      await peerPage.locator('#awaken-btn').click();

      await page.waitForSelector('#app.active', { timeout: 20000 });
      await peerPage.waitForSelector('#app.active', { timeout: 20000 });

      await expect.poll(async () => {
        const swarm = await getSwarmSnapshot(page);
        return swarm ? {
          role: swarm.role,
          peerCount: swarm.peerCount,
          transport: swarm.transport,
          connectionState: swarm.connectionState,
          peerId: swarm.peerId
        } : null;
      }, { timeout: 20000 }).toEqual(expect.objectContaining({
        role: 'provider',
        peerCount: 1,
        connectionState: 'connected'
      }));

      await expect.poll(async () => {
        const swarm = await getSwarmSnapshot(peerPage);
        return swarm ? {
          role: swarm.role,
          peerCount: swarm.peerCount,
          providerCount: swarm.providerCount,
          transport: swarm.transport,
          connectionState: swarm.connectionState,
          peerId: swarm.peerId
        } : null;
      }, { timeout: 20000 }).toEqual(expect.objectContaining({
        role: 'consumer',
        peerCount: 1,
        providerCount: 1,
        connectionState: 'connected'
      }));
    } finally {
      await context.close();
    }
  });
});

test.describe('Connection Selection', () => {
  test('shows Doppler, direct, and proxy brain options', async ({ page }) => {
    await openBoot(page);

    await expect(page.locator('[data-action="choose-browser"]')).toBeVisible();
    await expect(page.locator('[data-action="choose-browser"]')).toContainText('Doppler');
    await expect(page.locator('[data-action="choose-direct"]')).toBeVisible();
    await expect(page.locator('[data-action="choose-proxy"]')).toBeVisible();
  });

  test('does not show a separate Doppler local-model path in direct mode', async ({ page }) => {
    await openBoot(page);

    await page.click('[data-action="choose-direct"]');

    await expect(page.locator('#enable-doppler')).toHaveCount(0);
    await expect(page.locator('#doppler-model-inline')).toHaveCount(0);
  });

  test('selects Gemini 3.5 Flash by default for direct Gemini inference', async ({ page }) => {
    await openBoot(page);

    await page.click('[data-action="choose-direct"]');
    await page.selectOption('#direct-provider', 'gemini');

    await expect(page.locator('#direct-model')).toHaveValue('gemini-3.5-flash');
  });
});

test.describe('Advanced Mapping', () => {
  test('defaults Reploid to the capsule genesis level', async ({ page }) => {
    await unlockAwakenSection(page);

    await page.click('[data-action="advanced-settings"]');
    await expect(page.locator('#advanced-genesis-level')).toHaveValue('capsule');
  });

  test('maps X to the full genesis level', async ({ page }) => {
    await openBoot(page);

    await page.click('.boot-mode-btn[data-mode="x"]');
    await page.click('[data-action="choose-browser"]');
    await page.click(`[data-model="${DEFAULT_DOPPLER_MODEL_ID}"]`);
    await page.locator('#goal-input').fill('Boot into X');
    await page.click('[data-action="advanced-settings"]');
    await expect(page.locator('#advanced-genesis-level')).toHaveValue('full');
  });
});

test.describe('Goal Input', () => {
  test('shows ordered placeholders and unlocks the goal input after inference config', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
    });

    await openBoot(page);
    const goalInput = page.locator('#goal-input');

    if (await goalInput.isVisible().catch(() => false)) {
      await expect(goalInput).toBeVisible();
      return;
    }

    await page.click('[data-action="choose-browser"]');
    await page.click(`[data-model="${DEFAULT_DOPPLER_MODEL_ID}"]`);
    await expect(goalInput).toBeVisible();
  });

  test('shows the self tree browser in Reploid', async ({ page }) => {
    await unlockGoalSection(page);

    await expect(page.locator('.seed-browser-panel')).toBeVisible();
    await expect(page.locator('.seed-browser-panel')).toContainText('Self tree');
    await expect(page.locator('.seed-browser-panel')).toContainText('/self/self.json');
    await expect(page.locator('[data-action="select-self-path"][data-path="/self/boot.json"]')).toBeVisible();
    await expect(page.locator('[data-action="select-self-path"][data-path="/self/runtime.js"]')).toBeVisible();
    await expect(page.locator('[data-action="select-self-path"][data-path="/self/capsule/index.js"]')).toBeVisible();
    await expect(page.locator('.seed-viewer-panel')).toContainText('/self/self.json');
    await expect(page.locator('.seed-viewer-panel')).toContainText('"visibleToolsByMode"');
    await expect(page.locator('.boot-debug-panel')).not.toHaveAttribute('open', '');
    await expect(page.locator('.seed-viewer-panel')).toContainText('"selfHosted": true');
  });

  test('shows Reploid environment editor without bootstrapper toggle', async ({ page }) => {
    await unlockGoalSection(page);

    await expect(page.locator('#environment-input')).toBeVisible();
    await expect(page.locator('[data-action="apply-environment-template"]')).toHaveCount(5);
    await expect(page.locator('#include-bootstrapper-within-self')).toHaveCount(0);
  });

  test('shows runtime preset rail and a single dropdown for the active level', async ({ page }) => {
    await unlockGoalSection(page);

    await expect(page.locator('[data-action="toggle-goal-category"]')).toHaveCount(6);
    await expect(page.locator('[data-action="toggle-goal-category"][data-category="Handwritten RSI Browser Goals"]')).toBeVisible();
    await expect(page.locator('.goal-level-dropdown')).toBeVisible();
    await expect(page.locator('.goal-level-dropdown')).toContainText('L0: Basic Functions');
    expect(await page.locator('.goal-level-dropdown-list .goal-chip').count()).toBeGreaterThanOrEqual(5);
  });

  test('shows generated-goal action', async ({ page }) => {
    await unlockGoalSection(page);

    await expect(page.locator('[data-action="shuffle-goals"]')).toBeVisible();
    await expect(page.locator('[data-action="generate-goal"]')).toBeVisible();
    await expect(page.locator('[data-action="generate-goal"]')).toHaveText('Draft');
  });

  test('shuffle presets updates the goal input', async ({ page }) => {
    await unlockGoalSection(page);

    const goalInput = page.locator('#goal-input');
    await goalInput.fill('');
    await page.locator('[data-action="shuffle-goals"]').click();
    await expect(goalInput).not.toHaveValue('');
  });

  test('switches the preset dropdown when choosing a different runtime level', async ({ page }) => {
    await unlockGoalSection(page);

    await page.locator('[data-action="toggle-goal-category"][data-category="L2: Substrate"]').click();
    await expect(page.locator('.goal-level-dropdown')).toContainText('L2: Substrate');
    expect(await page.locator('.goal-level-dropdown-list .goal-chip').count()).toBeGreaterThanOrEqual(5);
    await expect(page.locator('.goal-level-dropdown')).toContainText('Twin capsule lab');
  });

  test('awaken button exists', async ({ page }) => {
    await unlockAwakenSection(page);

    await expect(page.locator('#awaken-btn')).toBeVisible();
  });

  test('enforces goal maxlength (500 chars)', async ({ page }) => {
    await unlockGoalSection(page);

    const goalInput = page.locator('#goal-input');
    await expect(goalInput).toHaveAttribute('maxlength', '500');
  });
});

test.describe('Reploid Runtime', () => {
  test('awakens into capsule instead of the zero shell', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
    });

    await openHome(page);
    await page.locator('#goal-input').fill('Boot into Capsule');
    await page.locator('#reploid-swarm-enabled').check();
    await page.locator('#awaken-btn').click();

    await page.waitForSelector('#app.active', { timeout: 20000 });
    await expect(page.locator('.capsule-shell')).toBeVisible();
    await expect(page.locator('.capsule-rsi-panel')).toBeVisible();
    await expect(page.locator('.capsule-rsi-panel')).toContainText('RSI Progress');
    await expect(page.locator('.capsule-rsi-panel')).toContainText('Objective');
    await expect(page.locator('.capsule-rsi-panel')).toContainText('Boot into Capsule');
    await expect(page.locator('.capsule-rsi-panel')).toContainText('Evidence');
    await expect(page.locator('.capsule-rsi-panel')).toContainText('Next');
    await expect(page.locator('.capsule-rgr-panel')).toBeVisible();
    await expect(page.locator('.capsule-rgr-panel')).toContainText('Mode');
    await expect(page.locator('.capsule-rgr-panel')).toContainText('Topology');
    await expect(page.locator('.capsule-rgr-panel')).toContainText('Gate');
    await expect(page.locator('.capsule-rgr-panel')).toContainText('Archive');
    await expect(page.locator('.capsule-rgr-panel')).toContainText('Anchors');
    await expect(page.locator('.capsule-slot-row')).toHaveCount(7);
    await expect(page.locator('.capsule-slot-row').first()).toContainText('elite');
    await expect(page.locator('.zero-shell')).toHaveCount(0);
    await expect(page.locator('#history-container')).toBeVisible();
    await expect(page.locator('#zero-human-form')).toHaveCount(0);
    await page.waitForFunction(() => {
      const snapshot = window.REPLOID?.runtime?.getSnapshot?.();
      return !!(snapshot && snapshot.context?.length >= 1 && snapshot.renderedText?.includes('[BOOT]'));
    }, { timeout: 5000 });

    const capsuleSnapshot = await page.evaluate(() => {
      const snapshot = window.REPLOID?.runtime?.getSnapshot?.();
      if (!snapshot) return null;
      return {
        renderedText: snapshot.renderedText,
        context: snapshot.context.map(({ role, origin, content }) => ({ role, origin, content }))
      };
    });

    const vfsState = await page.evaluate(async () => {
      const openDb = () => new Promise((resolve, reject) => {
        const instanceId = window.getReploidInstanceId?.() || window.REPLOID_INSTANCE_ID || null;
        const dbName = instanceId
          ? `reploid-vfs-v0--poolday--${instanceId}`
          : 'reploid-vfs-v0--poolday';
        const request = indexedDB.open(dbName, 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const readEntry = async (db, path) => new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const request = tx.objectStore('files').get(path);
        request.onsuccess = () => resolve(request.result?.content || null);
        request.onerror = () => reject(request.error);
      });
      const listKeys = async (db) => new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const request = tx.objectStore('files').getAllKeys();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
      });

      const db = await openDb();
      return {
        self: await readEntry(db, '/self/self.json'),
        keys: await listKeys(db)
      };
    });

    const self = JSON.parse(vfsState.self);
    expect(capsuleSnapshot).not.toBeNull();
    expect(capsuleSnapshot.renderedText).toContain('[BOOT]');
    expect(capsuleSnapshot.renderedText).toContain('Self:');
    expect(capsuleSnapshot.renderedText).toContain('Bootstrap context:');
    expect(capsuleSnapshot.renderedText).toContain('/self/prompts/kernel.md');
    expect(capsuleSnapshot.renderedText).toContain('/self/blueprints/rgr-runtime-contract.md');
    expect(capsuleSnapshot.renderedText).toContain('/self/blueprints/rgr-slot-topology.md');
    expect(capsuleSnapshot.renderedText).not.toContain('/self/blueprints/rgr-dream-instance-manifest.md');
    expect(capsuleSnapshot.renderedText).not.toContain('Goal:');
    expect(capsuleSnapshot.renderedText).not.toContain('Environment:');
    expect(capsuleSnapshot.renderedText).not.toContain('[USER]');
    expect(capsuleSnapshot.renderedText).not.toContain('[ASSISTANT]');
    expect(capsuleSnapshot.context.slice(0, 1).map((msg) => msg.origin)).toEqual(['bootstrap']);
    expect(capsuleSnapshot.context.some((msg) => msg.origin === 'system')).toBe(true);
    expect(vfsState.keys).not.toContain('/.system/prompt.txt');
    expect(vfsState.keys).not.toContain('/.system/goal.txt');
    expect(vfsState.keys).not.toContain('/.system/environment.txt');
    expect(vfsState.keys).toContain('/self/self.json');
    expect(vfsState.keys).not.toContain('/self/instances/dream/default.instance.json');
    expect(vfsState.keys).toContain('/self/boot.json');
    expect(vfsState.keys).toContain('/self/identity.json');
    expect(vfsState.keys.some((key) => key.startsWith('/bootstrapper/'))).toBe(false);
    expect(self.bootstrapperIncluded).toBeUndefined();
    expect(self.selfPath).toBe('/self/self.json');
    expect(self.productModel).toBe('Reploid');
    expect(self.coreInvariant).toBe('Start small, read blueprints on demand, stage candidates under /shadow.');
    expect(self.blueprints?.indexPath).toBe('/self/blueprint-index.json');
    expect(self.instances).toBeUndefined();
    expect(self.dream).toBeUndefined();
    expect(self.bootPath).toBe('/self/boot.json');
    expect(self.boot.host.startEntry).toBe('/self/host/start-app.js');
    expect(self.boot.kernel.bootEntry).toBe('/self/kernel/boot.js');
    expect(self.goal).toContain('Boot into Capsule');
    expect(self.environment).toContain('Browser-hosted JavaScript runtime with VFS and OPFS.');
    expect(self.selfHosted).toBe(true);
    expect(self.selfModifiable).toBe(true);
    expect(self.networkMode).toBe('swarm');
  });
});

  });
}
