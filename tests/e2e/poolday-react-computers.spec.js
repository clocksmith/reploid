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
    const details = panel.getByRole('dialog', { name: 'This computer' });
    await self.click();
    await expect(details.getByText('Output tokens provided')).toBeVisible();
    await expect(details.getByText('Output tokens consumed')).toBeVisible();
    await expect(details).toContainText('Verified shard pieces stored');
    await expect(details).toContainText('Adapters ready for inference');
    await details.getByRole('button', { name: 'Close' }).click();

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

// A contributor's own computer over an injected session (no peer, model or GPU): the page keeps apart what is opted in,
// what is downloaded, what it answers with now and file sharing, names the automatic choice, and opts out by keyboard.
const contributorModel = (id, name, extra = {}) => ({ id, name, selectionId: id, identity: 'sha256:' + id.padEnd(64, '0'), provider: 'doppler',
  source: { baseUrl: 'https://models.invalid/' + id }, providerIds: [], ...extra });

async function contributorFixture(page, scenario) {
  await page.goto('/?room=reploid-default');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible({ timeout: 30000 });
  await page.evaluate(async scenario => {
    const { mountPoolday } = await import('/ui/react/app.js');
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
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
  await expect(self).toHaveAttribute('aria-haspopup', 'dialog');
  const rowHeight = await self.evaluate(row => row.getBoundingClientRect().height);
  expect(rowHeight).toBeLessThanOrEqual(64);
  await self.focus();
  await self.press('Enter');
  await expect(details).toBeVisible();
  await expect(details).toContainText('Output tokens provided45');
  await expect(details).toContainText('Output tokens consumed90');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(self).toBeFocused();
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
    const device = pane(page).locator('[data-this-computer]');
    // Opted in is not serving: the switches are on, nothing is downloaded and nothing is answered.
    await expect(device).toContainText('This computer · Not answering: no model is downloaded');
    await expect(device.locator('[data-device-downloaded]')).toHaveText('No model is downloaded here.');
    await expect(device.locator('[data-compute-sharing-row]')).toContainText('On · waiting for a downloaded model');
    await expect(device.locator('[data-device-files-row]')).toContainText('On · waiting for cached files');
    const disclosure = device.locator('[data-contribution-disclosure]');
    await expect(disclosure).toBeVisible();
    await expect(disclosure).toHaveText('On by default. Answering and file sharing use only downloaded models while this page is open. '
      + 'Turn off any switch or choose Pause all. This browser remembers your choices.');
    // The models it could share say what choosing one does and what Suggested means.
    await device.locator('[data-production-device] > summary').focus();
    await page.keyboard.press('Enter');
    await expect(device.locator('[data-production-model="large"]')).toContainText('Suggested: no visible computer serves this');
    await expect(device.locator('[data-production-selection-notes]')).toContainText('Choosing a model shows its download size and sharing choices before anything starts.');
    await expect(device.locator('[data-production-selection-notes]')).toContainText('A suggestion starts nothing until you choose it.');
    expect(await fits(page)).toBe(true);

    // Opt out of answering with the keyboard: the switch is reachable, shows focus and Space turns it off.
    const answer = device.getByRole('switch', { name: 'Answer requests' });
    await pane(page).getByRole('heading', { name: 'Computers', exact: true }).click();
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
    await expect(device).toContainText('This computer · Not answering · no files to share yet');
    await expect(disclosure).not.toContainText('by default');
    // Pause all turns off what is still on; then the page says both stay off.
    const pause = device.getByRole('button', { name: 'Pause all' });
    await pause.focus();
    await page.keyboard.press('Enter');
    await expect(device.getByRole('switch', { name: 'Share model files' })).toHaveAttribute('aria-checked', 'false');
    await expect(device).toContainText('This computer · Not sharing');
    await expect(disclosure).toHaveText('Answering and file sharing stay off until you turn them on.');
    await expect(pause).toHaveCount(0);
    expect(await page.evaluate(() => window.contributor.commands)).toEqual([['compute', false], ['pause-all']]);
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
    const device = pane(page).locator('[data-this-computer]');
    await expect(device).toContainText('This computer · Ready to answer with Small · sharing its files');
    await expect(device.locator('[data-device-downloaded]')).toHaveText('Downloaded here: Small · Large');
    await expect(device.locator('[data-compute-sharing-row]')).toContainText('Ready');
    await expect(device.locator('[data-device-files-row]')).toContainText('Sharing');
    await device.locator('[data-production-device] > summary').click();
    // The automatic choice is the first downloaded model in catalog order, not the suggested one.
    await expect(device.locator('[data-production-selection-notes]')).toContainText('Chosen automatically: Small, the first downloaded model in catalog order. '
      + 'A model you pick with Change model is used until this page reloads.');
    const change = device.getByRole('button', { name: 'Change model' });
    await change.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('[data-production-model-dialog]');
    await expect(dialog.locator('[data-production-model="small"]')).toContainText('Automatic choice · 1 visible computer serves this · Answering with this model');
    await expect(dialog.locator('[data-production-model="large"]')).toContainText('Suggested: no visible computer serves this · Downloaded');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(await dialog.evaluate(node => [...node.querySelectorAll('button')].every(button => { const box = button.getBoundingClientRect(); return box.left >= -1 && box.right <= innerWidth + 1; }))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog.locator('[data-production-model="small"]')).toBeHidden();
    await expect(change).toBeFocused();
    // File sharing alone is never worded as answering.
    await device.getByRole('switch', { name: 'Answer requests' }).focus();
    await page.keyboard.press('Space');
    await expect(device).toContainText('This computer · Not answering · sharing Small files');
    await expect(device.locator('[data-production-work]')).toHaveText('Sharing model files only. This computer is not answering requests.');
    expect(await fits(page)).toBe(true);
  });
}

test('a browser that cannot run models says so on the Answer requests switch at 320px', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await offline(page, baseURL);
  const issue = 'This browser cannot run models locally. Use a browser with WebGPU or reconnect to network capacity.';
  await contributorFixture(page, { localDownloadIssue: issue, models: [contributorModel('small', 'Small', { providerIds: ['remote-a'] }), contributorModel('large', 'Large')],
    network: { sharing: false, computeEnabled: true, contributionChosen: false, files: { enabled: true, sharing: false } } });
  const device = pane(page).locator('[data-this-computer]');
  await expect(device).toContainText('This computer · Not answering: unavailable in this browser');
  await expect(device.locator('[data-device-unavailable]')).toHaveText(issue);
  await expect(device.locator('[data-compute-sharing-row]')).toContainText('On · unavailable in this browser');
  await device.locator('[data-production-device] > summary').click();
  await expect(device.locator('[data-production-model="small"]')).toBeDisabled();
  await expect(device.locator('[data-production-model="small"]')).toContainText('Unavailable in this browser');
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
    await expect(page.locator('[data-download-explanation]')).toHaveText('Download a model to answer public requests while this page is open. Pause anytime.');
    await expect(page.locator('[data-download-compute] input')).toBeChecked();
    await expect(confirm).toHaveText('Download & share');
    expect(await page.evaluate(() => {
      const dialog = document.querySelector('[data-download-confirm]').closest('dialog');
      return document.documentElement.scrollWidth <= innerWidth + 1
        && [...dialog.querySelectorAll('button, input')].every(node => { const box = node.getBoundingClientRect(); return !box.width || (box.left >= -1 && box.right <= innerWidth + 1); });
    })).toBe(true);
    // Escape cancels: nothing was downloaded or switched, and focus returns to the model that was chosen.
    await page.keyboard.press('Escape');
    await expect(confirm).toBeHidden();
    await expect(row).toBeFocused();
    await expect(panel.getByRole('switch', { name: 'Answer requests' })).toHaveAttribute('aria-checked', 'true');
    await expect(panel.locator('[data-device-downloaded]')).toHaveText('No model is downloaded here.');
  });
}
