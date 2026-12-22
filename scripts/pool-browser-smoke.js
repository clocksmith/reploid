#!/usr/bin/env node
import { hostedApiUrl } from '../shared/config/hosted-api.js';
import { workspaceControl, navigateWorkspace, selectComputersTab } from '../tests/fixtures/workspace-navigation.js';
import { workspaceNavigationIssue } from './deploy-surface-layout.js';

const args = process.argv.slice(2);
const allowLocal = args.includes('--allow-local') || process.env.REPLOID_POOL_SMOKE_ALLOW_LOCAL === '1';
// A static release whose changes do not depend on the pool: the pages and their checks run, the pool's do not, and
// the result says the pool's features are unverified. The pages must still load while the pool is unavailable.
const withoutPool = args.includes('--without-pool');
const positionalUrl = args.find((arg) => !arg.startsWith('-'));
const baseUrl = (positionalUrl || process.env.REPLOID_POOL_SMOKE_URL || '').replace(/\/+$/, '');

if (!baseUrl) {
  console.error('REPLOID_POOL_SMOKE_URL or first argument is required');
  process.exit(1);
}

// Deployment checks exercise the real application without injecting a model.
// The separate distributed test proves acquisition, generation and recovery.
const routes = args.includes('--quick')
  ? ['/', '/network', '/models', '/ask']
  : ['/', '/work', '/network', '/models', '/improve', '/examples', '/ask', '/compute', '/records', '/history'];
const requiredSelectors = {
  '/': '[data-network-workspace]',
  '/work': '[data-composer-area]',
  '/network': '[data-network-workspace]',
  '/models': '[data-route-page-content="models"]',
  // Past attempts render only once this visitor has some; a fresh release visitor has none.
  '/improve': '[data-route-page-content="improve"]',
  '/examples': '[data-pool-home-ask-form]',
  '/ask': '[data-pool-run-prompt]',
  '/compute': '[data-pool-provider-worker-toggle]',
  '/records': '[data-pool-record-ledger]',
  '/history': '[data-pool-record-ledger]'
};

const { chromium, expect } = await import('@playwright/test');
const channel = args.find(arg => arg.startsWith('--channel='))?.slice('--channel='.length);
const browser = await chromium.launch({ ...(channel ? { channel } : {}) });

// Answer requests defaults on, but shows off and disabled in a browser that cannot serve (c28b91a5e).
const expectContributionDefault = async (toggle) => {
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', await toggle.isDisabled() ? 'false' : 'true');
};

const context = await browser.newContext();
const weightRequests = [], browserErrors = [];
context.on('request', request => {
  if (/huggingface\.co|shard_\d+\.bin/.test(request.url())) weightRequests.push(request.url());
});
context.on('page', page => page.on('pageerror', error => browserErrors.push(error.message)));
const page = await context.newPage();
const failures = [];

const gotoRoute = async (targetPage, route) => {
  const response = await targetPage.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
  if (!response || !response.ok()) failures.push(`${route} returned ${response?.status() || 'no response'}`);
  await targetPage.waitForSelector('.pool-home', { timeout: 30000 });
  return response;
};

// Mesh, Jobs, Chat and Settings share the primary workspace. Specialist routes use the same responsive navigation.
const WORKSPACE_ROUTES = ['/', '/work'];
const VIEWPORTS = [{ width: 1440, height: 1000 }, { width: 390, height: 844 }];
const PHONE_MAX_WIDTH = 760;
const DESTINATIONS = ['Mesh', 'Jobs', 'Chat', 'Settings'];

/** The one visible set of destinations: the bottom bar on phones, the header on desktop. */
const expectDestinations = async (routePage, phone) => {
  const toolbar = routePage.locator('[data-chat-rail-toolbar]'), tabs = routePage.locator('[data-workspace-tabs]');
  await expect(toolbar).toBeVisible();
  await expect(tabs).toHaveCount(phone ? 1 : 0);
  await expect((phone ? tabs : toolbar).getByRole('link')).toHaveText(DESTINATIONS);
  if (phone) await expect(toolbar.getByRole('link')).toHaveCount(0);
};

/** Chat as a visitor reaches it: `/` opens Mesh and Chat is one press away; `/work` was made for asking. */
const checkWorkspaceAtLoad = async (routePage, opensMesh) => {
  const workspace = routePage.locator('[data-chat-workspace]');
  await expect(workspace).toBeVisible();
  await expect(routePage.locator('.pool-primary-nav')).toHaveCount(0);
  const toolbar = routePage.locator('[data-chat-rail-toolbar]');
  await expectDestinations(routePage, routePage.viewportSize().width <= PHONE_MAX_WIDTH);
  if (opensMesh) {
    await expect(routePage.locator('[data-network-workspace] h1')).toHaveText('Mesh');
    await navigateWorkspace(routePage, 'chat');
  }
  await expect(await workspaceControl(routePage, 'chat')).toHaveAttribute('aria-current', 'page');
  await navigateWorkspace(routePage, 'threads');
  await expect(routePage.locator('[data-threads-dialog] [data-new-thread]')).toHaveText(/^New (chat|thread)$/);
  await routePage.locator('[data-close-threads]:visible').click();
  await expect(toolbar.locator('[data-new-thread]')).toHaveCount(0);
  await expect(routePage.locator('[data-threads-dialog]')).toBeHidden();
  await expect(routePage.locator('[data-network-workspace]:visible')).toHaveCount(0);
  await expect(routePage.locator('.pool-workspace[data-end-open]')).toHaveCount(0);
  await expect(await workspaceControl(routePage, 'computers')).not.toHaveAttribute('aria-current');
  // One chooser belongs to the composer; the removed model-card list must not return.
  await expect(routePage.locator('[data-production-shared]')).toHaveCount(0);
  await expect(routePage.locator('[data-production-device]')).toBeHidden();
  const chooser = routePage.locator('[data-open-model]');
  await expect(chooser).toHaveCount(1);
  await expect(routePage.locator('[data-composer-area] [data-open-model]')).toBeVisible();
  await expect(routePage.locator('[data-model-picker]')).toBeHidden();
  await chooser.focus();
  await chooser.press('Enter');
  await expect(routePage.locator('[data-model-picker]')).toBeVisible();
  await routePage.keyboard.press('Escape');
  await expect(routePage.locator('[data-model-picker]')).toBeHidden();
  await expect(chooser).toBeFocused();
};

const workspaceFrameFailures = async (routePage, route, width) => {
  const frame = await routePage.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { navigation: box('[data-chat-rail-toolbar]'), tabs: document.querySelector('[data-workspace-tabs]')?.getBoundingClientRect().toJSON(), content: document.querySelector('.pool-workspace-main').getBoundingClientRect().toJSON(),
      area: box('[data-conversation-area]'), composer: box('[data-composer-area]'), input: box('[data-composer-input]'), send: box('[data-composer-send]'),
      model: box('[data-open-model]'), viewport: { width: innerWidth, height: innerHeight }, overflowX: document.documentElement.scrollWidth - innerWidth };
  });
  const found = [], at = `${route} at ${width}px`, center = rect => rect.x + rect.width / 2, detail = JSON.stringify(frame);
  if (frame.overflowX > 1) found.push(`${at}: page scrolls horizontally: ${detail}`);
  const navFailure = workspaceNavigationIssue(frame);
  if (navFailure) found.push(`${at}: ${navFailure}: ${detail}`);
  if (width <= PHONE_MAX_WIDTH && Math.abs(center(frame.content) - frame.viewport.width / 2) > 1) found.push(`${at}: conversation is not centered in the viewport: ${detail}`);
  if (Math.abs(center(frame.composer) - center(frame.area)) > 1) found.push(`${at}: composer is not centered in the conversation: ${detail}`);
  if (frame.composer.right > frame.viewport.width - 8) found.push(`${at}: composer reaches the viewport edge: ${detail}`);
  if (frame.model.left < frame.composer.left - 1 || frame.model.right > frame.composer.right + 1
    || frame.model.top < frame.composer.top - 1 || frame.model.bottom > frame.composer.bottom + 1) {
    found.push(`${at}: model chooser escapes the composer: ${detail}`);
  }
  if (width <= PHONE_MAX_WIDTH) {
    for (const name of ['input', 'send', 'model']) {
      if (frame[name].top < frame.navigation.bottom - 1 || frame[name].bottom > frame.tabs.top + 1) found.push(`${at}: ${name} is not between the header and the bottom bar: ${detail}`);
    }
  }
  return found;
};

const appBarFrameFailures = async (routePage, route, width) => {
  const frame = await routePage.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const workspace = document.querySelector('[data-route-page]');
    const box = node => node.getBoundingClientRect().toJSON();
    const content = workspace.querySelector('.pool-workspace-main');
    return { navigation: box(workspace.querySelector('[data-chat-rail-toolbar]')), content: box(content), page: box(content.firstElementChild),
      tabs: workspace.querySelector('[data-workspace-tabs]')?.getBoundingClientRect().toJSON(), viewport: { width: innerWidth, height: innerHeight } };
  });
  const found = [];
  const navFailure = workspaceNavigationIssue(frame);
  if (navFailure) found.push(`${route} at ${width}px: ${navFailure}: ${JSON.stringify(frame)}`);
  const contentCenter = frame.content.x + frame.content.width / 2;
  const pageCenter = frame.page.x + frame.page.width / 2;
  if (Math.abs(contentCenter - pageCenter) > 1) {
    found.push(route + ' at ' + width + 'px: page is not centered in content column: ' + JSON.stringify(frame));
  }
  return found;
};

// /network opens Mesh; switching to Settings and Chat shows each as a real page and hides the one before.
const checkNetworkInspector = async (routePage) => {
  const computers = await workspaceControl(routePage, 'computers');
  const participants = routePage.locator('[data-inspector-pane="participants"]');
  await expect(participants).toBeVisible();
  await expect(computers).toHaveAttribute('aria-current', 'page');
  await expect(participants.locator('h1').first()).toHaveText('Mesh');
  await expect(participants.locator('[data-computers-heading="network"]')).toBeVisible();
  await expect(participants.locator('[data-insp-device-list]')).toBeVisible();
  await selectComputersTab(routePage, 'contribute');
  // Mesh owns contribution and model file sharing; both default on (opt-out).
  await expectContributionDefault(participants.locator('[data-toggle-contribution]'));
  const fileSharing = participants.locator('[data-toggle-device-files]');
  await expect(fileSharing).toBeVisible();
  await expect(fileSharing).toHaveAttribute('aria-checked', 'true');
  await selectComputersTab(routePage, 'devices');
  await expect(participants.locator('[data-owner-pairing]')).toBeVisible();
  await navigateWorkspace(routePage, 'settings');
  const settings = routePage.locator('[data-inspector-pane="settings"]');
  await expect(settings).toBeVisible();
  await expect(participants).toBeHidden();
  await expect(settings.locator('h1').first()).toHaveText('Settings');
  // Settings no longer repeats the file sharing switch (c28b91a5e).
  await expect(settings.locator('[data-toggle-file-contribution], [data-toggle-device-files]')).toHaveCount(0);
  await navigateWorkspace(routePage, 'chat');
  await expect(settings).toBeHidden();
  await expect(routePage.locator('[data-composer-input]')).toBeVisible();
};

for (const route of routes) {
  const routePage = await context.newPage();
  try {
    console.log(`[pool-smoke] route ${route}`);
    await gotoRoute(routePage, route);
    await routePage.waitForSelector(requiredSelectors[route], { timeout: 30000, state: 'attached' });
    const workspace = WORKSPACE_ROUTES.includes(route);
    for (const [visit, viewport] of VIEWPORTS.entries()) {
      await routePage.setViewportSize(viewport);
      if (route === '/network') {
        if (visit) {
          await navigateWorkspace(routePage, 'computers');
          await selectComputersTab(routePage, 'network');
        }
        await checkNetworkInspector(routePage);
      } else {
        if (workspace) await checkWorkspaceAtLoad(routePage, route === '/' && visit === 0);
        else await expectDestinations(routePage, viewport.width <= PHONE_MAX_WIDTH);
        failures.push(...await (workspace ? workspaceFrameFailures : appBarFrameFailures)(routePage, route, viewport.width));
      }
    }
    if (workspace) {
      for (const selector of ['[data-composer-input]', '[data-composer-send]', '[data-message-stream]']) {
        await routePage.waitForSelector(selector, { timeout: 30000, state: 'attached' });
      }
      if (await routePage.locator('[data-composer-files]').count()) failures.push(route + ' still exposes the composer paperclip');
      if (await routePage.locator('[data-work-example]').count()) failures.push(route + ' still exposes prompt-only task buttons');
    }
    console.log(`[pool-smoke] route passed ${route}`);
  } catch (error) {
    failures.push(`${route} failed: ${error.message}`);
  } finally {
    await routePage.close();
  }
}

try {
  console.log('[pool-smoke] ordinary conversation and unsent draft');
  await gotoRoute(page, '/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await navigateWorkspace(page, 'chat');
  await expect(page.locator('[data-open-model]')).toBeAttached();
  await navigateWorkspace(page, 'threads');
  await expect(page.locator('[data-threads-dialog]')).toBeVisible();
  await expect(page.locator('[data-new-thread]')).toBeVisible();
  await page.locator('[data-new-thread]').click();
  await expect(page.locator('[data-threads-dialog]')).toBeHidden();
  await expect(page.locator('[data-composer-input]')).toBeFocused();
  await expect(page.locator('[data-chat-approval]')).toBeHidden();
  await expect(page.locator('[data-mesh-invite]')).toBeHidden();
  // Compute sharing and cached file sharing, both in Mesh, default on (opt-out).
  await navigateWorkspace(page, 'computers');
  await selectComputersTab(page, 'contribute');
  const computersPane = page.locator('[data-inspector-pane="participants"]');
  await expectContributionDefault(computersPane.locator('[data-toggle-contribution]'));
  await expect(computersPane.locator('[data-toggle-device-files]')).toHaveAttribute('aria-checked', 'true');
  await navigateWorkspace(page, 'chat');
  const draft = 'Unsent deployment check: retain this draft across reload and navigation.';
  await page.locator('[data-composer-input]').fill(draft);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-composer-input]')).toHaveValue(draft);
  await gotoRoute(page, '/work');
  await expect(page.locator('[data-composer-input]')).toHaveValue(draft);
  await expect(page.locator('[data-message-stream] [data-message-id]')).toHaveCount(0);
  await expect(page.locator('[data-chat-approval]')).toBeHidden();
  console.log('[pool-smoke] conversation controls, optional contribution and draft persistence passed');
} catch (error) {
  failures.push(`conversation browser smoke failed: ${error.message}`);
}

if (withoutPool) console.log('[pool-smoke] deployment check not run (--without-pool): pool features unverified');
else try {
  console.log('[pool-smoke] deployment check');
  await gotoRoute(page, '/');
  const deployment = await page.evaluate(async endpoint => {
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error('Coordinator returned HTTP ' + response.status);
    return response.json();
  }, hostedApiUrl('/pool/deployment/check', baseUrl));
  if (allowLocal) {
    if (!deployment.config?.version && !deployment.configVersion) failures.push('/pool/deployment/check did not expose config version');
  } else {
    if (deployment.ok !== true) failures.push('/pool/deployment/check did not return ok=true');
    if (deployment.store?.commitReveal?.supported !== true) failures.push('commit-reveal support missing from deployment check');
    const auth = deployment.identity?.serverAuth;
    if (auth?.protectedDefault !== 'authentication-required' || auth.verifierConfigured !== true
      || !Array.isArray(auth.publicExceptions) || auth.localDevelopment?.configured !== false) {
      failures.push('deployment auth policy lacks protected authentication, explicit exceptions, or permits hosted local bypass');
    }
  }
  console.log('[pool-smoke] deployment check passed');
} catch (error) {
  failures.push(`deployment check failed in browser: ${error.message}`);
}

if (weightRequests.length) failures.push(`Idle requester downloaded model weights: ${weightRequests.join(', ')}`);
if (browserErrors.length) failures.push(`Browser errors: ${browserErrors.join('; ')}`);
await browser.close();

if (failures.length > 0) {
  console.error('Pool browser smoke failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Application browser smoke passed for ${baseUrl}; no model execution asserted${withoutPool ? '; pool not checked, its features unverified' : ''}`);
