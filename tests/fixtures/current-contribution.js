import { expect } from '@playwright/test';
import { navigateWorkspace, selectComputersTab } from './workspace-navigation.js';

/** Shared steps for the real model-contribution and private-room browser journeys. */
export const CACHED_COMPUTE_DEFAULT = 'On · waiting for a downloaded model';
export const CACHED_FILES_DEFAULT = 'On · waiting for cached files';
/** library-adapter.js relayUnavailableReason: informational, connections continue direct-only. */
export const RELAY_DIRECT_ONLY = 'The relay service is unreachable. New connections are direct only, so some computers may not be reachable.';

/**
 * A private discovery room on the local signaling server. Without it, a page on
 * localhost joins the public swarm and the journey would be answered by, and
 * expose its prompts to, unrelated public computers.
 */
export const privateRoom = label => {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `/?swarm=${label}-${suffix}&swarmToken=${label}-capability-${suffix}-0123456789abcdef0123456789`;
};

/** The network message, ignoring the informational direct-only relay notice. */
export const networkProblem = async page => {
  const text = (await page.locator('[data-network-message]').allTextContents()).join('');
  return text === RELAY_DIRECT_ONLY ? '' : text;
};

export async function openComputers(page) {
  if (!await page.locator('[data-inspector-pane="participants"]').isVisible()) {
    await navigateWorkspace(page, 'computers');
  }
  await expect(page.locator('[data-inspector-pane="participants"]')).toBeVisible();
  await selectComputersTab(page, 'contribute');
  const device = page.locator('[data-production-device]');
  if (!await device.evaluate(node => node.open)) await device.locator(':scope > summary').click();
}

export async function openFileSharing(page) {
  if (!await page.locator('[data-inspector-pane=settings]').isVisible()) {
    await navigateWorkspace(page, 'settings');
  }
  const options = page.locator('[data-model-sharing-limits]');
  if (!await options.evaluate(node => node.open)) await options.locator(':scope > summary').click();
}

/** Fresh profiles have compute and file sharing on, waiting for a downloaded model. */
export async function expectCachedSharingDefault(page) {
  await openComputers(page);
  const device = page.locator('[data-this-computer]');
  await expect(device.locator('[data-compute-sharing-row]')).toContainText(CACHED_COMPUTE_DEFAULT);
  await expect(device.locator('[data-toggle-contribution]')).toBeChecked();
  await expect(device.locator('[data-device-files-row]')).toContainText(CACHED_FILES_DEFAULT);
  await expect(device.locator('[data-toggle-device-files]')).toBeChecked();
  await navigateWorkspace(page, 'chat');
}

/**
 * Computers → Activity → a model (or adapter variant) → Download & share.
 * A whole model is downloaded from its catalog origin first; an adapter variant
 * prepares from verified pieces the mesh supplies. Returns the dialog's size line.
 */
export async function contributeModel(page, selectionId) {
  await openComputers(page);
  await page.locator(`[data-production-model="${selectionId}"]`).click();
  await expect(page.locator('[data-model-dialog]')).toBeVisible();
  await expect(page.locator('[data-download-confirm]')).toBeEnabled({ timeout: 60000 });
  const size = await page.locator('[data-download-size]').textContent();
  await page.locator('[data-download-confirm]').click();
  await expect(page.locator('[data-model-dialog]')).toBeHidden();
  return size;
}

/** Authorize the selected model and allowance after review. Sharing itself only exposes cached files. */
export async function confirmFileDownload(page) {
  const sharing = page.locator('[data-toggle-file-contribution]');
  if (await sharing.getAttribute('aria-checked') !== 'true') await sharing.click();
  await expect(sharing).toBeChecked();
  await page.locator('[data-review-file-download]').click();
  await page.getByRole('dialog', { name: 'Review download' }).locator('[data-confirm-file-download]').click();
}

export async function chooseDownloadModel(page, modelId) {
  await page.locator('[data-choose-download-model]').click();
  const picker = page.getByRole('dialog', { name: 'Choose model' });
  await picker.locator(`[data-contribution-model="${modelId}"] input`).click();
  await expect(picker).toBeHidden();
}

export async function seedModelFiles(page, modelId, allowanceMiB) {
  await openFileSharing(page);
  await page.locator('input[data-file-mode=full-model]').check();
  await chooseDownloadModel(page, modelId);
  await page.locator('input[data-file-download]').fill(String(allowanceMiB));
  await confirmFileDownload(page);
}

/** Wait for this computer's compute contribution to reach Ready, failing on any reported problem. */
export async function waitContributionReady(page, { timeout = 600000, log = null } = {}) {
  let last = '';
  await expect.poll(async () => {
    const state = { phase: await page.locator('[data-compute-sharing-row] [id$="-status"]').textContent(),
      progress: (await page.locator('[data-contribution-progress]').allTextContents()).join(''),
      error: await networkProblem(page),
      production: (await page.locator('[data-production-error]').allTextContents()).join(''),
      inspector: (await page.locator('[data-inspector-error]').allTextContents()).join('') };
    const encoded = JSON.stringify(state);
    if (log && encoded !== last) { log(state); last = encoded; }
    if (state.error || state.production || state.inspector || state.phase === 'Failed') {
      throw new Error('Contribution failed: ' + (state.error || state.production || state.inspector || state.phase));
    }
    return state.phase;
  }, { timeout }).toBe('Ready');
}

/** Model picker: one pointer click on a model that can answer applies it (300e38c8f). */
export async function chooseModel(page, selectionId, { timeout = 60000 } = {}) {
  await page.locator('[data-open-model]').click();
  await expect(page.locator('[data-model-picker]')).toBeVisible();
  const choice = page.locator(`[data-model-picker] [data-next-model] input[value="${selectionId}"]`).filter({ visible: true });
  await expect(choice).toBeVisible({ timeout });
  await expect(choice).toBeEnabled({ timeout });
  await choice.click();
  // The composer is inert until the modal picker closes; typing earlier is lost.
  await expect(page.locator('[data-model-picker]')).toBeHidden();
}

/** Current default network permission may already admit the request; older profiles ask once. */
export async function admitRemote(page, hasAttempt, { timeout = 30000 } = {}) {
  await expect.poll(async () => {
    const allow = page.locator('[data-remote-permission] [data-remote-permission-allow]');
    if (await allow.isVisible()) await allow.click();
    return hasAttempt();
  }, { timeout }).toBe(true);
}

/** Stop the active answer: its own Stop beside the answer, or the composer's when the answer is scrolled away. */
export async function stopAnswer(page) {
  await page.locator('[data-answer-stop]:visible, [data-composer-stop]:visible').first().click();
}
