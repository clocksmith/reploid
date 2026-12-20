// CUJ-07: Credits, thread grants, and settlement (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { plaintextExecutionRoute } from "../../packages/reploid/src/chat/execution-policy.js";
import { joinFleetByCode } from "../../server/fleet/join.js";
import { startFleetBrowserBridge } from "../../server/fleet/browser-bridge.js";
import { startFleetService } from "../../server/fleet/service.js";
import { createFleetClient } from "../../server/fleet/client.js";
import { openFleetCredits } from "../../server/fleet/credits.js";
import { createFleetRequester } from "../../server/fleet/requester.js";
import { verifyCreditStatement } from "../../server/fleet/credit-statement.js";
import { createFleetExecutionAdmission } from "../../shared/pool/fleet-execution-admission.js";
import { openComputerIdentity } from "../../server/fleet/computer-identity.js";
import { createAdapterPublicationFixture } from "../fixtures/adapter-publication.js";
import { createReceiptDraft, signReceiptDraft, countersignReceipt, verifyReceipt } from "../../packages/reploid/src/artifacts/receipt.js";
import { measureWholeModelReceipt } from "../../packages/reploid/src/artifacts/whole-model-receipt.js";
import { SELF_SERVE_MODEL, createTestRootIdentity, rootKeySessionApi, settleAnswer, startSelfServeServer } from "../helpers/self-serve-fleet.js";
import { ACCOUNT_KEY_BUNDLE_SCHEMA, createComputerGrant, verifyComputerGrant } from "../../shared/pool/account-root-proof.js";
import { navigateWorkspace, selectComputersTab } from "../fixtures/workspace-navigation.js";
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

/** Show a model choice in Answer on: a ready model sits in the unfolded "Ready now" list (6c948d2ff); others in a folded family. */
async function revealChoice(picker, choice) {
  const folded = picker.locator('details:not([open])').filter({ has: choice });
  if (await folded.count()) await folded.first().locator(':scope > summary').click();
}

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
    const origin = new URL(baseURL).origin;
    const hosted = await startSelfServeServer(root, {
      authMode: 'root-key',
      extraAudiences: [origin],
      unverified: 40
    });
    const context = await browser.newContext({ ...profile.contextOptions, serviceWorkers: 'block' });
    const page = await context.newPage();
    let bridge = null;
    try {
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

      await page.goto('/');
      await page.locator('[data-chat-workspace]').waitFor();

      // The browser preferences survive reload independently of the native host paired below.
      await navigateWorkspace(page, 'computers');
      await selectComputersTab(page, 'contribute');
      const device = page.locator('[data-this-computer]');
      const answers = device.getByRole('switch', { name: 'Answer requests' });
      const files = device.getByRole('switch', { name: 'Share model files' });
      const downloads = device.locator('[data-automatic-downloads]');
      // This browser has no GPU: Answer requests is drawn off and disabled (c28b91a5e) while the saved default stays on.
      await expect(answers).not.toBeChecked();
      await expect(answers).toBeDisabled();
      expect(await page.evaluate(() => localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'))).not.toBe('false');
      await expect(files).toBeChecked();
      await files.click();
      await expect(files).not.toBeChecked();
      // Automatic downloads lives on Computers since c28b91a5e removed the Settings copy.
      await expect(downloads).toHaveAttribute('aria-checked', 'true');
      await downloads.click();
      await expect(downloads).toHaveAttribute('aria-checked', 'false');
      await page.reload();
      await expect(device).toBeVisible({ timeout: 30000 });
      await expect(downloads).toHaveAttribute('aria-checked', 'false');
      await expect(answers).not.toBeChecked();
      await expect(files).not.toBeChecked();
      expect(await page.evaluate(() => localStorage.getItem('REPLOID_PRODUCER_COMPUTE_CHOICE'))).not.toBe('false');

      // Pair the account with the computer whose fingerprint the native join printed (no Google sign-in).
      await selectComputersTab(page, 'devices');
      const account = page.locator('[data-fleet-account]');
      await expect(account.locator('[data-fleet-sign-in-google]')).toHaveCount(0);
      await account.locator('[data-fleet-create]').click();
      await expect(account.locator('[data-fleet-balance] dd')).toHaveText(['40']);
      await expect(account.locator('[data-fleet-balance] dt')).toHaveText(['Available credits']);

      await account.locator('[data-fleet-pair]').click();
      const dialog = page.locator('[data-fleet-pair-dialog]');
      const pairingCode = dialog.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      await expect(pairingCode).toBeVisible();
      const code = await pairingCode.textContent();
      await expect(dialog.locator('[data-fleet-pair-command]')).toHaveText(`npx reploid join ${code} --service http://127.0.0.1`); // the test service is not replo.id, so the command names it
      const weightsDirectory = path.join(root, 'weights');
      let printed = null;
      const joining = joinFleetByCode({ code, service: hosted.origin, name: 'Laptop', bridgePort, pollMs: 100,
        stateDirectory: path.join(root, 'laptop'), weightsDirectory, onClaimed: ({ fingerprint }) => { printed = fingerprint; } });
      await expect(dialog.getByText('Laptop', { exact: true })).toBeVisible({ timeout: 10000 });
      await expect.poll(() => printed).toBeTruthy();
      await expect(dialog.getByText(printed, { exact: true })).toBeVisible();
      await dialog.locator('[data-fleet-pair-confirm]').click();
      const joined = await joining;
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

      // The paired computer earns from a second root-key account, then spends from the browser.
      const identity = JSON.parse(await readFile(joined.identityFile, 'utf8'));
      expect(host.accountGrant).toBeTruthy();
      expect(await verifyComputerGrant(host.accountGrant, { expectedComputerId: identity.peerId }))
        .toMatchObject({ computerParticipantId: identity.peerId, role: 'worker' });
      const otherIdentity = await createTestRootIdentity();
      const otherApi = rootKeySessionApi(hosted.origin, otherIdentity);
      await otherApi('POST', '/v1/fleet/account', {});
      const otherPairing = await otherApi('POST', '/v1/fleet/pairings', {});
      const otherJoin = joinFleetByCode({ code: otherPairing.code, service: hosted.origin, name: 'Another person', pollMs: 50,
        stateDirectory: path.join(root, 'other'), bridgePort: await freePort() });
      let claim;
      do { claim = await otherApi('GET', `/v1/fleet/pairings/${otherPairing.id}`); } while (claim.state !== 'claimed');
      const otherGrant = await createComputerGrant({
        accountIdentity: otherIdentity,
        computerParticipantId: claim.computer.participantId,
        computerName: claim.computer.name
      });
      await otherApi('POST', `/v1/fleet/pairings/${otherPairing.id}/confirm`, { fingerprint: claim.computer.fingerprint, grant: otherGrant });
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
      await revealChoice(modelPicker, choice);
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
      await selectComputersTab(page, 'devices');
      await expect(account.locator('[data-fleet-balance] dd')).toHaveText(['51'], { timeout: 15000 });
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
      const keyDownload = page.waitForEvent('download');
      await account.locator('[data-fleet-export-key]').click();
      const savedKey = await keyDownload;
      expect(savedKey.suggestedFilename()).toBe('reploid-account-key.json');
      const keyBundle = JSON.parse(await readFile(await savedKey.path(), 'utf8'));
      expect(keyBundle).toMatchObject({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: host.accountGrant.accountKeyId });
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
  const origin = new URL(baseURL).origin;
  const hosted = await startSelfServeServer(root, {
    authMode: 'root-key',
    extraAudiences: [origin],
    unverified: 40
  });
  const context = await browser.newContext({ ...VIEWPORTS[0].contextOptions, serviceWorkers: 'block' });
  const page = await context.newPage();
  let bridge = null;
  try {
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

    await page.goto('/');
    await page.locator('[data-chat-workspace]').waitFor();
    await navigateWorkspace(page, 'computers');
    await selectComputersTab(page, 'devices');
    const account = page.locator('[data-fleet-account]');
    await expect(account.locator('[data-fleet-sign-in-google]')).toHaveCount(0);
    await account.locator('[data-fleet-create]').click();
    await expect(account.locator('[data-fleet-balance] dd')).toHaveText(['40']);

    await account.locator('[data-fleet-pair]').click();
    const dialog = page.locator('[data-fleet-pair-dialog]');
    const code = await dialog.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/).textContent();
    const joining = joinFleetByCode({ code, service: hosted.origin, name: 'Laptop', bridgePort, pollMs: 100,
      stateDirectory: path.join(root, 'laptop'), weightsDirectory: path.join(root, 'weights') });
    await expect(dialog.getByText('Laptop', { exact: true })).toBeVisible({ timeout: 10000 });
    await dialog.locator('[data-fleet-pair-confirm]').click();
    const joined = await joining;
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
    await revealChoice(modelPicker, choice);
    await choice.click();
    await expect(page.locator('[data-model-picker]')).toBeHidden();
    await expect(page.locator('[data-model-status]')).toHaveText('This answer costs at most 60 service credits. Your account can cover 40 now, so this would be refused before anything is sent. Serving answers for others earns more.');
    await page.locator('[data-composer-input]').fill('What is the capital of France?');
    await page.locator('[data-composer-send]').click();
    await expect(page.locator('[data-message-stream]')).toContainText('Not sent. Not enough service credits: this answer can cost up to 60 and your account can spend 40 now.');
    await navigateWorkspace(page, 'computers');
    await selectComputersTab(page, 'devices');
    await expect(account.locator('[data-fleet-balance] dd')).toHaveText(['40']);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
    await bridge?.close();
    await hosted.close();
    await rm(root, { recursive: true, force: true });
  }
});

const DESKTOP_AND_NARROW = [
  { name: 'desktop-1280x800', contextOptions: { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false } },
  { name: 'narrow-390x844', contextOptions: { viewport: { width: 390, height: 844 }, isMobile: false, hasTouch: false } }
];

for (const profile of DESKTOP_AND_NARROW) {
  test(`${profile.name}: flagship zero-weights paid adapter flow with keyboard navigation, mid-request disconnect failover, explicit re-approval, and offline receipt verification`, async ({ browser, baseURL }) => {
    const root = await mkdtemp(path.join(os.tmpdir(), `flagship-paid-failover-${profile.name}-`));
    const origin = new URL(baseURL).origin;
    const hosted = await startSelfServeServer(root, {
      authMode: 'root-key',
      extraAudiences: [origin],
      unverified: 40
    });
    const context = await browser.newContext({ ...profile.contextOptions, serviceWorkers: 'block' });
    const page = await context.newPage();
    let bridge = null, fleetService = null, credits = null;
    try {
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

      await page.goto('/');
      await page.locator('[data-chat-workspace]').waitFor();
      await navigateWorkspace(page, 'computers');
      await selectComputersTab(page, 'devices');
      const account = page.locator('[data-fleet-account]');
      await expect(account.locator('[data-fleet-sign-in-google]')).toHaveCount(0);
      await account.locator('[data-fleet-create]').click();
      await account.locator('[data-fleet-pair]').click();
      const pairDialog = page.locator('[data-fleet-pair-dialog]');
      const code = await pairDialog.getByText(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/).textContent();
      const joining = joinFleetByCode({ code, service: hosted.origin, name: 'Laptop', bridgePort, pollMs: 100,
        stateDirectory: path.join(root, 'laptop'), weightsDirectory: path.join(root, 'weights') });
      await expect(pairDialog.getByText('Laptop', { exact: true })).toBeVisible({ timeout: 10000 });
      await pairDialog.locator('[data-fleet-pair-confirm]').click();
      const joined = await joining;

      const requester = JSON.parse(await readFile(joined.identityFile, 'utf8'));
      const hostConfig = JSON.parse(await readFile(joined.hostFile, 'utf8'));
      const prefProvider = await openComputerIdentity(path.join(root, 'preferred.json'));
      const fallbackProvider = await openComputerIdentity(path.join(root, 'fallback.json'));
      const author = await openComputerIdentity(path.join(root, 'author.json'));
      const adapterBytes = Buffer.from('flagship-paid-adapter-safetensors');
      const adapterHash = 'sha256:' + createHash('sha256').update(adapterBytes).digest('hex');
      const adapterIdentity = 'sha256:' + createHash('sha256').update('flagship-lora:' + adapterHash).digest('hex');
      const answerFee = { schema: 'reploid.adapter-answer-fee/v1', unit: 'noncash-service-credit', amount: 5, payee: author.peerId, adapterIdentity };
      const { publication } = await createAdapterPublicationFixture({
        answerFee,
        origin: { provider: 'gcs', bucket: 'private-adapters', object: 'adapters/flagship', generation: '1' },
        base: { modelId: SELF_SERVE_MODEL.id, manifestHash: SELF_SERVE_MODEL.identity },
        catalogAdapter: {
          id: 'paid-lora', identity: adapterIdentity, baseModelIdentity: SELF_SERVE_MODEL.identity,
          artifact: { sizeBytes: adapterBytes.byteLength, hash: adapterHash },
          manifest: { id: 'paid-lora', name: 'Paid LoRA', baseModel: SELF_SERVE_MODEL.id, rank: 8, alpha: 16, targetModules: ['q_proj'],
            weightsFormat: 'safetensors', weightsSize: adapterBytes.byteLength, checksum: adapterHash.slice(7), checksumAlgorithm: 'sha256' }
        }
      });
      const adapterSpec = {
        id: 'paid-lora', name: 'Paid LoRA', identity: adapterIdentity, baseModelIdentity: SELF_SERVE_MODEL.identity,
        artifact: { sizeBytes: adapterBytes.byteLength, hash: adapterHash }, publication,
        manifest: { id: 'paid-lora', name: 'Paid LoRA', baseModel: SELF_SERVE_MODEL.id, rank: 8, alpha: 16, targetModules: ['q_proj'],
          weightsFormat: 'safetensors', weightsPath: 'adapter.safetensors', weightsSize: adapterBytes.byteLength, checksum: adapterHash.slice(7), checksumAlgorithm: 'sha256' }
      };
      const baseModelWithAdapter = { ...SELF_SERVE_MODEL, name: 'Qwen 3.5 2B', generation: { maxTokens: 12 }, availableAdapters: [adapterSpec] };
      const computers = [
        { id: joined.computerId, name: 'Laptop', ownerId: 'owner-req', providers: [{ participantId: requester.peerId, publicJwk: requester.publicJwk }] },
        { id: 'pref-host', name: 'Preferred Contributor', ownerId: 'owner-pref', providers: [{ participantId: prefProvider.peerId, publicJwk: prefProvider.publicJwk }] },
        { id: 'fallback-host', name: 'Fallback Contributor', ownerId: 'owner-fallback', providers: [{ participantId: fallbackProvider.peerId, publicJwk: fallbackProvider.publicJwk }] },
        { id: 'author-host', name: 'Author Press', ownerId: 'owner-author', providers: [{ participantId: author.peerId, publicJwk: author.publicJwk }] }
      ];
      credits = await openFleetCredits({
        file: path.join(root, 'private-credits.sqlite'),
        computers,
        policy: { schema: 'reploid.service-credit-policy/v1', version: 'flagship/1', unit: 'noncash-service-credit',
          creditsPerOutputToken: 1, maxDebt: 50, maxTotalDebt: 100, maxOutputTokens: 20, maxPendingPerComputer: 2,
          maxClockSkewMs: 10000, maxRequestMs: 60000, allowSameOwner: false, wholeModelTerminalCharge: 0 },
        paidAdapterPublications: [publication],
        models: [baseModelWithAdapter]
      });
      fleetService = await startFleetService({
        credits, models: [baseModelWithAdapter],
        placementPolicy: { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 60000, minResidencyMs: 1000, maxRouteCandidates: 10, queuedRequestsPerReplica: 2 }
      });
      // Earn 20 credits by serving an answer beforehand on the private ledger.
      await settleAnswer({ fleetUrl: fleetService.url, consumer: prefProvider, provider: requester, tokens: 20 });

      const reqClient = createFleetClient({ url: fleetService.url, identity: requester });
      let preferredOnline = true;
      let attemptNumber = 0;
      const adapterRouteFor = providerPeerId => plaintextExecutionRoute(
        { model: { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity, adapters: [adapterSpec] } },
        { recipients: [requester.peerId, providerPeerId], route: { schema: 'reploid.paired-whole-route/v1', requester: requester.peerId, providerIdentity: providerPeerId } }
      );
      const flagshipHost = {
        async browserState() {
          const terms = await reqClient.call('terms', { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity, adapterIdentities: [adapterIdentity], mode: 'whole-model' });
          const own = (await reqClient.call('snapshot', {})).accounts[0];
          const spendable = own.balance - own.held + terms.policy.maxDebt;
          const activeProvider = preferredOnline ? prefProvider.peerId : fallbackProvider.peerId;
          const adapterSelection = { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity, adapters: [adapterSpec] };
          return {
            schema: 'reploid.fleet-browser/v1', privacyProtocol: 'reploid.paired-route/v3', poolIdentity: 'sha256:' + 'f'.repeat(64),
            requester: { id: joined.computerId, name: 'Laptop', participantId: requester.peerId },
            models: [
              { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity, name: 'Qwen 3.5 2B', provider: 'doppler', engine: 'dopplerx',
                generation: { maxTokens: 12 }, availability: 'ready',
                creditCap: { maximum: 12, unit: terms.policy.unit, spendable },
                executionRoutes: [{ selection: { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity },
                  route: plaintextExecutionRoute({ model: SELF_SERVE_MODEL }, { recipients: [requester.peerId, activeProvider],
                    route: { schema: 'reploid.paired-whole-route/v1', requester: requester.peerId, providerIdentity: activeProvider } }) }] },
              { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity, name: 'Qwen 3.5 2B', provider: 'doppler', engine: 'dopplerx',
                adapters: [adapterSpec], generation: { maxTokens: 12 }, availability: 'ready',
                creditCap: { maximum: 17, unit: terms.policy.unit, spendable, adapterFee: terms.adapterFee, adapterPublisherName: 'Author Press' },
                executionRoutes: [{ selection: adapterSelection, route: adapterRouteFor(activeProvider) }] }
            ],
            computers: [
              { id: joined.computerId, name: 'Laptop', online: true, participantIds: [requester.peerId], requester: true },
              { id: 'pref-host', name: 'Preferred Contributor', online: preferredOnline, participantIds: [prefProvider.peerId], resident: { modelIdentity: SELF_SERVE_MODEL.identity, mode: 'whole-model' }, activeRequests: 0 },
              { id: 'fallback-host', name: 'Fallback Contributor', online: !preferredOnline, participantIds: [fallbackProvider.peerId], resident: { modelIdentity: SELF_SERVE_MODEL.identity, mode: 'whole-model' }, activeRequests: 0 }
            ],
            at: Date.now()
          };
        },
        balances: () => reqClient.call('snapshot', {}),
        statement: () => reqClient.statement(),
        receipt: id => reqClient.call('request', { id }),
        cancel() {},
        async generate(request, onDelta, onDisclosure) {
          attemptNumber += 1;
          if (attemptNumber === 1) {
            onDisclosure({ recipientIdentity: prefProvider.peerId, requestId: 'req-pref-disconnect' });
            onDelta('Partial before disconnect ');
            preferredOnline = false;
            throw new Error('Peer disconnected mid-answer');
          }
          const providerId = fallbackProvider.peerId;
          const answerText = 'Fallback adapter answer.';
          const participant = {
            async generate(req, controls) {
              const requestId = controls.requestIdPrefix ? `${controls.requestIdPrefix}:${randomUUID()}` : randomUUID();
              if (await controls.requestApproval({ requestId, recipientIdentity: providerId, input: { messages: req.messages } }) !== true) {
                throw new Error('Not approved');
              }
              onDisclosure({ recipientIdentity: providerId, requestId });
              onDelta(answerText);
              const completion = { schema: 'doppler.generation-completion/v1', promptTokenCount: 4, generatedTokenCount: 9, stopReason: 'eos-token' };
              const output = { model: SELF_SERVE_MODEL.id, modelIdentity: SELF_SERVE_MODEL.identity, content: answerText, completion, adapterIdentities: [adapterIdentity] };
              const measured = await measureWholeModelReceipt(req.messages, output);
              const receipt = await countersignReceipt(await signReceiptDraft(await createReceiptDraft({ ...measured,
                provider: providerId, consumer: requester.peerId, model: SELF_SERVE_MODEL.id, jobHash: `request:${requestId}` }), fallbackProvider), requester);
              return { content: answerText, adapterIdentities: [adapterIdentity], execution: { receipt, engine: 'dopplerx' } };
            }
          };
          const fleetRequester = createFleetRequester({ participant, identity: requester, credits: reqClient, maxOutputTokens: 12 });
          const settled = await fleetRequester.generate({
            model: { ...baseModelWithAdapter, adapters: [adapterSpec] },
            acceptedAdapterFee: request.acceptedAdapterFee,
            messages: request.messages
          }, { signal: new AbortController().signal, requestApproval: async () => true });
          return {
            modelId: SELF_SERVE_MODEL.id,
            modelIdentity: SELF_SERVE_MODEL.identity,
            adapterIdentities: [adapterIdentity],
            content: settled.content,
            execution: { placement: 'peer-whole-request', providerIdentity: providerId, engine: 'dopplerx', receipt: settled.execution.receipt },
            serviceCredit: settled.serviceCredit
          };
        }
      };

      bridge = await startFleetBrowserBridge({
        host: flagshipHost, port: bridgePort, origins: [origin],
        token: (await readFile(hostConfig.browserBridge.tokenFile, 'utf8')).trim(),
        claim: hostConfig.browserBridge.claim
      });
      await pairDialog.locator('[data-fleet-use]').click();
      await expect(pairDialog).not.toBeVisible();
      await expect(page.locator('[data-private-computers]')).toContainText('2 online · via Laptop');

      // Keyboard-only navigation: move to Chat and open Answer on using keyboard (Tab / Enter / Escape / Space)
      await navigateWorkspace(page, 'chat');
      await expect(page.locator('[data-open-model]')).toBeVisible();
      await page.locator('[data-open-model]').focus();
      await page.keyboard.press('Enter');
      const modelPicker = page.locator('[data-model-picker]');
      await expect(modelPicker).toBeVisible();
      // Escape closes the sheet, then open again cleanly with Space
      await page.keyboard.press('Escape');
      await expect(modelPicker).toBeHidden();
      await page.locator('[data-open-model]').focus();
      await page.keyboard.press('Space');
      await expect(modelPicker).toBeVisible();

      const baseChoice = page.locator(`[data-model-choice="private:${requester.peerId}:${SELF_SERVE_MODEL.id}"]`);
      await revealChoice(modelPicker, baseChoice);
      await baseChoice.click();
      const adapterRadio = modelPicker.locator(`[data-adapter-choice="private:${requester.peerId}:${SELF_SERVE_MODEL.id}:${adapterIdentity}"]`);
      await expect(adapterRadio).toBeVisible();
      await adapterRadio.click();
      await modelPicker.locator('[data-change-model]').click();
      await expect(modelPicker).toBeHidden();

      // Verify pre-send consent answers all 3 questions clearly before Send/Spend
      await expect(page.locator('[data-composer-consent]')).toBeVisible();
      await expect(page.locator('[data-consent-disclosure]')).toContainText('Preferred Contributor');
      await expect(page.locator('[data-consent-disclosure]')).toContainText('can read your prompt');
      await expect(page.locator('[data-consent-ceiling]')).toContainText('17 service credits');
      await expect(page.locator('[data-consent-ceiling]')).toContainText('5 author fee to Author Press');
      await expect(page.locator('[data-consent-ceiling]')).toContainText('12 contributor fee');
      await expect(page.locator('[data-consent-disconnect]')).toContainText('Preferred Contributor leaves mid-answer');
      await expect(page.locator('[data-consent-disconnect]')).toContainText('no double charge');
      await expect(page.locator('[data-model-status]')).toContainText('5 author fee to Author Press');

      // Send prompt via keyboard Enter -> Preferred Contributor disconnects mid-request
      await page.locator('[data-composer-input]').focus();
      await page.keyboard.type('Summarize the adapter answer.');
      await page.keyboard.press('Enter');

      // Disconnect surfaced clearly with Retry action and zero charge on the ledger
      // The partial the leaving contributor streamed stays, with Retry beside it (no pinned product wording).
      await expect(page.locator('[data-message-stream]')).toContainText('Partial before disconnect');
      await expect(page.locator('[data-retry-attempt]')).toBeVisible();
      expect(credits.snapshot().accounts.find(row => row.id === 'owner-req')).toMatchObject({ balance: 20, held: 0 });

      // Retry requires explicit requester approval of Fallback Contributor via RemotePermissionDialog
      await page.locator('[data-retry-attempt]').click();
      const permissionDialog = page.locator('[data-remote-permission]');
      await expect(permissionDialog).toBeVisible();
      await expect(permissionDialog.locator('[data-remote-permission-failover]')).toBeVisible();
      await expect(permissionDialog.locator('[data-remote-permission-cost]')).toContainText('17 service credits');
      await expect(permissionDialog.locator('[data-remote-permission-disconnect]')).toContainText('no double charge');
      await expect(permissionDialog).toContainText(fallbackProvider.peerId);
      await permissionDialog.locator('[data-remote-permission-allow]').click();

      // Single complete answer delivered, zero double charge
      await expect(page.locator('[data-message-id]').last()).toContainText('Fallback adapter answer.');
      await expect(page.locator('[data-answer-credit]').last()).toContainText('14 credits charged for 9 output tokens (includes 5 credits author fee + 9 credits contributor fee)');
      // The line under the answer names the computer that answered, not every computer the request could reach.
      await expect(page.locator('[data-execution-trigger]').last()).toContainText('Fallback Contributor');
      await expect(page.locator('[data-execution-trigger]').last()).not.toContainText('Preferred Contributor');

      // One-click Details shows model, adapter, engine, route, charged amount + reason, and downloadable signed receipt
      await page.locator('[data-execution-trigger]').last().click();
      const activityBox = page.locator('[data-inspected-activity]');
      await expect(activityBox).toContainText('Qwen 3.5 2B');
      await expect(activityBox).toContainText('Paid LoRA');
      await expect(activityBox).toContainText('dopplerx');
      await expect(activityBox).toContainText('Fallback Contributor');
      await expect(activityBox).toContainText('14 credits charged for 9 output tokens (includes 5 credits author fee + 9 credits contributor fee)');

      const receiptDownload = page.waitForEvent('download');
      await page.locator('[data-credit-receipt]').click();
      const savedReceipt = await receiptDownload;
      expect(savedReceipt.suggestedFilename()).toBe('reploid-service-receipt.json');
      const exported = JSON.parse(await readFile(await savedReceipt.path(), 'utf8'));
      expect(exported.schema).toBe('reploid.paid-adapter-service-receipt/v1');
      expect(await verifyReceipt(exported.receipt.evidence)).toMatchObject({ providerValid: true, consumerValid: true });
      expect(await verifyCreditStatement(exported.statement, {
        computers,
        expectedPaidReceipts: [exported.receipt.evidence]
      })).toMatchObject({ ok: true, statedBalance: 6, recomputedBalance: 6, missingExpectedPaidReceipts: [], uncheckedCount: 0 });
      expect(credits.snapshot().accounts.find(row => row.id === 'owner-fallback')).toMatchObject({ balance: 9, held: 0 });
      expect(credits.snapshot().accounts.find(row => row.id === 'owner-author')).toMatchObject({ balance: 5, held: 0 });
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await context.close();
      await bridge?.close();
      await fleetService?.close();
      credits?.close?.();
      await hosted.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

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

// The real page, the real account service and ledger, and no GPU: the browser enrolls its own key as a computer on
// the account. Nothing is served here, so this shows enrollment and the switch, not an earned credit.
test.describe("@ui browser-earns-credits", () => {
  for (const width of [320, 390]) {
    test(`${width}px: Earn with this browser enrolls the browser with nothing to type, and removing it turns earning off`, async ({ browser, baseURL }, info) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'browser-earns-'));
      const origin = new URL(baseURL).origin;
      const hosted = await startSelfServeServer(root, { authMode: 'root-key', extraAudiences: [origin], unverified: 40 });
      const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      try {
        await page.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin === origin && url.pathname.startsWith('/v1/fleet')) {
            return route.fulfill({ response: await route.fetch({ url: hosted.origin + url.pathname + url.search }) });
          }
          return url.origin === origin ? route.continue() : route.abort();
        });
        await page.routeWebSocket('**/*', socket => socket.close());
        await page.goto('/');
        await page.locator('[data-chat-workspace]').waitFor();
        await navigateWorkspace(page, 'computers');
        await selectComputersTab(page, 'devices');
        const account = page.locator('[data-fleet-account]');
        await account.locator('[data-fleet-create]').click();
        await expect(account.locator('[data-fleet-balance] dd')).toHaveText(['40']);

        const earn = account.locator('[data-fleet-earn]'), control = earn.getByRole('switch', { name: 'Earn with this browser' });
        await expect(control).toHaveAttribute('aria-checked', 'false');
        await expect(account.locator('[data-fleet-computer]')).toHaveCount(0);
        await control.click();
        await expect(control).toHaveAttribute('aria-checked', 'true');
        // No model is loaded without a GPU, so the browser is listed and waits.
        await expect(earn).toContainText('Waiting for a model in this browser');
        const row = account.locator('[data-fleet-computer]');
        await expect(row).toHaveCount(1);
        // Named for the account's other computers, and marked as this browser here.
        await expect(row).toContainText(/browser/i);
        await expect(row).toContainText(/This browser · [0-9A-F]{4}-[0-9A-F]{4}/);
        // The switch has a touch-sized target and the account never scrolls sideways at this width.
        const bounds = await control.boundingBox();
        expect(Math.min(bounds.width, bounds.height)).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await info.attach(`earn-with-this-browser-${width}.png`, { contentType: 'image/png', body: await account.screenshot() });

        // Off and on again keeps the one computer, across a reload.
        await control.click();
        await expect(control).toHaveAttribute('aria-checked', 'false');
        await page.reload();
        await page.locator('[data-chat-workspace]').waitFor();
        await navigateWorkspace(page, 'computers');
        await selectComputersTab(page, 'devices');
        await expect(row).toHaveCount(1);
        await control.click();
        await expect(control).toHaveAttribute('aria-checked', 'true');
        await expect(row).toHaveCount(1);

        // Removing this browser from the account turns the switch off.
        await row.getByRole('button', { name: 'Remove' }).click();
        await expect(control).toHaveAttribute('aria-checked', 'false');
        await expect(row).toContainText('Removed');
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await context.close();
        await hosted.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});
