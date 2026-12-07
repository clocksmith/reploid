// CUJ-07: Credits, thread grants, and settlement (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { plaintextExecutionRoute } from "../../packages/reploid/src/chat/execution-policy.js";
import { joinFleetByCode } from "../../server/fleet/join.js";
import { startFleetBrowserBridge } from "../../server/fleet/browser-bridge.js";
import { createFleetClient } from "../../server/fleet/service.js";
import { verifyCreditStatement } from "../../server/fleet/credit-statement.js";
import { createFleetExecutionAdmission } from "../../server/fleet/execution-admission.js";
import { SELF_SERVE_MODEL, sessionApi, settleAnswer, startSelfServeServer } from "../helpers/self-serve-fleet.js";
import { navigateWorkspace } from "../fixtures/workspace-navigation.js";
import { allowRemoteOnce } from "../fixtures/remote-permission.js";
import { resolveServedFile } from "../../server/browser-roots.js";

  test.describe("@ui self-serve-credit-journey", () => {


// Two fresh browser profiles exercise the real page, native join, loopback bridge and signed ledger.
// The native model response and identity-provider sign-in are deterministic fixtures.
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

const VIEWPORTS = [
  { name: 'desktop', contextOptions: { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false } },
  { name: 'mobile', contextOptions: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
];

/** The faked native host: what native-host.js gives its bridge, over the hosted ledger with the joined key. */
function fakeNativeHost({ fleetUrl, identity, computerId, name, provider, maximum = 12 }) {
  const client = createFleetClient({ url: fleetUrl, identity });
  const route = plaintextExecutionRoute({ model: SELF_SERVE_MODEL }, { recipients: [identity.peerId, provider.peerId],
    route: { schema: 'reploid.paired-whole-route/v1', requester: identity.peerId, providerIdentity: provider.peerId } });
  const generated = [];
  return { generated, host: {
    async browserState() {
      const terms = await client.call('terms', SELF_SERVE_MODEL);
      const own = (await client.call('snapshot', {})).accounts[0];
      const spendable = own.balance - own.held + terms.policy.maxDebt;
      return { schema: 'reploid.fleet-browser/v1', privacyProtocol: 'reploid.paired-route/v3', poolIdentity: 'sha256:' + 'd'.repeat(64),
        requester: { id: computerId, name, participantId: identity.peerId },
        models: [{ ...SELF_SERVE_MODEL, name: 'Qwen 3.5 2B', provider: 'doppler', availability: 'ready',
          creditCap: { maximum, unit: terms.policy.unit, spendable },
          executionRoutes: [{ selection: { ...SELF_SERVE_MODEL }, route }] }],
        computers: [{ id: computerId, name, online: true, participantIds: [identity.peerId], requester: true },
          { id: 'another-person', name: 'Another person', online: true, participantIds: [provider.peerId],
            resident: { modelIdentity: SELF_SERVE_MODEL.identity, mode: 'whole-model' }, activeRequests: 0 }],
        at: Date.now() };
    },
    balances: () => client.call('snapshot', {}),
    statement: () => client.statement(),
    receipt: id => client.call('request', { id }),
    cancel() {},
    async generate(request, onDelta, onDisclosure) {
      generated.push(request);
      const terms = await client.call('terms', SELF_SERVE_MODEL);
      const own = (await client.call('snapshot', {})).accounts[0];
      const spendable = own.balance - own.held + terms.policy.maxDebt;
      if (spendable < maximum) {
        throw new Error(`Service-credit admission limit reached: not enough service credits. This answer can cost up to ${maximum} and ${spendable} can be spent now. Nothing was sent.`);
      }
      onDisclosure({ recipientIdentity: provider.peerId, requestId: 'shown' });
      onDelta('Paris is ');
      onDelta('the capital of France.');
      const answer = await settleAnswer({ fleetUrl, consumer: identity, provider, tokens: 9, maxOutputTokens: maximum,
        content: 'Paris is the capital of France.', messages: request.messages });
      return { modelId: SELF_SERVE_MODEL.id, modelIdentity: SELF_SERVE_MODEL.identity, adapterIdentities: [], content: answer.content,
        execution: { placement: 'peer-whole-request', providerIdentity: provider.peerId }, serviceCredit: answer.serviceCredit };
    } } };
}

for (const profile of VIEWPORTS) {
  test(`${profile.name}: clean profile defaults, join host/model config, credited whole-model answer, and reload opt-outs`, async ({ browser, baseURL }) => {
    const root = await mkdtemp(path.join(os.tmpdir(), `self-serve-journey-${profile.name}-`));
    const hosted = await startSelfServeServer(root);
    const context = await browser.newContext({ ...profile.contextOptions, serviceWorkers: 'block' });
    const page = await context.newPage();
    let bridge = null;
    try {
      const origin = new URL(baseURL).origin;
      const bridgePort = await freePort();
      const bridgeOrigin = `http://127.0.0.1:${bridgePort}`;
      // Isolate from public mesh/weights while forwarding /v1/fleet to the loopback self-serve fixture
      // and permitting loopback calls to the local paired host browser bridge.
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === origin && url.pathname.startsWith('/v1/fleet')) {
          const response = await route.fetch({ url: hosted.origin + url.pathname + url.search });
          return route.fulfill({ response });
        }
        return url.origin === origin || url.origin === bridgeOrigin ? route.continue() : route.abort();
      });
      await page.routeWebSocket('**/*', socket => socket.close());
      await page.addInitScript(() => {
        globalThis.REPLOID_FIREBASE_AUTH = { currentUser: null, authStateReady: async () => {} };
        globalThis.REPLOID_FIREBASE_SIGN_IN_WITH_GOOGLE = async auth => {
          auth.currentUser = { uid: 'newcomer', isAnonymous: false, getIdToken: async () => 'test:newcomer:verified' };
        };
      });

      await page.goto('/');
      await page.locator('[data-chat-workspace]').waitFor();

      // The browser preferences survive reload independently of the native host paired below.
      await navigateWorkspace(page, 'computers');
      const device = page.locator('[data-this-computer]');
      const answers = device.getByRole('switch', { name: 'Answer requests' });
      const files = device.getByRole('switch', { name: 'Share model files' });
      await expect(answers).toBeChecked();
      await expect(files).toBeChecked();
      await answers.click();
      await expect(answers).not.toBeChecked();
      await expect(files).toBeChecked();
      await files.click();
      await expect(files).not.toBeChecked();
      await navigateWorkspace(page, 'settings');
      await expect(page.locator('[data-automatic-downloads]')).toHaveAttribute('aria-checked', 'true');
      await page.locator('[data-automatic-downloads]').click();
      await expect(page.locator('[data-automatic-downloads]')).toHaveAttribute('aria-checked', 'false');
      await page.reload();
      await expect(page.locator('[data-inspector-pane="settings"]')).toBeVisible({ timeout: 30000 });
      await expect(page.locator('[data-automatic-downloads]')).toHaveAttribute('aria-checked', 'false');

      await navigateWorkspace(page, 'computers');
      await expect(answers).not.toBeChecked();
      await expect(files).not.toBeChecked();

      // Pair the account with the computer whose fingerprint the native join printed.
      const account = page.locator('[data-fleet-account]');
      await expect(account.locator('[data-fleet-account-status]')).toHaveText('Not signed in');
      await account.locator('[data-fleet-sign-in-google]').click();
      await expect(account.locator('[data-fleet-account-status]')).toHaveText('Signed in · no account yet');
      await account.locator('[data-fleet-create]').click();
      await expect(account.locator('[data-fleet-account-status]')).toHaveText('Balance 0 credits · 40 credits can be spent now');
      await expect(account).toContainText('down to −40');

      await account.locator('[data-fleet-pair]').click();
      const dialog = page.locator('[data-fleet-pair-dialog]');
      const pairingCode = dialog.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      await expect(pairingCode).toBeVisible();
      const code = await pairingCode.textContent();
      await expect(dialog.locator('[data-fleet-pair-command]')).toHaveText(`npx reploid join ${code}`);
      const weightsDirectory = path.join(root, 'weights');
      let printed = null;
      const joining = joinFleetByCode({ code, service: hosted.origin, name: 'Laptop', bridgePort, pollMs: 100,
        stateDirectory: path.join(root, 'laptop'), weightsDirectory, onClaimed: ({ fingerprint }) => { printed = fingerprint; } });
      await expect(dialog.getByText('Laptop', { exact: true })).toBeVisible({ timeout: 10000 });
      await expect.poll(() => printed).toBeTruthy();
      await expect(dialog.getByText(printed, { exact: true })).toBeVisible();
      await dialog.locator('[data-fleet-pair-confirm]').click();
      const joined = await joining;
      await expect(dialog).toContainText('Paired. Start its host, then choose Use for answers.');
      await expect(account.locator('[data-fleet-computers]')).toContainText(printed);

      // Read back the files from the real join.
      const host = JSON.parse(await readFile(joined.hostFile, 'utf8'));
      expect(host).toMatchObject({
        schema: 'reploid.fleet-native/v1',
        computerId: joined.computerId,
        initialModel: 0,
        initialContribution: true,
        daemon: true,
        browserBridge: { origins: [hosted.origin] }
      });
      expect(host.models).toHaveLength(1);
      expect(host.models[0]).toMatchObject({
        mode: 'whole-model',
        directory: path.join(weightsDirectory, SELF_SERVE_MODEL.id),
        model: { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity, provider: 'doppler', generation: { maxTokens: 20 } }
      });
      expect(() => createFleetExecutionAdmission({ credits: {}, model: host.models[0].model })).not.toThrow();
      expect((await stat(joined.identityFile)).mode & 0o777).toBe(0o600);
      expect((await stat(joined.roomTokenFile)).mode & 0o777).toBe(0o600);
      expect((await stat(joined.hostFile)).mode & 0o777).toBe(0o600);

      // The paired computer earns from a second signed account, then spends from the browser.
      const identity = JSON.parse(await readFile(joined.identityFile, 'utf8'));
      const otherApi = sessionApi(hosted.origin, 'test:other:verified');
      await otherApi('POST', '/v1/fleet/account', {});
      const otherPairing = await otherApi('POST', '/v1/fleet/pairings', {});
      const otherJoin = joinFleetByCode({ code: otherPairing.code, service: hosted.origin, name: 'Another person', pollMs: 50,
        stateDirectory: path.join(root, 'other'), bridgePort: await freePort() });
      let claim;
      do { claim = await otherApi('GET', `/v1/fleet/pairings/${otherPairing.id}`); } while (claim.state !== 'claimed');
      await otherApi('POST', `/v1/fleet/pairings/${otherPairing.id}/confirm`, { fingerprint: claim.computer.fingerprint });
      const provider = JSON.parse(await readFile((await otherJoin).identityFile, 'utf8'));
      expect(provider.peerId).not.toBe(identity.peerId);
      await settleAnswer({ fleetUrl: hosted.fleetUrl, consumer: provider, provider: identity, tokens: 20 });

      const fake = fakeNativeHost({ fleetUrl: hosted.fleetUrl, identity, computerId: joined.computerId, name: 'Laptop', provider });
      bridge = await startFleetBrowserBridge({ host: fake.host, port: bridgePort, origins: [origin],
        token: (await readFile(host.browserBridge.tokenFile, 'utf8')).trim(), claim: host.browserBridge.claim });
      await dialog.locator('[data-fleet-use]').click();
      await expect(dialog).not.toBeVisible();
      await expect(page.locator('[data-private-computers]')).toContainText('2 online · via Laptop');

      // Return to Chat, select the ready paired whole-model entry, and spend from earned credits.
      await navigateWorkspace(page, 'chat');
      await page.locator('[data-open-model]').click();
      const modelPicker = page.locator('[data-model-picker]');
      const choice = page.locator(`[data-model-choice="private:${identity.peerId}:${SELF_SERVE_MODEL.id}"]`);
      const group = modelPicker.locator('details').filter({ has: choice });
      if (!await group.evaluate(node => node.open)) await group.locator(':scope > summary').click();
      await expect(choice).toContainText('Ready');
      await choice.click();
      await expect(page.locator('[data-model-picker]')).toBeHidden();
      await expect(page.locator('[data-model-status]')).toHaveText('This answer costs at most 12 service credits.');
      await expect(page.locator('[data-open-privacy]')).toHaveAccessibleName(/can read your prompt/i);
      await page.locator('[data-composer-input]').fill('What is the capital of France?');
      await page.locator('[data-composer-send]').click();
      await expect(page.locator('[data-message-id]').last()).toContainText('Paris is the capital of France.');
      expect(fake.generated).toHaveLength(1);
      await page.locator('[data-execution-trigger]').last().click();
      await expect(page.locator('[data-inspected-activity]')).toContainText('9 credits charged for 9 output tokens');
      const closeInspector = page.locator('[data-close-inspector]:visible, [data-dialog-close]:visible').first();
      if (await closeInspector.isVisible()) await closeInspector.click();

      // The exported statement must independently account for every credit.
      await navigateWorkspace(page, 'computers');
      await expect(account.locator('[data-fleet-account-status]')).toHaveText('Balance 11 credits · 51 credits can be spent now', { timeout: 15000 });
      await account.locator('[data-fleet-activity-section] > summary').click();
      await expect(account.locator('[data-fleet-activity-section]')).toContainText('Spent 9 credits asking');
      await expect(account.locator('[data-fleet-activity-section]')).toContainText('Earned 20 credits serving');
      const download = page.waitForEvent('download');
      await account.locator('[data-fleet-statement]').click();
      const saved = await download;
      expect(saved.suggestedFilename()).toBe('reploid-account-statement.json');
      const statement = JSON.parse(await readFile(await saved.path(), 'utf8'));
      expect(await verifyCreditStatement(statement, { participantIds: [identity.peerId] }))
        .toMatchObject({ ok: true, statedBalance: 11, recomputedBalance: 11, uncheckedCount: 0 });
    } finally {
      await context.close();
      await bridge?.close();
      await hosted.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('an account that cannot cover the quote sees why before Send and nothing is charged', async ({ browser, baseURL }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'self-serve-refusal-'));
  const hosted = await startSelfServeServer(root);
  const context = await browser.newContext({ ...VIEWPORTS[0].contextOptions, serviceWorkers: 'block' });
  const page = await context.newPage();
  let bridge = null;
  try {
    const origin = new URL(baseURL).origin;
    const bridgePort = await freePort();
    const bridgeOrigin = `http://127.0.0.1:${bridgePort}`;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname.startsWith('/v1/fleet')) {
        const response = await route.fetch({ url: hosted.origin + url.pathname + url.search });
        return route.fulfill({ response });
      }
      return url.origin === origin || url.origin === bridgeOrigin ? route.continue() : route.abort();
    });
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.addInitScript(() => {
      globalThis.REPLOID_FIREBASE_AUTH = { currentUser: null, authStateReady: async () => {} };
      globalThis.REPLOID_FIREBASE_SIGN_IN_WITH_GOOGLE = async auth => {
        auth.currentUser = { uid: 'limited', isAnonymous: false, getIdToken: async () => 'test:limited:verified' };
      };
    });

    await page.goto('/');
    await page.locator('[data-chat-workspace]').waitFor();
    await navigateWorkspace(page, 'computers');
    const account = page.locator('[data-fleet-account]');
    await account.locator('[data-fleet-sign-in-google]').click();
    await account.locator('[data-fleet-create]').click();
    await expect(account.locator('[data-fleet-account-status]')).toHaveText('Balance 0 credits · 40 credits can be spent now');

    await account.locator('[data-fleet-pair]').click();
    const dialog = page.locator('[data-fleet-pair-dialog]');
    const code = await dialog.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/).textContent();
    const joining = joinFleetByCode({ code, service: hosted.origin, name: 'Laptop', bridgePort, pollMs: 100,
      stateDirectory: path.join(root, 'laptop'), weightsDirectory: path.join(root, 'weights') });
    await expect(dialog.getByText('Laptop', { exact: true })).toBeVisible({ timeout: 10000 });
    await dialog.locator('[data-fleet-pair-confirm]').click();
    const joined = await joining;
    await expect(dialog).toContainText('Paired. Start its host, then choose Use for answers.');
    const host = JSON.parse(await readFile(joined.hostFile, 'utf8'));
    const identity = JSON.parse(await readFile(joined.identityFile, 'utf8'));
    const provider = { peerId: 'peer:' + '2'.repeat(24) };
    const fake = fakeNativeHost({ fleetUrl: hosted.fleetUrl, identity, computerId: joined.computerId, name: 'Laptop', provider, maximum: 60 });
    bridge = await startFleetBrowserBridge({ host: fake.host, port: bridgePort, origins: [origin],
      token: (await readFile(host.browserBridge.tokenFile, 'utf8')).trim(), claim: host.browserBridge.claim });
    await dialog.locator('[data-fleet-use]').click();
    await expect(dialog).not.toBeVisible();

    await navigateWorkspace(page, 'chat');
    await page.locator('[data-open-model]').click();
    const modelPicker = page.locator('[data-model-picker]');
    const choice = page.locator(`[data-model-choice="private:${identity.peerId}:${SELF_SERVE_MODEL.id}"]`);
    const group = modelPicker.locator('details').filter({ has: choice });
    if (!await group.evaluate(node => node.open)) await group.locator(':scope > summary').click();
    await choice.click();
    await expect(page.locator('[data-model-picker]')).toBeHidden();
    await expect(page.locator('[data-model-status]')).toHaveText('This answer costs at most 60 service credits. Your account can cover 40 now, so this would be refused before anything is sent. Serving answers for others earns more.');
    await page.locator('[data-composer-input]').fill('What is the capital of France?');
    await page.locator('[data-composer-send]').click();
    await expect(page.locator('[data-message-stream]')).toContainText('Not sent. Not enough service credits: this answer can cost up to 60 and your account can spend 40 now.');
    await navigateWorkspace(page, 'computers');
    await expect(account.locator('[data-fleet-account-status]')).toHaveText('Balance 0 credits · 40 credits can be spent now');
  } finally {
    await context.close();
    await bridge?.close();
    await hosted.close();
    await rm(root, { recursive: true, force: true });
  }
});

  });

  test.describe("thread-grants", () => {


const history = page => page.evaluate(() => JSON.parse(localStorage.getItem('reploid.chat-workspace:v1')));
const send = async (page, text) => {
  await page.locator('[data-composer-input]').fill(text);
  await page.locator('[data-composer-input]').press('Enter');
};
// The first remote request asks once for the contributor permission; every attempt cites it.
const approve = async page => {
  await allowRemoteOnce(page);
  await expect.poll(async () => (await history(page))?.threads.at(-1)?.attempts.at(-1)?.authorization?.source).toBe('permission');
};
const complete = page => expect.poll(async () => (await history(page))?.threads.at(-1)?.attempts.at(-1)?.status).toBe('completed');

test('real WebRTC binds each Send to verified recipients across refresh and replacement with injected inference', async ({ browser }, info) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext()]);
  const [supplier, requester, replacement] = await Promise.all(contexts.map(context => context.newPage()));
  const errors = [];
  const route = '/?swarm=grant-test-' + Date.now() + '&swarmToken=grant-test-capability-0123456789abcdef';
  for (const page of [supplier, requester, replacement]) page.setDefaultTimeout(15000);
  const fixture = (await readFile(resolveServedFile('infrastructure/doppler-runtime-service.js'), 'utf8')).replace('export function createReploidDopplerRuntimeService(', 'function unusedRuntimeService(')
    + (await readFile('tests/fixtures/chat-service.js', 'utf8'))
    + '\nexport function createReploidDopplerRuntimeService() { return createChatTestService(); }';
  try {
    for (const page of [supplier, requester, replacement]) {
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/infrastructure/doppler-runtime-service.js', route => route.fulfill({ contentType: 'text/javascript', body: fixture }));
      // This test qualifies recipient grants, not artifact acquisition. The real
      // three-tab journey separately uses the unmodified file owner and Doppler.
      await page.route('**/host/work-model-files.js', route => route.fulfill({ contentType: 'text/javascript', body: `
        export function createWorkModelFiles() { return {
          attach: async () => {}, close: async () => {}, announce() {},
          getState: () => ({ sharing: false, preparing: false }),
          prepareSource: async model => model.id,
          acquireAdapter: async () => { throw new Error('No fixture adapter'); }
        }; }
      ` }));
      await page.goto(route); await page.locator('[data-chat-workspace]').waitFor();
    }
    const contribute = async page => {
      await page.locator('[data-toggle-inspector]').click();
      await page.locator('[data-inspector-section="device"]').click();
      await page.locator('[data-contribution-model]').selectOption('qwen-3-5-2b-q4k-ef16-af32');
      await page.locator('[data-toggle-contribution]').click();
      await expect(page.locator('[data-contrib-label]')).toHaveText('Ready');
    };
    await contribute(supplier);
    await expect(requester.locator('[data-active-model-select]')).toContainText('ready');
    await send(requester, 'First approved message');
    await approve(requester, true); await complete(requester);
    const original = (await history(requester)).threads[0], grant = original.attempts[0].authorization;
    expect(original.grants).toEqual([]); expect(grant.source).toBe('permission');
    expect(grant.recipientIdentity).toMatch(/^peer:[a-f0-9]{24}$/);
    await send(requester, 'Follow-up without another approval'); await complete(requester);
    await expect(requester.locator('[data-remote-permission]')).not.toHaveAttribute('open');
    await requester.reload(); await requester.locator('[data-toggle-thread-rail]').click(); await requester.locator('[data-thread-item-id]').first().click();
    await send(requester, 'After refresh'); await complete(requester);
    expect((await history(requester)).threads[0].attempts.at(-1).authorization).toMatchObject({ source: 'permission', kind: 'permission', grantId: null });
    await supplier.locator('[data-inspector-section="participants"]').click();
    await supplier.locator('[data-mesh-connect]').click();
    await contribute(replacement);
    await expect(requester.locator('[data-active-model-select]')).toContainText('ready');
    await send(requester, 'A new Send authorizes the replacement recipient');
    await approve(requester); await complete(requester);
    const result = (await history(requester)).threads[0];
    expect(result.attempts.at(-1).authorization.recipientIdentity).not.toBe(grant.recipientIdentity);
    expect(result.attempts.at(-1).authorization.kind).toBe('once');
    expect(result.grants).toEqual([]); expect(result.attempts.at(-1).authorization.source).toBe('send');
    expect(errors).toEqual([]);
    await info.attach('thread-grants.json', { contentType: 'application/json', body: JSON.stringify(result, null, 2) });
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

  });
