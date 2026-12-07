// CUJ-05: Multi-peer mesh execution and split failover (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect, chromium } from "@playwright/test";
import { allowRemoteOnce } from "../fixtures/remote-permission.js";
import { compareCountedLines } from "../fixtures/counted-lines.js";
import express from "express";
import path from "node:path";
import { verifyReceipt } from "../../packages/reploid/src/artifacts/receipt.js";
import { verifyLocalMeshWeights } from "../fixtures/public-mesh-local-weights.js";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { resolveServedFile } from "../../server/browser-roots.js";
import { QUOTE_CASES, extractQuoteCode, evaluateQuoteCode } from "../fixtures/quote-code-evaluation.js";
import { readChatWorkspace } from "../fixtures/chat-workspace-history.js";
import { observeMeshProtocol, expectMeshDiscovery } from "../fixtures/mesh-discovery.js";
import { privateRoom, expectCachedSharingDefault, openComputers, contributeModel, seedModelFiles, networkProblem, stopAnswer } from "../fixtures/current-contribution.js";
import { comparisonInput, COMPARISON_CHECK } from "../../apps/poolday/host/document-comparison.js";
import { tmpdir } from "node:os";
import { createLayerPartitionPlan } from "dopplerx/partitions";
import { observeCooperativePage, compareObservedLogits } from "../fixtures/cooperative-observer.js";
import { inspectExecutorMemory, measureStandaloneDenial, measureStandaloneGeneration, routeDiagnosticModel, inspectConnections } from "../fixtures/capacity-observer.js";
import { physicalWebGpuBrowserOptions, connectPhysicalBrowser } from "../fixtures/physical-webgpu-browser.js";
import { controlSignaling, openParticipantControls } from "../fixtures/signaling-interruption.js";
import { createHash } from "node:crypto";
import { providerStartupError } from "../helpers/pool-provider-startup.js";
import { LAUNCH_MODEL, exactModelContractKey, getEnabledPoolModelContract } from "../../shared/pool/model-contract.js";
import { buildBrowserQualificationCheckEvidence, buildBrowserQualificationObservation, recordBrowserQualificationCheck } from "../../apps/poolday/pool/browser-qualification.js";
import { buildModelArtifactUrls } from "../../shared/pool/model-artifacts.js";

  test.describe("chat-public-mesh", () => {


// Seed operators run separately. This fresh requester uses only the hosted UI,
// automatic discovery, and the ordinary disclosure approval.
test('fresh public browser completes a distributed answer', async ({ browser }, info) => {
  const url = process.env.REPLOID_PUBLIC_URL;
  test.skip(!url, 'REPLOID_PUBLIC_URL identifies the live deployment to qualify');
  test.setTimeout(180000);
  const context = await browser.newContext();
  const page = await context.newPage();
  const weights = [], credentials = [], errors = [];
  page.on('request', request => {
    if (/huggingface\.co|shard_\d+\.bin/.test(request.url())) weights.push(request.url());
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', async response => {
    if (new URL(response.url()).pathname !== '/rtc-config') return;
    const body = await response.json().catch(() => null);
    credentials.push({ status: response.status(), expiresAt: body?.expiresAt ?? null });
  });
  const started = Date.now();
  try {
    await page.goto(url);
    await page.locator('[data-chat-workspace]').waitFor();
    await expect(page.locator('[data-mesh-invite]')).toBeHidden();
    await expect(page.locator('[data-composer-send]')).toBeEnabled({ timeout: 60000 });
    const discoveredMs = Date.now() - started;
    await page.locator('[data-composer-input]').fill('Reply with only the word Hello.');
    await page.locator('[data-composer-send]').click();
    const sent = Date.now();
    await allowRemoteOnce(page);
    const history = () => page.evaluate(() => JSON.parse(localStorage.getItem('reploid.chat-workspace:v1')));
    await expect.poll(async () => {
      const attempt = (await history())?.threads[0]?.attempts[0];
      if (attempt?.status === 'failed') throw Error(attempt.error);
      return attempt?.status;
    }, { timeout: 120000 }).toBe('completed');
    let completed = await history();
    expect(completed.threads[0].messages.at(-1).content.trim()).toBe('Hello');
    expect(completed.threads[0].attempts[0].execution.placement).toBe('two-device-layer-partition');
    const firstAnswerMs = Date.now() - sent;
    const sendNew = async prompt => {
      if (!await page.locator('[data-new-thread]').isVisible()) await page.locator('[data-toggle-thread-rail]').click();
      await page.locator('[data-new-thread]').click();
      await page.locator('[data-composer-input]').fill(prompt);
      await page.locator('[data-composer-send]').click();
      await allowRemoteOnce(page);
      return (await history()).threads.at(-1).id;
    };
    const waitFor = async id => expect.poll(async () => {
      const attempt = (await history()).threads.find(thread => thread.id === id).attempts.at(-1);
      if (attempt.status === 'failed') throw Error(attempt.error);
      return attempt.status;
    }, { timeout: 120000 }).toBe('completed');
    const warmId = await sendNew('What is two plus two? Answer briefly.');
    await waitFor(warmId);
    const longId = await sendNew('Count from one to twenty, one number per line.');
    const briefId = await sendNew('Return only the word YES.');
    await Promise.all([waitFor(longId), waitFor(briefId)]);
    completed = await history();
    expect(completed.threads.find(thread => thread.id === warmId).messages.at(-1).content.trim()).toBe('4');
    const counting = compareCountedLines(completed.threads.find(thread => thread.id === longId).messages.at(-1).content, 20);
    expect(counting, 'The public answer must include every requested number in order').toMatchObject({ passed: true });
    expect(completed.threads.find(thread => thread.id === briefId).messages.at(-1).content.trim()).toBe('YES');
    expect(weights).toEqual([]);
    expect(errors).toEqual([]);
    expect(credentials.some(item => item.status === 200)).toBe(true);
    const bundle = await (await context.request.get(new URL('/config/browser-bundle-manifest.json', url).href)).json();
    await info.attach('public-answer.json', { contentType: 'application/json', body: JSON.stringify({
      url, at: new Date().toISOString(), browser: browser.version(), discoveredMs,
      firstAnswerMs, journeyMs: Date.now() - started, bundle, completed, weights, credentials, errors
    }, null, 2) });
    await page.screenshot({ path: info.outputPath('public-answer.png'), fullPage: true });
  } finally { await context.close(); }
});

  });

  test.describe("public-mesh-failover", () => {


const realModelEnabled = process.env.REPLOID_PUBLIC_MESH_REAL === '1';
const modelDirectory = process.env.DOPPLER_CHAT_MODEL_DIR;
const fixturePort = Number(process.env.REPLOID_MESH_FIXTURE_PORT ?? 0);
const remoteBrowsers = { phone: process.env.REPLOID_MESH_REQUESTER_WS, laptop: process.env.REPLOID_MESH_PRIMARY_BRIDGE_WS };
const getState = page => page.evaluate(() => window.peer.state());
let server, origin, verifiedWeights;
test.beforeAll(async () => {
  const app = express();
  app.get('/', (_request, response) => response.send('<!doctype html><title>Public mesh failover</title>'));
  app.get('/tests/fixtures/public-mesh-failover-peer.js', (_request, response) =>
    response.sendFile(path.resolve('tests/fixtures/public-mesh-failover-peer.js')));
  // Serve the same library sources the release build copies into the vendor tree.
  app.use('/vendor/doppler', express.static('shared/vendor/doppler'));
  app.get('/weights/:name', (request, response) => {
    if (!verifiedWeights?.files.includes(request.params.name)) return response.sendStatus(404);
    return response.sendFile(path.resolve(modelDirectory, request.params.name));
  });
  app.use('/shared/vendor/reploid', express.static('packages/reploid/src'));
  for (const root of ['shared', 'apps/poolday']) app.use('/' + root, express.static(root));
  await new Promise((resolve, reject) => {
    server = app.listen(fixturePort, '127.0.0.1', resolve);
    server.once('error', reject);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));

for (const [title, alternate, physical] of [
  ['losing the only bridge leaves the public model unavailable', false, false],
  ['a surviving public contact introduces a workstation after the first laptop sleeps', true, false],
  ['real Doppler answers after the first public mesh laptop sleeps', true, true]
]) {
  test(title, async ({ browser }, info) => {
    test.skip(physical && !realModelEnabled, 'Set REPLOID_PUBLIC_MESH_REAL=1 and DOPPLER_CHAT_MODEL_DIR to exercise the local model.');
    if (physical) {
      test.setTimeout(240000);
      expect(modelDirectory, 'Supply an existing local catalog model directory').toBeTruthy();
      verifiedWeights = await verifyLocalMeshWeights(modelDirectory);
    }
    const prompt = physical ? 'What is 17 + 25? Answer with the number only.' : 'Mesh disclosure canary: what is two plus two?';
    const weightRequests = [], expectedText = physical ? '42' : '4';
    let answer, deniedAttempt;
    const connections = new Map(), browsersByRole = {};
    const contexts = {}, pages = {}, contacts = {}, snapshots = {}, unexpected = [];
    const invitations = new Set();
    const edge = (from, to) => [from, to].sort().join('/');
    const pair = async (from, to) => {
      invitations.add(edge(from, to));
      await pages[from].evaluate(contact => window.peer.pair(contact), contacts[to]);
      for (const [self, other] of [[from, to], [to, from]]) {
        await expect.poll(async () => (await getState(pages[self])).peers).toContain(other);
      }
    };
    const snapshot = async () => Object.fromEntries(await Promise.all(
      Object.entries(pages).filter(([, page]) => !page.isClosed()).map(async ([id, page]) => [id, await getState(page)])));
    try {
      for (const id of ['laptop', 'workstation', 'phone', ...(alternate ? ['alternate'] : [])]) {
        const endpoint = remoteBrowsers[id];
        if (endpoint && !connections.has(endpoint)) connections.set(endpoint, await chromium.connect(endpoint));
        const engine = connections.get(endpoint) ?? browser;
        browsersByRole[id] = { version: engine.version(), external: Boolean(endpoint) };
        const context = contexts[id] = await engine.newContext();
        await context.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin === origin) {
            if (url.pathname.startsWith('/weights/')) {
              weightRequests.push({ id, name: url.pathname.split('/').at(-1) });
              if (!physical || id !== 'workstation') return route.abort();
            }
            return route.continue();
          }
          unexpected.push(route.request().url()); return route.abort();
        });
        const page = pages[id] = await context.newPage();
        await page.exposeFunction('deliverInvitation', envelope => {
          const { from, to } = envelope.record.body;
          if (from !== id || !invitations.has(edge(from, to))) throw new Error('Unpaired invitation edge ' + edge(from, to));
          void pages[to].evaluate(value => window.peer.receive(value), envelope).catch(error => {
            if (!pages[to].isClosed()) unexpected.push(error.message);
          });
          return true;
        });
        await page.goto(origin);
        contacts[id] = await page.evaluate(async args => {
          window.peer = await import('/tests/fixtures/public-mesh-failover-peer.js');
          return window.peer.start(args.id, args.prompt, args.modelId);
        }, { id, prompt, modelId: physical ? verifiedWeights.modelId : null });
      }
      await pair('workstation', 'laptop');
      if (alternate) await pair('workstation', 'alternate');
      await pages.workstation.evaluate(() => window.peer.offer());
      await pair('phone', 'laptop');
      const first = await pages.phone.evaluate(() => window.peer.lookup());
      expect(first.candidates).toContainEqual(expect.objectContaining({
        peerId: 'workstation', participantId: contacts.workstation.body.participantId }));
      if (physical) {
        await pages.phone.evaluate(() => { window.peer.discover().catch(() => {}); });
        await expect.poll(async () => (await getState(pages.laptop)).lostNegotiations).toBeGreaterThan(0);
      }
      if (alternate) await pair('phone', 'alternate');
      snapshots.beforeSleep = await snapshot();
      const neighbors = alternate ? ['alternate', 'laptop'] : ['laptop'];
      expect(snapshots.beforeSleep.phone.peers).toEqual(neighbors);
      expect(snapshots.beforeSleep.workstation.peers).toEqual(neighbors);
      expect(snapshots.beforeSleep.phone.connected[0]).toBe('laptop');
      expect(snapshots.beforeSleep.laptop.peers).toEqual(['phone', 'workstation']);
      expect(snapshots.beforeSleep.phone.available).toBe(false);
      // From now on, no new out-of-band invitations can create an edge.
      invitations.clear();
      await contexts.laptop.close();
      await expect.poll(async () => (await getState(pages.phone)).peers).not.toContain('laptop');
      await expect.poll(async () => (await getState(pages.workstation)).peers).not.toContain('laptop');
      const participantId = contacts.workstation.body.participantId;
      const ask = approve => pages.phone.evaluate(args => window.peer.ask(args), { prompt, participantId, approve });
      if (alternate) {
        await expect.poll(async () => (await pages.phone.evaluate(() => window.peer.lookup())).candidates.map(c => c.peerId))
          .toContain('workstation');
        const denied = await ask(false);
        deniedAttempt = denied;
        expect(await pages.phone.evaluate(() => window.peer.discover())).toBe(true);
        expect(denied.error).toMatch(/denied|authoriz|approval/i);
        expect((await getState(pages.workstation)).disclosures).toEqual([]);
        const result = answer = await ask(true);
        expect(result.text?.trim(), result.error).toBe(expectedText);
        expect(result).toMatchObject({ peer: 'workstation', previews: [{ peer: 'workstation', identity: participantId }] });
        expect(result.stages).toContain('approved');
        expect(result.stages).toContain('completed');
        snapshots.after = await snapshot();
        if (physical) {
          expect(result).toMatchObject({ model: verifiedWeights.modelId, modelIdentity: verifiedWeights.modelIdentity, provider: 'doppler',
            receipt: { modelIdentity: verifiedWeights.modelIdentity, provider: participantId, status: 'completed' } });
          expect(result.completion.promptTokenCount).toBeGreaterThan(0);
          expect(result.completion.generatedTokenCount).toBeGreaterThan(0);
          expect(result.receipt.outputTokens).toBe(result.completion.generatedTokenCount);
          expect(await verifyReceipt(result.receipt)).toEqual({ valid: true, providerValid: true, consumerValid: true });
          expect(snapshots.after.workstation.physical).toMatchObject({ runtime: 'dopplerx', fallbackAdapter: false });
          expect([...new Set(weightRequests.map(row => row.name))].sort()).toEqual([...verifiedWeights.files].sort());
          expect(weightRequests.every(row => row.id === 'workstation')).toBe(true);
        }
        expect(snapshots.after.workstation.calls).toEqual([[prompt]]);
        expect(snapshots.after.workstation.authorizations).toContain('mesh.admit');
        expect(snapshots.after.workstation.disclosures).toEqual([{ from: 'phone', message: 'reploid:generation-request' }]);
        expect(snapshots.after.alternate.disclosures).toEqual([]);
        expect(snapshots.after.alternate.signals).toContainEqual({ from: 'phone', path: ['phone', 'alternate', 'workstation'] });
        expect(snapshots.after.phone.peers).toEqual(['alternate', 'workstation']);
        for (const id of ['phone', 'workstation']) expect(snapshots.after[id].attempts.alternate).toBe(snapshots.beforeSleep[id].attempts.alternate);
      } else {
        expect((await pages.phone.evaluate(() => window.peer.lookup())).candidates).toEqual([]);
        const denied = await ask(true);
        expect(denied.error).toMatch(/unavailable|no .*slot|no .*provider|no .*contribut/i);
        expect(denied.previews).toEqual([]);
        snapshots.after = await snapshot();
        expect(snapshots.after.phone).toMatchObject({ available: false, peers: [] });
        expect(snapshots.after.workstation).toMatchObject({ disclosures: [], calls: [] });
      }
      expect(snapshots.beforeSleep.laptop.disclosures).toEqual([]);
      for (const state of Object.values(snapshots.after)) expect(state.peak).toBeLessThanOrEqual(physical ? 3 : 2);
      expect(unexpected).toEqual([]);
    } finally {
      snapshots.final = await snapshot().catch(() => ({}));
      await info.attach('public-mesh-topology-and-disclosures', { contentType: 'application/json', body: JSON.stringify({
        hostScope: connections.size ? 'externally supplied browsers and local isolated contexts' : 'one host, isolated browser contexts',
        browsersByRole, transport: 'real WebRTC', browser: browser.version(),
        executor: physical ? 'Doppler public browser resident, physical WebGPU' : 'scripted, no model inference',
        alternate, unexpected, snapshots, deniedAttempt, ...(physical ? { verifiedWeights, weightRequests, answer } : {})
      }, null, 2) });
      try { await pages.workstation?.evaluate(() => window.peer?.close()); }
      finally {
        try { await Promise.all(Object.values(contexts).map(context => context.close())); }
        finally { await Promise.all([...connections.values()].map(engine => engine.close())); }
      }
    }
  });
}

  });

  test.describe("chat-native-split", () => {


// An operator prepares the exact native model separately. This test neither
// starts a contributor nor downloads weights or changes its resource limits.
const url = process.env.REPLOID_SPLIT_CHAT_URL;
const modelId = process.env.REPLOID_SPLIT_CHAT_MODEL;

test('native split chat streams, follows up, cancels, reuses and reloads', async ({ browser }, info) => {
  test.skip(!url || !modelId, 'Set REPLOID_SPLIT_CHAT_URL and REPLOID_SPLIT_CHAT_MODEL for a prepared native provider');
  test.setTimeout(240000);
  const models = JSON.parse(await readFile(resolveServedFile('config/chat-models.json'), 'utf8'));
  const model = models.find(candidate => candidate.id === modelId);
  expect(model, 'The exact model must be present in the tested catalog').toBeTruthy();
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [], weightRequests = [], turns = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/shard_\d+\.bin|tokenizer\.json/.test(request.url())) weightRequests.push(new URL(request.url()).pathname);
  });
  const history = () => page.evaluate(async () => {
    const open = indexedDB.open('reploid-requester-history');
    const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    try {
      const request = db.transaction('conversations', 'readonly').objectStore('conversations').get('workspace');
      const record = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      if (!record) return null;
      // Ordered storage deliberately keeps text in publication records, outside metadata.
      for (const thread of record.workspace.threads) {
        const publications = record.publications[thread.id]?.records ?? [];
        for (const attempt of thread.attempts.filter(row => row.publicationMode === 'canonical')) {
          const message = thread.messages.find(row => row.id === attempt.responseId);
          message.content = publications.filter(row => row.publication.attemptId === attempt.id)
            .map(row => row.publication.delta?.text ?? '').join('');
        }
      }
      return record.workspace;
    } finally { db.close(); }
  });
  const current = async () => (await history())?.threads.at(-1);
  let sentAt, firstDeltaMs;
  const send = async prompt => {
    firstDeltaMs = null;
    await page.locator('[data-composer-input]').fill(prompt);
    await expect(page.locator('[data-composer-send]')).toBeEnabled({ timeout: 60000 });
    sentAt = performance.now();
    await page.locator('[data-composer-send]').click();
  };
  const completion = async count => {
    await expect.poll(async () => {
      const thread = await current();
      const attempt = thread?.attempts.at(-1);
      if (thread?.attempts.length !== count) return 'awaiting-attempt';
      if (firstDeltaMs === null && thread.messages.at(-1)?.role === 'assistant' && thread.messages.at(-1).content) firstDeltaMs = performance.now() - sentAt;
      if (['failed', 'interrupted', 'cancelled'].includes(attempt.status)) {
        throw new Error(`Attempt ${attempt.id} ${attempt.status}: ${attempt.error || 'no completed answer'}`);
      }
      return attempt.status;
    }, { timeout: 90000, intervals: [100] }).toBe('completed');
    const thread = await current();
    const attempt = thread.attempts.at(-1);
    expect(attempt.execution.identity.route.planId).toBe(model.partitionPlanId);
    expect(attempt.execution.identity.route.modelIdentity).toBe(model.identity);
    expect(new Set(attempt.execution.identity.route.stages.map(stage => stage.participantId)).size).toBe(2);
    expect(thread.messages.at(-1).content).not.toContain('\uFFFD');
    turns.push({ attempt, answer: thread.messages.at(-1).content, firstDeltaMs, completeMs: performance.now() - sentAt });
    console.log(JSON.stringify({ turn: count, answer: thread.messages.at(-1).content, completeMs: turns.at(-1).completeMs }));
    return thread;
  };
  try {
    await page.goto(url);
    await page.locator('[data-chat-workspace]').waitFor();
    await page.locator('[data-open-model]').click();
    const variantChoice = page.locator(`[data-model-picker] .chat-model-choices input`).filter({ visible: true })
      .filter({ has: page.locator(`xpath=self::input[@value="${modelId}" or @value="${modelId}/partition/${model.partitionPlanId}"]`) }).first();
    await expect(variantChoice).toBeVisible({ timeout: 60000 });
    await variantChoice.check();
    const routeRadio = page.locator(`[data-model-picker] [data-model-route-choice][value="${modelId}/partition/${model.partitionPlanId}"]`);
    if (await routeRadio.count()) {
      const providers = page.locator('[data-model-picker] [data-model-providers]');
      if (!await providers.evaluate(node => node.open)) await providers.locator(':scope > summary').click();
      await routeRadio.check();
    }
    await expect(page.locator('[data-change-model]')).toBeEnabled({ timeout: 60000 });
    await page.locator('[data-change-model]').click();
    // The composer is inert until the modal picker closes; typing earlier is lost.
    await expect(page.locator('[data-model-picker]')).toBeHidden();
    await send('What is 17 + 25? Answer with the number only.');
    // Current default network permission may already admit the request. Older
    // deployments ask once; neither case is a reason to bypass the normal UI.
    await expect.poll(async () => {
      const allow = page.locator('[data-remote-permission-allow]');
      if (await allow.isVisible()) await allow.click();
      return (await current())?.attempts.length || 0;
    }).toBe(1);
    expect((await completion(1)).messages.at(-1).content.trim()).toBe('42');
    await send('Subtract 2 from that result. Answer with the number only.');
    expect((await completion(2)).messages.at(-1).content.trim()).toBe('40');
    await send('Count from one to one hundred, one number per line.');
    await expect.poll(async () => {
      const thread = await current();
      const message = thread?.messages.at(-1);
      return thread?.attempts.length === 3 && message?.role === 'assistant' && message.content.length > 0;
    }, { timeout: 90000 }).toBe(true);
    await page.locator('[data-composer-stop]').click();
    await expect.poll(async () => (await current())?.attempts.at(-1).status).toBe('cancelled');
    await send('What is 6 times 7? Answer with the number only.');
    const reused = await completion(4);
    expect(reused.messages.at(-1).content.trim()).toBe('42');
    await send('Count from one to twenty, separated by commas.');
    const final = await completion(5);
    expect(final.messages.at(-1).content).toContain('20');
    await page.screenshot({ path: info.outputPath('answer.png'), fullPage: true });
    await page.reload();
    await page.locator('[data-chat-workspace]').waitFor();
    const restored = (await history()).threads.find(thread => thread.id === final.id);
    expect(restored.messages).toEqual(final.messages);
    expect(restored.attempts.map(attempt => attempt.status)).toEqual(['completed', 'completed', 'cancelled', 'completed', 'completed']);
    expect(weightRequests).toEqual([]);
    expect(errors).toEqual([]);
    await info.attach('split-chat.json', { contentType: 'application/json', body: JSON.stringify({
      modelId, modelIdentity: model.identity, browser: browser.version(), at: new Date().toISOString(),
      turns, cancelled: true, reusedAfterCancellation: true, historyPreserved: true, weightRequests, errors
    }, null, 2) });
  } finally {
    await info.attach('retained-history.json', { contentType: 'application/json', body: JSON.stringify({ turns, history: await history().catch(() => null), errors, weightRequests }) });
    await context.close();
  }
});

  });

  test.describe("chat-cooperative-real", () => {


// Exact catalog bytes may be supplied by a local seed. The requester/executor
// still use the normal page, real WebRTC, signed custody and installed WebGPU.
const directory = process.env.DOPPLER_CHAT_MODEL_DIR;
test('one model executes cooperatively on discovered physical peers from selectively acquired pieces', async ({ browser }, info) => {
  test.skip(!directory, 'DOPPLER_CHAT_MODEL_DIR must contain the exact selected catalog files');
  test.setTimeout(3600000);
  const models = JSON.parse(await readFile(resolveServedFile('config/chat-models.json'), 'utf8'));
  const model = models.find(model => model.id === (process.env.REPLOID_TEST_MODEL || models[0].id));
  expect(model, 'Selected model must belong to the application catalog').toBeTruthy();
  const remote = process.env.REPLOID_EXECUTOR_WS
    ? await connectPhysicalBrowser(chromium, process.env.REPLOID_EXECUTOR_WS) : null;
  const remoteSeed = process.env.REPLOID_SEED_WS
    ? await connectPhysicalBrowser(chromium, process.env.REPLOID_SEED_WS) : remote;
  const remoteReplacement = process.env.REPLOID_REPLACEMENT_WS
    ? await connectPhysicalBrowser(chromium, process.env.REPLOID_REPLACEMENT_WS) : remote;
  const remoteHosts = new Set([remote, remoteSeed, remoteReplacement].filter(Boolean));
  const isRemote = host => remoteHosts.has(host);
  const fixtureBaseUrl = host => isRemote(host)
    ? process.env.REPLOID_DIAGNOSTIC_PEER_MODEL_BASE_URL || process.env.REPLOID_DIAGNOSTIC_MODEL_BASE_URL
    : process.env.REPLOID_DIAGNOSTIC_MODEL_BASE_URL;
  const contributionHosts = process.env.REPLOID_E2E_REVERSE_HOSTS === '1'
    ? [browser, remote || browser] : [remote || browser, browser];
  // Exercise ordinary application profiles on both physical hosts.
  // Put the file seed on Linux when available so macOS stores assigned pieces.
  const hosts = [browser, contributionHosts[0], remoteSeed || browser, contributionHosts[1]];
  const profiles = [];
  const openApplicationContext = async host => {
    if (isRemote(host) && process.env.REPLOID_EXECUTOR_CDP === '1') return host.contexts()[0];
    if (process.platform !== 'darwin' || host !== browser) return host.newContext();
    const profile = await mkdtemp(path.join(tmpdir(), 'reploid-cooperative-profile-'));
    profiles.push(profile);
    return chromium.launchPersistentContext(profile, physicalWebGpuBrowserOptions('darwin'));
  };
  const opening = await Promise.allSettled(hosts.map(openApplicationContext));
  const contexts = opening.filter(result => result.status === 'fulfilled').map(result => result.value);
  const failedOpening = opening.find(result => result.status === 'rejected');
  if (failedOpening) {
    await Promise.all(contexts.map(context => context.close()));
    await Promise.all(profiles.map(profile => rm(profile, { recursive: true, force: true })));
    await Promise.all([...remoteHosts].map(host => host.close())); throw failedOpening.reason;
  }
  if (process.env.REPLOID_E2E_RTC_CONFIG_FILE) {
    const rtc = JSON.parse(await readFile(process.env.REPLOID_E2E_RTC_CONFIG_FILE, 'utf8'));
    for (const context of contexts) await context.addInitScript(config => { globalThis.REPLOID_POOL_RTC_CONFIG = config; }, rtc);
  }
  const [requester, contributor, seed, second] = await Promise.all(contexts.map(context => context.newPage()));
  const browserLifecycle = { events: [], dropped: 0 };
  const observePageLifecycle = (page, role) => {
    const record = kind => {
      if (browserLifecycle.events.length >= 256) { browserLifecycle.dropped++; return; }
      browserLifecycle.events.push({ kind, role, observedAt: Date.now(), url: page.url() });
    };
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) record('main-frame-navigation'); });
    page.on('crash', () => record('page-crash'));
    page.on('close', () => record('page-close'));
  };
  [requester, contributor, seed, second].forEach((page, index) =>
    observePageLifecycle(page, ['requester', 'contributor-a', 'seed', 'contributor-b'][index]));
  // A private room on the page's signaling server keeps public computers out of the journey.
  const room = new URL(privateRoom('cooperative'), info.project.use.baseURL).href;
  const signalingOnly = process.env.REPLOID_E2E_SIGNALING === '1';
  const signaling = signalingOnly ? await Promise.all(contexts.map(controlSignaling)) : null;
  const signalingEvidence = { acquisition: null, generation: null, explicitDisconnect: null };
  const saveSignaling = async stage => {
    if (signaling) await writeFile(info.outputPath('signaling-progress.json'), JSON.stringify({
      stage, ...signalingEvidence, events: signaling.map(control => control.events),
    }, null, 2));
  };
  if (signalingOnly) for (const context of contexts) context.setDefaultTimeout(30000);
  const localHost = process.platform === 'darwin' ? 'mac' : process.platform;
  const remoteHost = process.env.REPLOID_TEST_PEER || 'remote-executor';
  const observations = [1, 3].map(index => ({ physicalHost: isRemote(hosts[index]) ? remoteHost : localHost, loads: [], steps: [], errors: [] }));
  const reference = process.env.DOPPLER_PARTITION_REFERENCE_OUT
    ? JSON.parse(await readFile(process.env.DOPPLER_PARTITION_REFERENCE_OUT, 'utf8')) : null;
  const captureCustody = process.env.REPLOID_E2E_CUSTODY_TRACE === '1';
  const seedObservation = { physicalHost: isRemote(hosts[2]) ? remoteHost : localHost, loads: [], steps: [], errors: [] };
  const tokenObservers = [];
  const onInput = input => Promise.all(tokenObservers.map(observer => observer.captureAttempt(input.identity.attemptId)));
  const replicaEnabled = process.env.REPLOID_E2E_REPLICA === '1';
  const seedQuotaMiB = model.id === models[0].id ? 1536 : 3072;
  const executorQuotaMiB = replicaEnabled ? seedQuotaMiB : 320;
  const allPages = [requester, contributor, seed, second];
  const errors = [], requesterWeights = [], contributorOrigins = [], seedFiles = [];
  let adapterInfo = null, replicaObservation = null, seedObserver = null;
  const history = page => readChatWorkspace(page);
  const inventory = page => page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('reploid-chat-artifacts-v1');
    const result = [];
    for await (const [name, handle] of directory.entries()) result.push({ name, bytes: (await handle.getFile()).size });
    return result.sort((a,b) => a.name.localeCompare(b.name));
  });
  for (const page of [requester, contributor, seed, second]) {
    page.on('pageerror', error => { errors.push(error.message); console.log('Page failure', error.message); });
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) console.log(`[browser:${message.type()}]`, message.text());
    });
  }
  const modelRequest = url => /huggingface\.co|shard_\d+\.bin/.test(url);
  requester.on('request', request => { if (modelRequest(request.url())) requesterWeights.push(request.url()); });
  contributor.on('request', request => { if (modelRequest(request.url())) contributorOrigins.push(request.url()); });
  for (const i of [1, 3]) await contexts[i].route('https://huggingface.co/**', route => route.abort('internetdisconnected'));
  second.on('request', request => { if (modelRequest(request.url())) contributorOrigins.push(request.url()); });
  await contexts[2].route(model.source.baseUrl + '*', async route => {
    const filename = new URL(route.request().url()).pathname.split('/').at(-1);
    if (!/^[\w.-]+$/.test(filename)) throw new Error('Invalid fixture path');
    seedFiles.push(filename);
    if (fixtureBaseUrl(hosts[2])) {
      // Use the already streamed, tunneled fixture; never copy whole shards
      // through the remote browser's debugger protocol.
      await route.fulfill({ status: 307, headers: {
        location: new URL(filename, fixtureBaseUrl(hosts[2])).href,
        'access-control-allow-origin': '*' } });
      return;
    }
    await route.fulfill({ body: await readFile(path.join(directory, filename)),
      contentType: filename.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
  });
  const approve = async page => {
    // Current default network permission may already admit the request; older profiles ask once.
    await expect.poll(async () => {
      const allow = page.locator('[data-remote-permission] [data-remote-permission-allow]');
      if (await allow.isVisible()) await allow.click();
      const data = await history(page);
      const activeId = await page.locator('[data-thread-item-id][aria-current="true"]').getAttribute('data-thread-item-id').catch(() => null);
      const attempt = data?.threads.find(thread => thread.id === activeId)?.attempts.at(-1);
      if (attempt?.status === 'failed') throw new Error(attempt.error);
      return attempt?.authorization?.source;
    }, { timeout: 30000 }).toBe('send');
  };
  const standaloneDenials = [];
  let capacityControls = null;
  const runCapacityControls = () => capacityControls ||= (async () => {
    if (process.env.REPLOID_E2E_CAPACITY === '1') {
      for (const [hostIndex, host] of [browser, remote || browser].entries()) {
        let diagnostic = null;
        try {
          diagnostic = await host.newContext();
          await routeDiagnosticModel(diagnostic, model, directory, fixtureBaseUrl(host));
          const page = await diagnostic.newPage(); await page.goto(info.project.use.baseURL);
          const denial = await measureStandaloneDenial(page, model);
          standaloneDenials.push(denial);
          await writeFile(info.outputPath(`standalone-denial-${hostIndex + 1}.json`), JSON.stringify(denial, null, 2));
          expect.soft(denial.error).toContain('GPU memory budget exceeded');
          expect.soft(denial.memory.rejected).toBeGreaterThan(0);
          expect.soft(denial.memory.peakBytes).toBeLessThanOrEqual(denial.maxGpuBufferBytes);
          expect.soft(denial.pool.resources.retainedModel.count, 'Failed loading must release all model weights').toBe(0);
          expect.soft(denial.pool.resources.active.count, 'Failed loading must release active buffers').toBe(0);
          expect.soft(denial.pool.resources.deferredCleanup.count, 'Failed loading cleanup must settle').toBe(0);
          expect.soft(denial.memory.categories.weights, 'Failed loading must destroy retired weights').toBe(0);

        } catch (error) {
          const failure = { hostIndex, exception: { name: error.name, message: error.message } };
          standaloneDenials.push(failure);
          await writeFile(info.outputPath(`standalone-denial-${hostIndex + 1}.json`), JSON.stringify(failure, null, 2));
          expect.soft(error, `Independent capacity control ${hostIndex}`).toBeNull();
        } finally {
          try { await diagnostic?.close(); }
          catch (error) {
            standaloneDenials.push({ hostIndex, stage: 'cleanup', exception: { name: error.name, message: error.message } });
            expect.soft(error, `Capacity control ${hostIndex} cleanup`).toBeNull();
          }
        }
      }
    }
  })();
  try {
    // Fixed test quotas exercise bounded cache operation reproducibly; these are
    // browser storage limits, not a claim about physical memory or disk capacity.
    for (const [index, page] of [requester, contributor, seed, second].entries()) {
      const cdp = await contexts[index].newCDPSession(page);
      if ([1, 3].includes(index)) tokenObservers.push(await observeCooperativePage(cdp, observations[index === 1 ? 0 : 1], { captureCustody, captureLogits: !!reference, onInput,
        captureTokens: !reference && process.env.REPLOID_E2E_CAPACITY === '1',
        maxLogitSteps: reference?.expected.reduce((sum, item) => sum + item.steps.length, 0) || 4096,
        acceptStep: async identity => {
          const thread = (await history(requester)).threads.find(thread => thread.id === identity.threadId);
          if (!reference) return thread?.messages[0]?.content.includes('chooseQuote');
          return thread?.attempts[0]?.id === identity.attemptId
            && reference.prompts.some(messages => messages.at(-1).content === thread.messages[0].content);
        } }));
      if (index === 2 && captureCustody) seedObserver = await observeCooperativePage(cdp, seedObservation, { captureCustody, captureLogits: false });
      await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(info.project.use.baseURL).origin,
        quotaSize: (index === 2 ? seedQuotaMiB : executorQuotaMiB) * 1024 * 1024 });
    }
    for (const page of [requester, contributor, seed, second]) await observeMeshProtocol(page);
    await Promise.all([requester, contributor, seed, second].map(page => page.goto(room)));
    adapterInfo = await contributor.evaluate(async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('WebGPU adapter unavailable');
      return { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
        isFallbackAdapter: adapter.info.isFallbackAdapter, shaderF16: adapter.features.has('shader-f16') };
    });
    if (info.project.name === 'chromium') expect(adapterInfo.isFallbackAdapter).toBe(false);
    for (const page of [requester, contributor, seed, second]) {
      await page.locator('[data-chat-workspace]').waitFor();
      await expectMeshDiscovery(page, { minimum: 2 });
      await expectCachedSharingDefault(page);
    }
    await expect(requester.locator('[data-composer-send]')).toBeDisabled();
    if (remote) {
      // Exercise the requested physical placement with normally generated signed
      // identities. Reconnect before contribution until the first host sorts as
      // input owner; discovery/placement still run entirely in the application.
      await expect.poll(() => observations.every(device => !!device.participantId), { timeout: 30000 }).toBe(true);
      await openComputers(contributor);
      let reconnects = 0;
      while (observations[0].participantId.localeCompare(observations[1].participantId) > 0 && reconnects < 16) {
        const previous = observations[0].participantId;
        await contributor.locator('[data-mesh-connect] [role=switch]').click();
        await expect(contributor.locator('[data-mesh-connect] [role=switch]')).not.toBeChecked();
        await contributor.locator('[data-mesh-connect] [role=switch]').click();
        await expect.poll(() => observations[0].participantId, { timeout: 30000 }).not.toBe(previous);
        await expect(contributor.locator('[data-connection-label]')).toHaveText('Discovery connected', { timeout: 30000 });
        reconnects++;
      }
      await contributor.locator('[data-workspace-view=chat]').click();
      expect(observations[0].participantId.localeCompare(observations[1].participantId), 'Requested physical placement must be covered').toBeLessThan(0);
    }
    await seedModelFiles(seed, model.id, seedQuotaMiB);
    await expect.poll(async () => {
      const state = { phase: await seed.locator('[data-file-sharing-row] [id$="-status"]').textContent(), error: await networkProblem(seed) };
      if (state.error || state.phase === 'Failed') throw Error('Seed preparation failed: ' + state.error);
      return state.phase;
    }, { timeout: 1800000 }).toBe('Sharing');
    console.log('Exact catalog files cached by the consenting seed', seedFiles.length);
    for (const executor of [contributor, second]) await contributeModel(executor, model.id);
    await Promise.all([contributor, second].map(async (page, index) => {
      let lastProgress = '';
      await expect.poll(async () => {
        const state = await page.evaluate(async () => ({
          phase: document.querySelector('[data-compute-sharing-row] [id$="-status"]').textContent,
          progress: document.querySelector('[data-contribution-progress]')?.textContent || '',
          error: document.querySelector('[data-network-message]')?.textContent || '',
          storage: await navigator.storage.estimate()
        }));
        if (state.progress !== lastProgress) {
          console.log('Contributor acquisition', observations[index].physicalHost, state); lastProgress = state.progress;
        }
        if (state.error || state.phase === 'Failed') throw Error('Contributor preparation failed: ' + state.error);
        if (signaling && index === 0 && !signalingEvidence.acquisition
          && state.phase !== 'Ready' && state.storage.usage > 16 * 1024 * 1024) {
          signalingEvidence.acquisition = { before: state, connections: await inspectConnections(page) };
          await signaling[1].interrupt();
          await saveSignaling('acquisition-interrupted');
        }
        return state.phase;
      }, { timeout: 1800000 }).toBe('Ready');
    }));
    if (remote) expect(observations[0].loads[0].descriptor.index).toBe(0);
    await seedObserver?.armFileProbes();
    console.log('Real contributor ready from peer files with its origin unavailable');
    if (signaling) {
      expect(signalingEvidence.acquisition, 'Signaling must fail during actual selective acquisition').toBeTruthy();
      signalingEvidence.acquisition.after = await inspectConnections(contributor);
      expect(signalingEvidence.acquisition.after.some(item => item.connectionState === 'connected')).toBe(true);
      await saveSignaling('acquisition-completed');
    }
    await expect(requester.locator('[data-active-model-select]')).toHaveValue(new RegExp(model.id), { timeout: 60000 });
    await expect(requester.locator('[data-composer-send]')).toBeEnabled();
    await requester.locator('[data-composer-input]').fill(reference ? 'Reply with only the word Hello.' : 'Greet me briefly.');
    await requester.locator('[data-composer-send]').click();
    await approve(requester);
    const executingThread = async () => {
      const thread = (await history(requester)).threads[0];
      const attempt = thread.attempts.at(-1);
      if (['failed', 'cancelled', 'interrupted'].includes(attempt.status)) {
        throw new Error(`Real generation ${attempt.status}: ${attempt.error}`);
      }
      return thread;
    };
    await expect.poll(async () => (await executingThread()).messages.at(-1).content, { timeout: 120000 }).not.toBe('');
    await expect.poll(async () => (await executingThread()).attempts.at(-1).status, { timeout: 180000 }).toBe('completed');
    let completed = await history(requester);
    const greeting = completed.threads[0].messages.at(-1).content.trim();
    if (reference) expect(greeting).toBe('Hello');
    else { expect(greeting).toMatch(/^(Hello|Hi|Hey)\b/i); expect(greeting.length).toBeLessThan(200); }
    expect(completed.threads[0].attempts[0].execution.stopReason).toBe('eos-token');
    expect(completed.threads[0].attempts[0].execution.activationBytes).toBeGreaterThan(0);
    expect(completed.threads[0].attempts[0].execution).toMatchObject({ placement: 'two-device-layer-partition', modelIdentity: model.identity });
    await requester.screenshot({ path: info.outputPath('answer.png'), fullPage: true });
    const connections = await Promise.all([contributor, second].map(inspectConnections));
    const firstThreadId = completed.threads[0].id;
    const sendNew = async prompt => {
      if (!await requester.locator('[data-new-thread]').isVisible()) await requester.locator('[data-toggle-thread-rail]').click();
      await requester.locator('[data-new-thread]').click();
      await requester.locator('[data-composer-input]').fill(prompt);
      await requester.locator('[data-composer-send]').click();
      await approve(requester);
      return (await history(requester)).threads.at(-1).id;
    };
    const lastAttempt = async id => (await history(requester)).threads.find(thread => thread.id === id).attempts.at(-1);
    const waitCompleted = async (id, timeout = 180000) => expect.poll(async () => {
      const attempt = await lastAttempt(id);
      if (['failed', 'cancelled', 'interrupted'].includes(attempt.status)) throw new Error(attempt.error || attempt.status);
      return attempt.status;
    }, { timeout }).toBe('completed');
    if (signaling) {
      await saveSignaling('starting-generation');
      const id = await sendNew('Count from one to twenty, one number per line.');
      await expect.poll(async () => (await history(requester)).threads.find(thread => thread.id === id)
        .messages.at(-1).content, { timeout: 120000 }).not.toBe('');
      signalingEvidence.generation = { before: await lastAttempt(id) };
      expect(signalingEvidence.generation.before.status).toBe('executing');
      await saveSignaling('generation-started');
      await Promise.all([0, 2, 3].map(index => signaling[index].interrupt()));
      await saveSignaling('generation-interrupted');
      await waitCompleted(id);
      signalingEvidence.generation.after = await lastAttempt(id);
      expect(signalingEvidence.generation.after.execution.stopReason).toBe('eos-token');
      expect(signalingEvidence.generation.after.id).toBe(signalingEvidence.generation.before.id);
      await saveSignaling('generation-completed');
      await openParticipantControls(contributor);
      await expect(contributor.locator('[data-mesh-connect]')).toBeVisible();
      const stoppedId = await sendNew('Count from one to twenty, one number per line.');
      await expect.poll(async () => (await history(requester)).threads.find(thread => thread.id === stoppedId)
        .messages.at(-1).content, { timeout: 120000 }).not.toBe('');
      expect((await lastAttempt(stoppedId)).status).toBe('executing');
      await contributor.evaluate(() => {
        globalThis.reploidTestNetworkClicks = [];
        document.addEventListener('click', event => {
          const target = event.target.closest('button');
          globalThis.reploidTestNetworkClicks.push({ trusted: event.isTrusted,
            networkSwitch: target?.hasAttribute('data-mesh-connect') || false,
            disconnect: target?.dataset.disconnect ?? null,
            inspectorSection: target?.dataset.inspectorSection ?? null });
          if (globalThis.reploidTestNetworkClicks.length > 8) globalThis.reploidTestNetworkClicks.shift();
        }, { capture: true });
      });
      await contributor.locator('[data-mesh-connect] [role=switch]').click();
      signalingEvidence.disconnectInput = await contributor.evaluate(() => ({
        clicks: globalThis.reploidTestNetworkClicks,
        control: { disconnect: document.querySelector('[data-mesh-connect]').dataset.disconnect,
          checked: document.querySelector('[data-mesh-connect]').getAttribute('aria-checked') },
      }));
      await saveSignaling('disconnect-clicked');
      await expect(contributor.locator('[data-connection-label]')).toHaveText('Disconnected');
      await expect.poll(async () => (await lastAttempt(stoppedId)).status, { timeout: 30000 }).toBe('failed');
      signalingEvidence.explicitDisconnect = await lastAttempt(stoppedId);
      expect(requesterWeights).toEqual([]);
      expect(contributorOrigins).toEqual([]);
      expect(observations.map(device => device.loads.length)).toEqual([1, 1]);
      const memory = await Promise.all([contributor, second].map(inspectExecutorMemory));
      for (const item of memory) expect(item.peakBytes).toBeLessThanOrEqual(item.maxBytes);
      await writeFile(info.outputPath('signaling-interruption.json'), JSON.stringify({
        scope: 'Physical signaling independence; not numerical or full application acceptance',
        physicalDevices: remote ? 2 : 1, modelIdentity: model.identity, memory,
        ...signalingEvidence, signaling: signaling.map(control => control.events),
        requesterWeights, contributorOrigins,
        acquisitions: observations.map(device => device.loads[0].acquisition),
      }, null, 2));
      return;
    }
    const returningPages = observations[0].physicalHost === 'mac' ? [contributor, second] : [second, contributor];
    const downloadConversation = async () => {
      if (!await requester.locator('[data-conversation-download]').isVisible()) {
        await requester.locator('[data-inspector-section="conversation"]').click({ timeout: 30000 });
      }
      await Promise.all([
        requester.waitForEvent('download', { timeout: 30000 }),
        requester.locator('[data-conversation-download]').click({ timeout: 30000 })
      ]);
      await requester.locator('[data-close-inspector]').click({ timeout: 30000 });
    };
    const runDocuments = async () => {
      if (!await requester.locator('[data-new-thread]').isVisible()) await requester.locator('[data-toggle-thread-rail]').click();
      await requester.locator('[data-new-thread]').click();
      // Preserve the exact long-prompt workload through the ordinary composer.
      const sample = JSON.parse(await readFile(resolveServedFile('config/document-comparison-sample.json'), 'utf8'));
      await requester.locator('[data-composer-input]').fill(comparisonInput(sample.question, sample.files));
      await requester.locator('[data-composer-send]').click();
      await approve(requester);
      const documentId = (await history(requester)).threads.at(-1).id;
      await waitCompleted(documentId, 600000);
      await requester.locator('[data-composer-input]').fill(COMPARISON_CHECK);
      await requester.locator('[data-composer-send]').click();
      await approve(requester); await waitCompleted(documentId, 600000);
      const documents = (await history(requester)).threads.find(thread => thread.id === documentId);
      await writeFile(info.outputPath('document-comparison.json'), JSON.stringify({
        modelIdentity: model.identity, physicalDevices: remote ? 2 : 1, thread: documents,
        qualityStatus: 'requires source-grounded evaluation; successful generation is not proof of useful comparison'
      }, null, 2));
      expect(documents.attempts.map(attempt => attempt.status)).toEqual(['completed', 'completed']);
      expect(documents.attempts.map(attempt => attempt.execution.stopReason)).toEqual(['eos-token', 'eos-token']);
      await expect(requester.locator('[data-message-stream] details')).toHaveCount(3);
      await downloadConversation();
    };
    const runConversationIsolation = async () => {
      const receipt = { physicalDevices: remote ? 2 : 1, modelIdentity: model.identity };
      const save = () => writeFile(info.outputPath('conversation-isolation.json'), JSON.stringify(receipt, null, 2));
      try {
        const concurrentId = await sendNew('Count from one to twenty, one number per line.');
        const concurrentBriefId = await sendNew('Return only the word YES.');
        receipt.concurrent = { long: await lastAttempt(concurrentId), brief: await lastAttempt(concurrentBriefId) };
        await save();
        expect(receipt.concurrent.long.status).toBe('executing');
        await Promise.all([waitCompleted(concurrentId), waitCompleted(concurrentBriefId)]);
        receipt.concurrent = { long: await lastAttempt(concurrentId), brief: await lastAttempt(concurrentBriefId) };
        await save();
        expect(receipt.concurrent.long.execution.stopReason).toBe('eos-token');
        expect(receipt.concurrent.brief.execution.stopReason).toBe('eos-token');

        const survivorId = await sendNew('Count from one to two hundred, one number per line.');
        const cancelledId = await sendNew('Count from one to one hundred, writing every number on its own line.');
        await expect.poll(async () => (await history(requester)).threads.find(thread => thread.id === cancelledId)
          .messages.at(-1).content, { timeout: 120000 }).not.toBe('');
        receipt.beforeCancellation = { survivor: await lastAttempt(survivorId), cancelled: await lastAttempt(cancelledId) };
        await save();
        expect(receipt.beforeCancellation.survivor.status).toBe('executing');
        expect(receipt.beforeCancellation.cancelled.status).toBe('executing');
        await stopAnswer(requester);
        await expect.poll(async () => (await lastAttempt(cancelledId)).status).toBe('cancelled');
        await waitCompleted(survivorId, 600000);
        receipt.afterCancellation = { survivor: await lastAttempt(survivorId), cancelled: await lastAttempt(cancelledId) };
        const survivor = (await history(requester)).threads.find(thread => thread.id === survivorId);
        receipt.survivorQuality = compareCountedLines(survivor.messages.at(-1).content, 200);
        await save();
        expect(receipt.afterCancellation.survivor.id).toBe(receipt.beforeCancellation.survivor.id);
        expect(receipt.afterCancellation.survivor.execution.stopReason).toBe('eos-token');
        // Keep the application verdict failed, while collecting independent
        // reuse/replacement evidence after this settled, incomplete answer.
        expect.soft(receipt.survivorQuality.passed, 'EOS must include every requested number through 200').toBe(true);
        expect(receipt.afterCancellation.cancelled.status).toBe('cancelled');
        await requester.locator(`[data-thread-item-id="${firstThreadId}"]`).click();
        await requester.locator('[data-composer-input]').fill('Say goodbye briefly.');
        await requester.locator('[data-composer-send]').click();
        await approve(requester); await waitCompleted(firstThreadId);
        receipt.reused = await lastAttempt(firstThreadId);
        await save();
        expect(receipt.reused.execution.stopReason).toBe('eos-token');
        return receipt.concurrent;
      } catch (error) {
        receipt.exception = { name: error.name, message: error.message };
        await save(); throw error;
      }
    };
    const runReplacement = async recovered => {
      const originalPlacement = recovered.attempts.at(-1).execution;
      const bIndex = observations.findIndex(device => device.loads[0].descriptor.index === 1);
      const bPage = [contributor, second][bIndex];
      const bHost = isRemote(contributionHosts[bIndex]) ? remoteReplacement : contributionHosts[bIndex];
      // Each executor separately authorizes redistribution of retained pieces.
      for (const executor of [contributor, second]) {
        await openComputers(executor);
        const files = executor.locator('[data-toggle-device-files]');
        if (await files.getAttribute('aria-checked') === 'false') await files.click();
        await expect(executor.locator('[data-device-files-row] [id$="-status"]')).toHaveText('Sharing', { timeout: 60000 });
      }
      await seed.locator('[data-toggle-file-contribution]').click();
      await expect(seed.locator('[data-file-sharing-row] [id$="-status"]')).toHaveText('Not sharing');
      const context = await openApplicationContext(bHost); contexts.push(context);
      if (process.env.REPLOID_E2E_RTC_CONFIG_FILE) {
        const rtc = JSON.parse(await readFile(process.env.REPLOID_E2E_RTC_CONFIG_FILE, 'utf8'));
        await context.addInitScript(config => { globalThis.REPLOID_POOL_RTC_CONFIG = config; }, rtc);
      }
      await context.route('https://huggingface.co/**', route => route.abort('internetdisconnected'));
      const page = await context.newPage(); allPages.push(page);
      observePageLifecycle(page, 'replacement');
      page.on('request', request => { if (modelRequest(request.url())) contributorOrigins.push(request.url()); });
      page.on('pageerror', error => errors.push(error.message));
      const observation = { physicalHost: observations[bIndex].physicalHost, loads: [], steps: [], errors: [] };
      replicaObservation = observation;
      const cdp = await context.newCDPSession(page);
      tokenObservers.push(await observeCooperativePage(cdp, observation, { captureCustody, captureLogits: false, onInput,
        captureTokens: process.env.REPLOID_E2E_CAPACITY === '1', maxLogitSteps: 4096,
        acceptStep: async identity => (await history(requester)).threads.find(thread => thread.id === identity.threadId)
          ?.messages[0]?.content.includes('chooseQuote') }));
      await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(info.project.use.baseURL).origin,
        quotaSize: executorQuotaMiB * 1024 * 1024 });
      await page.goto(room); await page.locator('[data-chat-workspace]').waitFor();
      await contributeModel(page, model.id);
      await expect(page.locator('[data-compute-sharing-row] [id$="-status"]')).toHaveText('Ready', { timeout: 1800000 });
      expect(observation.loads[0].descriptor.index).toBe(1);
      const pinnedId = await sendNew('Reply with only the word Hello.'); await waitCompleted(pinnedId);
      expect((await lastAttempt(pinnedId)).execution.participantB).toBe(originalPlacement.participantB);
      const lostId = await sendNew('Count from one to twenty, one number per line.');
      await expect.poll(async () => (await history(requester)).threads.find(thread => thread.id === lostId)
        .messages.at(-1).content, { timeout: 120000 }).not.toBe('');
      const lostAt = Date.now(); await bPage.locator('[data-toggle-contribution]').click();
      await expect.poll(async () => (await lastAttempt(lostId)).status).toBe('failed');
      const interruptedThread = (await history(requester)).threads.find(thread => thread.id === lostId);
      const interruptedAttempt = interruptedThread.attempts.at(-1);
      const interruptedMessage = interruptedThread.messages.find(message => message.id === interruptedAttempt.responseId);
      expect(interruptedMessage.content).not.toBe('');
      await expect(requester.locator('[data-model-control]')).toHaveAttribute('data-activity', 'ready');
      await expect(requester.locator('[data-composer-send]')).toBeEnabled();
      await requester.locator('[data-retry-attempt]').click(); await approve(requester); await waitCompleted(lostId);
      const replacement = await lastAttempt(lostId);
      expect(replacement.id).not.toBe(interruptedAttempt.id);
      expect(replacement.retryOf).toBe(interruptedAttempt.id);
      expect(replacement.execution.stopReason).toBe('eos-token');
      expect(replacement.execution.participantA).toBe(originalPlacement.participantA);
      expect(replacement.execution.participantB).not.toBe(originalPlacement.participantB);
      const retriedThread = (await history(requester)).threads.find(thread => thread.id === lostId);
      expect(retriedThread.attempts.map(attempt => attempt.status)).toEqual(['failed', 'completed']);
      expect(retriedThread.attempts[0]).toEqual(interruptedAttempt);
      expect(retriedThread.messages.find(message => message.id === interruptedMessage.id)).toEqual(interruptedMessage);
      expect(observation.loads).toHaveLength(1);
      const replica = { observation, memory: await inspectExecutorMemory(page), recoveryMs: Date.now() - lostAt,
        originalPlacement: { participantA: originalPlacement.participantA, participantB: originalPlacement.participantB },
        interruptedThread, replacementAttempt: replacement, originalSeedStoppedBeforeAcquisition: true };
      completed = await history(requester);
      await writeFile(info.outputPath('contributor-replacement.json'), JSON.stringify(replica, null, 2));
      return replica;
    };
    if (process.env.REPLOID_E2E_RECOVERY === '1') {
      // Keep the prepared pair and its caches alive across the focused restarts.
      // This is a diagnosis of contribution recovery, not full acceptance.
      const longRecovery = process.env.REPLOID_E2E_DOCUMENTS === '1';
      if (longRecovery) {
        await runConversationIsolation();
        await runDocuments();
      }
      const receipt = { physicalDevices: remote ? 2 : 1, modelIdentity: model.identity, longRecovery, restarts: [] };
      const save = () => writeFile(info.outputPath('contributor-restarts.json'), JSON.stringify(receipt, null, 2));
      const snapshot = async page => ({
        phase: await page.locator('[data-compute-sharing-row] [id$="-status"]').textContent(),
        error: await page.locator('[data-network-message]').textContent(),
        inventory: await inventory(page).catch(error => ({ exception: { name: error.name, message: error.message } })),
        memory: await inspectExecutorMemory(page)
      });
      await requester.locator(`[data-thread-item-id="${firstThreadId}"]`).click();
      await requester.locator('[data-composer-input]').fill('Preserve this unrelated recovery draft.');
      const preserved = await history(requester);
      const preservedDrafts = await requester.evaluate(() => localStorage.getItem('reploid.chat-workspace:v1:drafts'));
      expect(preservedDrafts).toContain('Preserve this unrelated recovery draft.');
      // Isolate export from the long workload: the original failure followed it.
      await downloadConversation();
      for (const [pageIndex, returning] of returningPages.entries()) {
        const other = returning === second ? contributor : second;
        const observation = observations[returning === contributor ? 0 : 1];
        const otherObservation = observations[returning === contributor ? 1 : 0];
        const retainedLoads = otherObservation.loads.length;
        const restart = { host: observation.physicalHost,
          descriptor: observation.loads.at(-1).descriptor,
          before: await snapshot(returning), retained: await snapshot(other) };
        receipt.restarts.push(restart); await save();
        if (longRecovery) {
          restart.interruptedThreadId = await sendNew('Count from one to twenty, one number per line.');
          await expect.poll(async () => (await history(requester)).threads.find(thread => thread.id === restart.interruptedThreadId)
            .messages.at(-1).content, { timeout: 120000 }).not.toBe('');
        }
        await returning.locator('[data-toggle-contribution]').click();
        await expect(returning.locator('[data-compute-sharing-row] [id$="-status"]')).toHaveText('Not sharing');
        if (longRecovery) {
          await expect.poll(async () => (await lastAttempt(restart.interruptedThreadId)).status).toBe('failed');
          restart.interruptedAttempt = await lastAttempt(restart.interruptedThreadId);
          restart.interruptedThread = (await history(requester)).threads.find(thread => thread.id === restart.interruptedThreadId);
        }
        restart.stopped = await snapshot(returning); await save();
        await returning.locator('[data-toggle-contribution]').click();
        try {
          await expect.poll(async () => {
            const state = { phase: await returning.locator('[data-compute-sharing-row] [id$="-status"]').textContent(),
              error: await returning.locator('[data-network-message]').textContent() };
            if (state.error || state.phase === 'Failed') throw Error('Contributor restart failed: ' + state.error);
            return state.phase;
          }, { timeout: 180000 }).toBe('Ready');
          await expect(requester.locator('[data-model-control]')).toHaveAttribute('data-activity', 'ready');
          await expect(requester.locator('[data-composer-send]')).toBeEnabled();
          restart.ready = await snapshot(returning); await save();
          if (longRecovery) {
            await requester.locator('[data-retry-attempt]').click(); await approve(requester);
            await waitCompleted(restart.interruptedThreadId);
            restart.retryAttempt = await lastAttempt(restart.interruptedThreadId); await save();
            expect(restart.retryAttempt.id).not.toBe(restart.interruptedAttempt.id);
            expect(restart.retryAttempt.execution.stopReason).toBe('eos-token');
            const retried = (await history(requester)).threads.find(thread => thread.id === restart.interruptedThreadId);
            expect(retried.attempts.find(attempt => attempt.id === restart.interruptedAttempt.id)).toEqual(restart.interruptedAttempt);
            const interruptedMessage = restart.interruptedThread.messages.find(message => message.id === restart.interruptedAttempt.responseId);
            expect(interruptedMessage.content).not.toBe('');
            expect(retried.messages.find(message => message.id === interruptedMessage.id)).toEqual(interruptedMessage);
          }
          const id = await sendNew('Return only the word YES.'); await waitCompleted(id);
          restart.thread = (await history(requester)).threads.find(thread => thread.id === id);
          restart.reloaded = observation.loads.at(-1);
          restart.retainedAfter = await snapshot(other); await save();
          expect(restart.reloaded.descriptor.ready).toBe(true);
          expect(restart.thread.attempts.at(-1).execution.stopReason).toBe('eos-token');
          expect(restart.thread.messages.at(-1).content.trim()).toBe('YES');
          expect(otherObservation.loads.length, 'Unchanged contributor must keep its resident weights').toBe(retainedLoads);
          expect(restart.retainedAfter.inventory).toEqual(restart.retained.inventory);
          const current = await history(requester);
          for (const original of preserved.threads) {
            const actual = current.threads.find(thread => thread.id === original.id);
            expect(actual.messages).toEqual(original.messages);
            expect(actual.attempts).toEqual(original.attempts);
          }
          const drafts = await requester.evaluate(() => JSON.parse(localStorage.getItem('reploid.chat-workspace:v1:drafts')));
          const originals = JSON.parse(preservedDrafts);
          for (const [id, draft] of Object.entries(originals)) expect(drafts[id]).toEqual(draft);
          console.log('Focused contributor restart executable', pageIndex, restart.host, restart.descriptor.layerRange);
        } catch (error) {
          restart.exception = { name: error.name, message: error.message };
          restart.failed = await snapshot(returning); await save(); throw error;
        }
      }
      if (longRecovery && replicaEnabled) {
        receipt.replacement = await runReplacement(receipt.restarts.at(-1).thread); await save();
      }
      expect(requesterWeights).toEqual([]); expect(contributorOrigins).toEqual([]);
      return;
    }
    let usefulCode = null;
    if (process.env.REPLOID_E2E_CAPACITY === '1') {
      const prompt = 'Write only JavaScript function chooseQuote(quotes, budgetCents, deadline). Each quote has id, subtotalCents, taxPercent, taxIncluded, completionDate (YYYY-MM-DD). Return exactly an object with properties id and totalCents, or null. Use a for-of loop, initialize best to null. For each quote compute const totalCents = quote.taxIncluded ? quote.subtotalCents : Math.round(quote.subtotalCents * (1 + quote.taxPercent / 100)). Skip it if totalCents > budgetCents or quote.completionDate > deadline. Compare totalCents with best.totalCents. Equal totals must compare quote.id with best.id alphabetically. When updating best, assign {id: quote.id, totalCents: totalCents}. At the end return best directly. Keep those exact property names when comparing and returning. Do not return an array or the original quote. Do not mutate quotes. Return only complete function code.';
      const id = await sendNew(prompt); await waitCompleted(id, 600000);
      const thread = (await history(requester)).threads.find(thread => thread.id === id);
      const answer = thread.messages.at(-1).content;
      const code = extractQuoteCode(answer);
      const cases = QUOTE_CASES;
      usefulCode = { prompt, answer, thread, cases, results: [] };
      await writeFile(info.outputPath('useful-code.json'), JSON.stringify(usefulCode, null, 2));
      const attemptId = thread.attempts.at(-1).id;
      const tokenized = observations.flatMap(device => device.inputs || []).find(input => input.identity.attemptId === attemptId);
      const distributedSteps = [...observations, replicaObservation].filter(Boolean)
        .flatMap(device => device.steps).filter(step => step.identity.attemptId === attemptId).sort((a,b) => a.step - b.step);
      usefulCode.tokenized = tokenized;
      usefulCode.generatedTokenIds = distributedSteps.map(step => step.tokenId);
      await writeFile(info.outputPath('useful-code.json'), JSON.stringify(usefulCode, null, 2));
      for (const [caseIndex, sample] of cases.entries()) {
        const actual = await evaluateQuoteCode(requester, code, {
          quotes: sample.quotes, budget: sample.budget, deadline: sample.deadline
        });
        usefulCode.results.push({ caseIndex, ...actual });
        // Retain each result and mutation/exception observation before asserting.
        await writeFile(info.outputPath('useful-code.json'), JSON.stringify(usefulCode, null, 2));
        expect.soft(actual.exception, `Quote case ${caseIndex} execution`).toBeNull();
        expect.soft(actual.mutationPreserved, `Quote case ${caseIndex} must preserve input`).toBe(true);
        if (!actual.exception) {
          expect.soft(actual.value, `Quote case ${caseIndex} result`).toEqual(sample.expected);
          expect.soft(actual.valueIsNull, `Quote case ${caseIndex} null result`).toBe(sample.expected === null);
        }
      }
      // Preserve all code results even if the independent inference diagnostic fails.
      let diagnostic = null;
      try {
        diagnostic = await browser.newContext();
        expect(tokenized, 'Compare the actual distributed prompt tokens').toBeTruthy();
        await routeDiagnosticModel(diagnostic, model, directory);
        const page = await diagnostic.newPage(); await page.goto(info.project.use.baseURL);
        const unsplit = await measureStandaloneGeneration(page, model, tokenized);
        const comparison = { ...unsplit, distributedAnswer: answer,
          distributedGeneratedTokenIds: usefulCode.generatedTokenIds,
          sameAnswer: unsplit.evidence.outputText === answer,
          sameGeneratedTokens: JSON.stringify(unsplit.evidence.tokenIds) === JSON.stringify(usefulCode.generatedTokenIds) };
        await writeFile(info.outputPath('useful-code-unsplit.json'), JSON.stringify(comparison, null, 2));
        usefulCode.unsplit = { sameAnswer: comparison.sameAnswer, sameGeneratedTokens: comparison.sameGeneratedTokens };
        console.log('Code inference comparison', JSON.stringify(usefulCode.unsplit));
      } catch (error) {
        await writeFile(info.outputPath('useful-code-unsplit.json'), JSON.stringify({ exception: { name: error.name, message: error.message } }, null, 2));
        expect.soft(error, 'Unsplit comparison must complete').toBeNull();
      } finally {
        try { await diagnostic?.close(); }
        catch (error) {
          usefulCode.unsplitCleanupException = { name: error.name, message: error.message };
          await writeFile(info.outputPath('useful-code.json'), JSON.stringify(usefulCode, null, 2));
          expect.soft(error, 'Unsplit comparison must release its context').toBeNull();
        }
      }
      expect(thread.attempts.at(-1).execution.stopReason).toBe('eos-token');
      await writeFile(info.outputPath('useful-code.json'), JSON.stringify(usefulCode, null, 2));
      completed = await history(requester);
    }
    const secondId = await sendNew('What is two plus two? Answer briefly.');
    await waitCompleted(secondId);
    expect((await history(requester)).threads.find(thread => thread.id === secondId).messages.at(-1).content.trim()).toBe('4');
    await expect(contributor.locator('[data-compute-sharing-row] [id$="-status"]')).toHaveText('Ready');
    const concurrent = await runConversationIsolation();
    expect((await lastAttempt(secondId)).status).toBe('completed');
    if (reference) {
      for (const messages of reference.prompts.slice(2)) {
        const id = await sendNew(messages.at(-1).content); await waitCompleted(id);
        const thread = (await history(requester)).threads.find(thread => thread.id === id);
        const index = reference.prompts.indexOf(messages);
        expect(thread.messages.at(-1).content).toBe(reference.expected[index].text);
      }
    }
    if (process.env.REPLOID_E2E_DOCUMENTS === '1') await runDocuments();
    completed = await history(requester);
    // Each contributor role must settle loss and support an explicit retry.
    let recovered;
    for (const returning of returningPages) {
      const recoveryId = await sendNew('Count from one to twenty, one number per line.');
      await expect.poll(async () => (await history(requester)).threads.find(thread => thread.id === recoveryId)
        .messages.at(-1).content, { timeout: 120000 }).not.toBe('');
      await returning.locator('[data-toggle-contribution]').click();
      await expect.poll(async () => (await lastAttempt(recoveryId)).status, { timeout: 30000 }).toBe('failed');
      const failedRecovery = await lastAttempt(recoveryId);
      await expect(returning.locator('[data-compute-sharing-row] [id$="-status"]')).toHaveText('Not sharing');
      await returning.locator('[data-toggle-contribution]').click();
      await expect.poll(async () => {
        const state = await returning.evaluate(() => ({ phase: document.querySelector('[data-compute-sharing-row] [id$="-status"]').textContent,
          error: document.querySelector('[data-network-message]')?.textContent || '' }));
        if (state.error || state.phase === 'Failed') throw new Error('Contributor rejoin failed: ' + state.error);
        return state.phase;
      }, { timeout: 180000 }).toBe('Ready');
      await expect(requester.locator('[data-model-control]')).toHaveAttribute('data-activity', 'ready');
      await expect(requester.locator('[data-composer-send]')).toBeEnabled();
      await requester.locator('[data-retry-attempt]').click(); await approve(requester); await waitCompleted(recoveryId);
      expect((await lastAttempt(recoveryId)).id).not.toBe(failedRecovery.id);
      completed = await history(requester);
      recovered = completed.threads.find(thread => thread.id === recoveryId);
      expect(recovered.attempts.map(attempt => attempt.status)).toEqual(['failed', 'completed']);
      expect(recovered.messages.at(-1).content).toContain('20');
      console.log('Contributor rejoin and explicit retry completed', observations[returning === contributor ? 0 : 1].physicalHost);
    }
    await writeFile(info.outputPath('pair-completed.json'), JSON.stringify({
      physicalDevices: remote ? 2 : 1, modelIdentity: model.identity, completed, concurrent,
      memory: await Promise.all([contributor, second].map(inspectExecutorMemory)),
      observations: observations.map(({ steps, ...device }) => ({ ...device, steps: steps.map(({ logits, ...step }) => step) })),
      requesterWeights, contributorOrigins, seedFiles, errors
    }, null, 2));
    const replica = replicaEnabled ? await runReplacement(recovered) : null;
    await runCapacityControls();
    const allocations = observations.map(device => device.loads[0]);
    const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
    const plan = createLayerPartitionPlan({ modelId: manifest.modelId, ...manifest.architecture,
      splitLayer: model.partitionSplitLayer, activationDtype: manifest.inference.session.compute.defaults.activationDtype });
    expect(allocations.map(load => load.descriptor.layerRange).sort((a, b) => a[0] - b[0]))
      .toEqual(plan.partitions.map(partition => partition.layerRange));
    const allBytes = manifest.shards.reduce((sum, shard) => sum + shard.size, 0);
    for (const allocation of allocations) expect(allocation.acquisition.verifiedBytes).toBeLessThan(allBytes);
    for (const [index, allocation] of allocations.entries()) {
      expect(allocation.acquisition.pieces.some(piece => !allocations[1 - index].acquisition.pieces.includes(piece))).toBe(true);
    }
    const numerical = reference ? await compareObservedLogits(observations, completed, reference, 0.001) : null;
    if (numerical) await writeFile(info.outputPath('numerical-comparison.json'), JSON.stringify(numerical, null, 2));
    if (reference) expect(numerical).toHaveLength(reference.expected.reduce((sum, item) => sum + item.steps.length, 0));
    expect(observations.flatMap(device => device.errors)).toEqual([]);
    const memory = await Promise.all([contributor, second].map(inspectExecutorMemory));
    for (const snapshot of memory) {
      expect(snapshot.maxBytes).toBeGreaterThan(0);
      expect(snapshot.peakBytes).toBeLessThanOrEqual(snapshot.maxBytes);
      expect(snapshot.rejected).toBe(0);
    }
    // A contributor leaving never erases the completed history or changes models.
    const stoppingPage = replicaEnabled ? [contributor, second][observations.findIndex(device => device.loads[0].descriptor.index === 0)] : contributor;
    await stoppingPage.locator('[data-toggle-contribution]').click();
    await expect(requester.locator('[data-composer-send]')).toBeDisabled();
    await requester.reload();
    await requester.locator('[data-thread-item-id]').first().click();
    expect((await history(requester)).threads).toEqual(completed.threads);
    expect(requesterWeights).toEqual([]);
    expect(contributorOrigins).toEqual([]);
    const acquired = await inventory(contributor);
    const storage = await contributor.evaluate(() => navigator.storage.estimate());
    expect(storage.usage).toBeLessThanOrEqual(executorQuotaMiB * 1024 * 1024);
    expect(acquired.some(file => file.name.startsWith('sha256-'))).toBe(true);
    expect(errors).toEqual([]);
    const cooperativeReceipt = { physicalDevices: remote ? 2 : 1, browserContexts: contexts.length,
      modelIdentity: model.identity, completed, memory, replica, concurrent, connections, usefulCode,
      observations: observations.map(({ steps, ...device }) => ({ ...device, steps: steps.map(({ logits, ...step }) => step) })),
      numerical, requesterWeights, contributorOrigins, storage, acquired, seedFiles, errors };
    await writeFile(info.outputPath('cooperative-completed.json'), JSON.stringify(cooperativeReceipt, null, 2));
    await info.attach('open-mesh-real.json', { contentType: 'application/json', body: JSON.stringify({
      physicalDevices: remote ? 2 : 1, browserContexts: contexts.length, actualInference: true, origin: 'identified local seed bytes; executor origin blocked',
      automaticDiscovery: true, adapterInfo, completed, acquired, storage, numerical, memory, standaloneDenials, replica, concurrent, connections, usefulCode,
      observations: observations.map(({ steps, ...device }) => ({ ...device, steps: steps.map(({ logits, ...step }) => step) })), configuredExecutorQuotaBytes: executorQuotaMiB * 1024 * 1024,
      requesterWeights, contributorOrigins, seedFiles, errors
    }, null, 2) });
    // This application journey always requires its applicable numerical gate.
    // The separate numerical diagnostic can retain failures for investigation.
    if (numerical) {
      expect(numerical.filter(step => !step.matches), 'Distributed numerical tolerance failures').toEqual([]);
    }
  } catch (error) {
    await writeFile(info.outputPath('failure.json'), JSON.stringify({ name: error.name, message: error.message, stack: error.stack }, null, 2));
    console.log('Conversation failure recorded:', error.message.split('\n')[0]);
    throw error;
  } finally {
    // Retain the actual failed boundary as well as successful run evidence.
    const states = await Promise.all(allPages.map(async page => {
      try { return await page.evaluate(async model => {
        const cache = [];
        try {
          const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('reploid-chat-artifacts-v1');
          const metadata = new Set(model.source.files.map(file => file.hashAlgorithm + '-' + file.hash));
          for await (const [name, handle] of directory.entries()) if (handle.kind === 'file') {
            const entry = { name, stage: 'getFile' }; cache.push(entry);
            try {
              const file = await handle.getFile(); entry.bytes = file.size;
              if (metadata.has(name)) {
                entry.stage = 'arrayBuffer'; entry.readBytes = (await file.arrayBuffer()).byteLength;
              }
              entry.stage = 'readable';
            } catch (error) { entry.exception = { name: error.name, message: error.message }; }
          }
        } catch (error) { cache.push({ stage: 'directory', exception: { name: error.name, message: error.message } }); }
        return {
        history: JSON.parse(localStorage.getItem('reploid.chat-workspace:v1')),
        error: document.querySelector('[data-network-message]')?.textContent,
        contribution: document.querySelector('[data-compute-sharing-row] [id$="-status"]')?.textContent,
        fileContribution: document.querySelector('[data-file-sharing-row] [id$="-status"]')?.textContent,
        progress: document.querySelector('[data-contribution-progress]')?.textContent,
        storage: await navigator.storage.estimate(), cache
      }; }, model); } catch (error) { return { diagnosticsError: error.message }; }
    }));
    if (reference && states[0]?.history) {
      let evidence;
      try {
        const comparison = await compareObservedLogits(observations, states[0].history, reference, 0.001);
        evidence = { expectedSteps: reference.expected.reduce((sum, item) => sum + item.steps.length, 0),
          observedSteps: comparison.length, comparison,
          scope: 'Retained even when a later lifecycle check fails; incomplete observation is not qualification.' };
      } catch (error) { evidence = { error: error.message, qualified: false }; }
      await info.attach('numerical-at-exit.json', { contentType: 'application/json', body: JSON.stringify(evidence, null, 2) });
    }
    const stateAtExit = JSON.stringify({
      browserLifecycle,
      signalingEvidence, signalingEvents: signaling?.map(control => control.events) || null,
      executorQuotaMiB, seedObservation,
      physicalDevices: remote ? 2 : 1, browserContexts: contexts.length,
      applicationProfiles: { [localHost]: process.platform === 'darwin' ? 'ordinary' : 'private',
        ...(remote ? { [remoteHost]: process.env.REPLOID_EXECUTOR_CDP === '1' ? 'ordinary' : 'private' } : {}) },
      adapterInfo, browser: browser.version(), modelIdentity: model.identity,
      states, replicaObservation, observations: observations.map(({ steps, ...device }) => ({ ...device, steps: steps.map(({ logits, ...step }) => step) })), requesterWeights, contributorOrigins, seedFiles, errors
    }, null, 2);
    await writeFile(info.outputPath('state-at-exit.json'), stateAtExit);
    await info.attach('state-at-exit.json', { contentType: 'application/json', body: stateAtExit });
    // Save the original failure first; independent diagnostics must not delay it.
    await runCapacityControls();
    await writeFile(info.outputPath('capacity-controls.json'), JSON.stringify(standaloneDenials, null, 2));
    await Promise.all(contexts.map(context => context.close()));
    await Promise.all(profiles.map(profile => rm(profile, { recursive: true, force: true })));
    await remote?.close();
  }
});

  });

  test.describe("p2p-actual-inference", () => {


const BASE_URL = 'http://localhost:8000';
const ACTUAL_INFERENCE_TIMEOUT_MS = 300000;
const RELAY_MODE = process.env.REPLOID_E2E_RELAY_MODE === 'server' ? 'server' : 'local';
const RELAY_LABEL = RELAY_MODE === 'server' ? 'server relay' : 'local tab';
const FORCE_TURN = process.env.REPLOID_E2E_FORCE_TURN === '1';
const STRICT_ARTIFACT_PREFLIGHT = process.env.REPLOID_E2E_STRICT_ARTIFACT_PREFLIGHT === '1';
const rawSha256 = (value) => String(value || '').replace(/^sha256:/, '');
const SEQUENCE_MODEL = getEnabledPoolModelContract('esm2-t12-35m-ur50d-f32-af32');
const PUBLIC_PROTEIN_SEQUENCE = 'MKTAYIAKQRQISFVKSHFSRQ';
const SECOND_PUBLIC_PROTEIN_SEQUENCE = 'ACDEFGHIKLMNPQRSTVWY';
const LONG_PUBLIC_PROTEIN_SEQUENCE = 'ACDEFGHIKLMNPQRSTVWY'.repeat(50);
const MAX_PUBLIC_PROTEIN_SEQUENCE = `${'ACDEFGHIKLMNPQRSTVWY'.repeat(51)}ACDE`;
const browserQualificationHash = (value) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
const isSha256 = (value) => /^sha256:[a-f0-9]{64}$/.test(String(value || ''));

const roomIdFor = (testInfo) => (
  `actual-inference-${testInfo.workerIndex}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
);

const routeUrl = (baseURL, route, roomId) => {
  const url = new URL(route, baseURL || BASE_URL);
  url.searchParams.set('room', roomId);
  url.searchParams.set('relay', RELAY_MODE);
  return url.toString();
};

const installActualRuntimeConfig = async (context) => {
  await context.addInitScript(({ forceTurn, strictArtifactPreflight }) => {
    window.REPLOID_POOL_DISCOVERY_WINDOW_MS = 30000;
    window.REPLOID_POOL_RECEIPT_WINDOW_MS = 300000;
    window.REPLOID_POOL_QUEUE_WINDOW_MS = 300000;
    window.REPLOID_POOL_MAX_OUTPUT_TOKENS = 2;
    window.REPLOID_POOL_STRICT_ARTIFACT_PREFLIGHT = strictArtifactPreflight;
    window.REPLOID_POOL_FORCE_RELAY = forceTurn;
  }, { forceTurn: FORCE_TURN, strictArtifactPreflight: STRICT_ARTIFACT_PREFLIGHT });
};

const createInferenceNodeContexts = async (browser) => {
  const providerContext = await browser.newContext();
  const requesterContext = RELAY_MODE === 'server'
    ? await browser.newContext()
    : providerContext;
  await installActualRuntimeConfig(providerContext);
  if (requesterContext !== providerContext) {
    await installActualRuntimeConfig(requesterContext);
  }
  return {
    providerContext,
    requesterContext,
    async close() {
      await requesterContext.close().catch(() => null);
      if (providerContext !== requesterContext) {
        await providerContext.close().catch(() => null);
      }
    }
  };
};

const createMultiProviderNodeContexts = async (browser, providerCount = 2) => {
  const sharedContext = RELAY_MODE === 'local' ? await browser.newContext() : null;
  const providerContexts = sharedContext
    ? Array.from({ length: providerCount }, () => sharedContext)
    : await Promise.all(Array.from({ length: providerCount }, () => browser.newContext()));
  const requesterContext = sharedContext || await browser.newContext();
  const uniqueContexts = [...new Set([...providerContexts, requesterContext])];
  await Promise.all(uniqueContexts.map(installActualRuntimeConfig));
  return {
    providerContexts,
    requesterContext,
    async close() {
      await Promise.all(uniqueContexts.map((context) => context.close().catch(() => null)));
    }
  };
};

const wireDiagnostics = (page, label) => {
  page.on('console', (message) => {
    const text = message.text();
    if (/doppler|webgpu|model|manifest|pool|peer|error|failed/i.test(text)) {
      console.log(`[${label}:console:${message.type()}] ${text}`);
    }
  });
  page.on('pageerror', (error) => {
    console.log(`[${label}:pageerror] ${error.stack || error.message}`);
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    if (/doppler|models|esm\.sh|webgpu/i.test(url)) {
      console.log(`[${label}:requestfailed] ${request.method()} ${url} ${request.failure()?.errorText || ''}`);
    }
  });
};

const openPoolPage = async (context, baseURL, route, roomId, label) => {
  const page = await context.newPage();
  wireDiagnostics(page, label);
  await page.goto(routeUrl(baseURL, route, roomId), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.pool-home', { timeout: 45000 });
  await expect(page.locator('code[data-pool-room-id]')).toHaveText(roomId);
  await expect(page.locator('[data-pool-relay-mode]')).toHaveText(RELAY_LABEL);
  await expect.poll(() => page.evaluate(() => (
    new URL(window.location.href).searchParams.get('relay')
  ))).toBe(RELAY_MODE);
  return page;
};

const parseJson = (text) => {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return null;
  }
};

const readSnapshot = async (page, resultId) => page.evaluate((id) => {
  const raw = document.getElementById(`${id}-raw`)?.textContent || '';
  return {
    url: window.location.href,
    providerStatus: document.querySelector('[data-pool-provider-status]')?.textContent?.trim() || null,
    providerState: document.querySelector('[data-pool-provider-status]')?.dataset?.providerState || null,
    stream: document.getElementById(`${id}-stream`)?.textContent || '',
    raw
  };
}, resultId).then((snapshot) => ({
  ...snapshot,
  parsed: parseJson(snapshot.raw)
}));

const stringifySnapshot = (snapshot) => JSON.stringify(snapshot, null, 2);

const trackModelArtifactRequests = (page, model) => {
  const requests = [];
  const pendingResponses = new Set();
  Object.defineProperty(requests, 'failures', {
    value: [],
    enumerable: false
  });
  Object.defineProperty(requests, 'responses', {
    value: [],
    enumerable: false
  });
  Object.defineProperty(requests, 'waitForResponses', {
    value: async () => Promise.all([...pendingResponses]),
    enumerable: false
  });
  page.on('request', (request) => {
    const url = request.url();
    if (/(?:capsule\.json|manifest\.json|tokenizer\.json|shard_\d+\.bin)(?:$|[?#])/i.test(url)) {
      requests.push(url);
    }
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    if (/(?:capsule\.json|manifest\.json|tokenizer\.json|shard_\d+\.bin)(?:$|[?#])/i.test(url)) {
      requests.failures.push({
        url,
        error: request.failure()?.errorText || 'unknown browser request failure'
      });
    }
  });
  page.on('response', (response) => {
    const url = response.url();
    if (!/(?:capsule\.json|manifest\.json|tokenizer\.json|shard_\d+\.bin)(?:$|[?#])/i.test(url)) return;
    const observation = response.allHeaders().then((headers) => {
      requests.responses.push({
        url,
        status: response.status(),
        headers
      });
    });
    pendingResponses.add(observation);
    void observation.finally(() => pendingResponses.delete(observation));
  });
  return requests;
};

const expectPinnedArtifactOrigin = async (requests, model, browserOrigin = BASE_URL) => {
  await requests.waitForResponses?.();
  const expectedBase = String(model.loadInput?.url || '').replace(/\/+$/, '');
  const expectedOrigin = new URL(browserOrigin).origin;
  expect(expectedBase).toMatch(/^https:\/\/storage\.googleapis\.com\/reploid-model-artifacts\//);
  expect(requests.some((url) => url.startsWith(`${expectedBase}/`))).toBe(true);
  expect(requests.some((url) => url.includes('huggingface.co/'))).toBe(false);
  const responses = requests.responses.filter((response) => response.url.startsWith(`${expectedBase}/`));
  expect(responses.length).toBeGreaterThan(0);
  for (const response of responses) {
    expect(response.status).toBeGreaterThanOrEqual(200);
    expect(response.status).toBeLessThan(300);
    expect(response.headers['access-control-allow-origin']).toBe(expectedOrigin);
    expect(response.headers.etag).toBeTruthy();
    expect(response.headers['cache-control']).toContain('immutable');
  }
};

const browserQualificationReleaseIdentity = () => ({
  sourceRevision: process.env.REPLOID_BROWSER_QUALIFICATION_SOURCE_REVISION || null,
  sourceTreeHash: process.env.REPLOID_BROWSER_QUALIFICATION_SOURCE_TREE_HASH || null,
  browserBundleHash: process.env.REPLOID_BROWSER_QUALIFICATION_BUNDLE_HASH || null,
  sourceDirty: process.env.REPLOID_BROWSER_QUALIFICATION_SOURCE_DIRTY !== 'false'
});

const attachRelayReceipt = async (testInfo, lane, roomId, result = {}) => {
  const receipt = result.receiptRecord?.receipt
    || result.receiptPayload?.body?.receipt
    || result.receiptPayloads?.[0]?.body?.receipt
    || null;
  await testInfo.attach(`poolday-${RELAY_MODE}-${lane}-receipt.json`, {
    body: Buffer.from(JSON.stringify({
      schema: 'reploid.pool.browser_lane_receipt/v1',
      lane,
      relay: RELAY_MODE,
      roomId,
      baseUrl: testInfo.project.use.baseURL || null,
      release: browserQualificationReleaseIdentity(),
      modelId: receipt?.model?.id || receipt?.model?.modelId || result.assignment?.model?.modelId || null,
      artifactIdentity: receipt?.model?.artifactIdentity || null,
      providerId: result.assignment?.providerId || receipt?.providerId || null,
      requesterId: result.requesterAcceptance?.requesterId || result.assignment?.requesterId || null,
      transport: result.transport || null,
      transportDiagnostics: result.transportDiagnostics || null,
      relayMetrics: result.relayMetrics || null,
      embeddingDimensions: result.embeddingDimensions || receipt?.sequence?.embeddingDim || null,
      receiptHash: result.receiptHash || null,
      agreementHash: result.agreement?.agreementHash || null,
      agreementAccepted: result.agreement?.accepted === true,
      requesterAccepted: result.requesterAcceptance?.accepted === true,
      requesterSignature: result.requesterAcceptance?.requesterSignature || null,
      sequenceResultHash: result.sequenceResultHash || null,
      completedAt: new Date().toISOString()
    }, null, 2)),
    contentType: 'application/json'
  });
};

const attachIncompleteBrowserQualificationObservation = async (testInfo, {
  model,
  providerPage,
  artifactRequests,
  firstProvider,
  restoredProvider,
  result
} = {}) => {
  await artifactRequests.waitForResponses?.();
  const browserIdentity = await providerPage?.evaluate(() => navigator.userAgent).catch(() => null)
    || process.env.REPLOID_BROWSER_QUALIFICATION_BROWSER
    || 'unrecorded-browser';
  const observedBrowserVersion = String(browserIdentity)
    .match(/(?:HeadlessChrome|Chrome|Chromium)\/([0-9.]+)/)?.[1]
    || 'unrecorded';
  const gpuIdentity = firstProvider?.capabilityProfile?.deviceInfo?.adapterInfo
    || firstProvider?.runtime?.device?.adapterInfo
    || firstProvider?.runtime?.profile?.device?.adapterInfo
    || 'unrecorded-gpu';
  const policyHash = result?.assignment?.policyConfigHash || result?.assignment?.generationConfigHash || null;
  let observation = buildBrowserQualificationObservation({
    model,
    exactModelContractKey: exactModelContractKey(model),
    release: browserQualificationReleaseIdentity(),
    browser: {
      family: 'Chromium',
      version: String(process.env.REPLOID_BROWSER_QUALIFICATION_BROWSER_VERSION || observedBrowserVersion),
      userAgentHash: browserQualificationHash(browserIdentity)
    },
    gpu: { adapterIdentity: typeof gpuIdentity === 'string' ? gpuIdentity : JSON.stringify(gpuIdentity) },
    policyHash,
    outputHash: result?.sequenceResultHash || null,
    receiptHash: result?.receiptHash || null,
    artifacts: {
      manifestHash: model.manifestHash,
      tokenizerHash: model.tokenizerHash,
      shardSetHash: model.artifactIdentity?.shardSetHash || null
    },
    independentReproductions: []
  });
  const artifactEvidenceHash = browserQualificationHash({
    modelId: model.modelId,
    manifestHash: model.manifestHash,
    tokenizerHash: model.tokenizerHash,
    shardSetHash: model.artifactIdentity?.shardSetHash || null,
    artifactRequests: [...artifactRequests],
    artifactResponses: artifactRequests.responses
  });
  // A release smoke run is still useful when promotion-grade release hashes
  // were not supplied, but it must remain an incomplete observation. Passing
  // checks are only legal when every evidence binding can identify the exact
  // deployed release, model, policy, output, and receipt.
  const hasHashAddressedBindings = Boolean(observation.release?.sourceRevision)
    && isSha256(observation.release?.sourceTreeHash)
    && isSha256(observation.release?.browserBundleHash)
    && observation.release?.sourceDirty === false
    && isSha256(observation.identity?.modelHash)
    && isSha256(observation.artifacts?.manifestHash)
    && isSha256(observation.artifacts?.tokenizerHash)
    && isSha256(observation.artifacts?.shardSetHash)
    && isSha256(observation.browser?.userAgentHash)
    && isSha256(observation.policyHash)
    && isSha256(observation.outputHash)
    && isSha256(observation.receiptHash);
  const hasObservedBindings = isSha256(observation.identity?.modelHash)
    && isSha256(observation.artifacts?.manifestHash)
    && isSha256(observation.artifacts?.tokenizerHash)
    && isSha256(observation.artifacts?.shardSetHash)
    && isSha256(observation.browser?.userAgentHash)
    && Boolean(observation.gpu?.adapterIdentity)
    && isSha256(observation.policyHash)
    && isSha256(observation.outputHash)
    && isSha256(observation.receiptHash);
  const recordCheck = (check, executedSuccessfully, facts) => {
    if (!executedSuccessfully || !hasObservedBindings) return;
    observation = recordBrowserQualificationCheck(observation, {
      check,
      status: hasHashAddressedBindings ? 'passed' : 'observed',
      evidence: buildBrowserQualificationCheckEvidence(observation, {
        check,
        browserRunId: `${testInfo.project.name}:${testInfo.workerIndex}:${testInfo.testId}`,
        observedAt: new Date().toISOString(),
        resultHash: browserQualificationHash(facts),
        artifactHash: artifactEvidenceHash
      })
    });
  };
  const expectedArtifactBase = String(model.loadInput?.url || '').replace(/\/+$/, '');
  const browserOrigin = new URL(providerPage.url()).origin;
  const deliveredResponses = artifactRequests.responses.filter((response) => response.url.startsWith(`${expectedArtifactBase}/`));
  recordCheck('immutableArtifactDelivery', deliveredResponses.length > 0 && deliveredResponses.every((response) => (
    response.status >= 200
    && response.status < 300
    && response.headers['access-control-allow-origin'] === browserOrigin
    && String(response.headers['cache-control'] || '').includes('immutable')
    && Boolean(response.headers.etag)
  )), { requests: [...artifactRequests], responses: deliveredResponses });
  recordCheck('completeHashVerification', STRICT_ARTIFACT_PREFLIGHT === true, firstProvider?.runtime?.persistentCache || null);
  recordCheck('webGpuExecution', firstProvider?.capabilityProfile?.deviceInfo?.hasWebGPU === true, firstProvider?.capabilityProfile?.deviceInfo || null);
  recordCheck('opfsPersistence', firstProvider?.runtime?.persistentCache?.backend === 'opfs', firstProvider?.runtime?.persistentCache || null);
  recordCheck('opfsRestoration', restoredProvider?.runtime?.persistentCache?.fromCache === true, restoredProvider?.runtime?.persistentCache || null);
  recordCheck('receiptIntegrity', result?.agreement?.accepted === true && result?.requesterAcceptance?.accepted === true, {
    receiptHash: result?.receiptHash,
    agreement: result?.agreement,
    requesterAcceptance: result?.requesterAcceptance
  });
  await testInfo.attach('poolday-browser-qualification-observation.incomplete.json', {
    body: Buffer.from(JSON.stringify(observation, null, 2)),
    contentType: 'application/json'
  });
};

const expectForcedTurnTransport = (result) => {
  if (!FORCE_TURN) return;
  expect(result.transportDiagnostics?.length || 0).toBeGreaterThan(0);
  for (const diagnostics of result.transportDiagnostics) {
    expect(diagnostics).toMatchObject({
      state: 'connected',
      iceTransportPolicy: 'relay',
      turnConfigured: true,
      localIceCandidateTypes: ['relay'],
      remoteIceCandidateTypes: ['relay']
    });
  }
};

const waitForActualResult = async ({
  page,
  resultId,
  isComplete,
  timeoutMs = ACTUAL_INFERENCE_TIMEOUT_MS
}) => {
  const deadline = Date.now() + timeoutMs;
  let snapshot = await readSnapshot(page, resultId);
  while (Date.now() < deadline) {
    const parsed = snapshot.parsed || {};
    const terminalError = parsed.status === 'error'
      || parsed.error
      || /^Error:/m.test(snapshot.raw)
      || /could not complete|failed:/i.test(snapshot.stream);
    if (terminalError) {
      throw new Error(snapshot.stream || snapshot.raw || parsed.reason || parsed.error);
    }
    if (isComplete(parsed)) return parsed;
    await page.waitForTimeout(1000);
    snapshot = await readSnapshot(page, resultId);
  }
  throw new Error(`Timed out waiting for ${resultId}.\n${stringifySnapshot(snapshot)}`);
};

const waitForProviderListening = async (page, artifactRequests = null) => {
  const toggle = page.locator('#pool-provider-worker-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('data-contribution-action', 'start');
  await toggle.click();
  try {
    const deadline = Date.now() + ACTUAL_INFERENCE_TIMEOUT_MS;
    let snapshot = await readSnapshot(page, 'pool-provider-result');
    while (Date.now() < deadline) {
      const artifactFailure = artifactRequests?.failures?.[0];
      if (artifactFailure) {
        throw new Error(`Model artifact delivery failed: ${artifactFailure.url} (${artifactFailure.error})`);
      }
      snapshot = await readSnapshot(page, 'pool-provider-result');
      const parsed = snapshot.parsed || {};
      const startupError = providerStartupError(snapshot);
      if (startupError) throw new Error(startupError);
      if (snapshot.providerState === 'online' && parsed.runner === 'peer_room_listening') return;
      await page.waitForTimeout(1000);
      snapshot = await readSnapshot(page, 'pool-provider-result');
    }
    throw new Error(`Timed out waiting for provider startup.\n${stringifySnapshot(snapshot)}`);
  } catch (error) {
    const snapshot = await readSnapshot(page, 'pool-provider-result');
    throw new Error(`Actual Doppler provider did not start.\n${stringifySnapshot(snapshot)}\n${error.message}`);
  }
};

const waitForRestoredProviderListening = async (page) => {
  await expect.poll(async () => {
    const snapshot = await readSnapshot(page, 'pool-provider-result');
    const parsed = snapshot.parsed || {};
    if (parsed.status === 'error' || parsed.error) return `error:${parsed.reason || parsed.error}`;
    if (snapshot.providerState === 'online' && parsed.runner === 'peer_room_listening') return 'ready';
    return parsed.runner || parsed.status || snapshot.providerState || snapshot.providerStatus || 'waiting';
  }, {
    timeout: ACTUAL_INFERENCE_TIMEOUT_MS,
    intervals: [1000, 2500, 5000]
  }).toBe('ready');
};

const submitActualSequence = async (page, sequence, policyId = 'fastest_receipt', {
  publishResearch = policyId === 'ring_quorum_receipt'
} = {}) => {
  await expect(page.locator('#pool-run-submit')).toBeVisible();
  const policy = page.locator('#pool-run-policy');
  await expect(policy).toBeAttached();
  const advanced = policy.locator('xpath=ancestor::details[1]');
  if (await advanced.count() && !(await advanced.evaluate((element) => element.open))) {
    await advanced.locator('summary').click();
  }
  await expect(policy).toBeVisible();
  await policy.selectOption(policyId);
  await expect(policy).toHaveValue(policyId);
  const publicSequence = page.locator('#pool-run-sequence-public');
  if (!(await publicSequence.isChecked())) await publicSequence.check();
  const publicEvidence = page.locator('#pool-run-research-public');
  if (await publicEvidence.count()) {
    if (publishResearch && !(await publicEvidence.isChecked())) await publicEvidence.check();
    if (!publishResearch && await publicEvidence.isChecked()) await publicEvidence.uncheck();
    await page.locator('#pool-run-intent-kind').selectOption('question');
    await page.locator('#pool-run-intent-label').fill('Public ESM-2 qualification sequence');
    await page.locator('#pool-run-intent-text').fill('Produce receipt-backed embedding evidence for the declared public protein sequence.');
  } else if (publishResearch) {
    throw new Error('Research publication requires the Research Room-1 requester route');
  }
  await page.locator('#pool-run-prompt').fill(sequence);
  await page.locator('#pool-run-submit').click();
};

const runActualSequence = async (page, sequence, policyId = 'fastest_receipt', options = {}) => {
  await submitActualSequence(page, sequence, policyId, options);
  try {
    return await waitForActualResult({
      page,
      resultId: 'pool-run-result',
      isComplete: (parsed) => (
        parsed.transport === 'webrtc_peer_room'
        && parsed.receiptHash
        && typeof parsed.sequenceResultHash === 'string'
      )
    });
  } catch (error) {
    const snapshot = await readSnapshot(page, 'pool-run-result');
    throw new Error(`Actual P2P inference did not complete.\n${stringifySnapshot(snapshot)}\n${error.message}`);
  }
};

const corruptCachedModelShard = async (page, model) => page.evaluate(async model => {
  const { sha256Hex } = await import('/pool/inference-receipt.js');
  const shard = model.executablePack.artifacts.find(artifact => artifact.role === 'weight-shard');
  if (!shard) throw new Error('Qualification requires a pinned Capsule weight shard');
  const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(model.artifactPolicy.cacheName);
  const file = await directory.getFileHandle(shard.hash.slice(7));
  const original = new Uint8Array(await (await file.getFile()).arrayBuffer());
  const mutated = original.slice(); mutated[0] ^= 1;
  const writable = await file.createWritable();
  try { await writable.write(mutated); await writable.close(); }
  catch (error) { await writable.abort().catch(() => {}); throw error; }
  return { path: shard.path, bytes: original.length, hashAlgorithm: 'sha256', expectedHash: shard.hash,
    originalHash: (await sha256Hex(original)).slice(7), mutatedHash: (await sha256Hex(mutated)).slice(7) };
}, model);

test.describe('Run and Contribute actual browser inference', () => {
  test('an empty room falls back to real local ESM-2 without sharing compute', async ({ page }, testInfo) => {
    test.skip(process.env.REPLOID_E2E_ACTUAL_INFERENCE !== '1', 'Physical inference is explicitly enabled');
    await page.addInitScript(() => {
      localStorage.setItem('reploid.pool.participation.v1', JSON.stringify({ mode: 'request' }));
      window.REPLOID_POOL_DISCOVERY_WINDOW_MS = 100;
      window.REPLOID_POOL_RECEIPT_WINDOW_MS = 300000;
    });
    wireDiagnostics(page, 'local-fallback');
    const modelRequests = trackModelArtifactRequests(page);
    await page.goto(`/?relay=local&room=empty-local-${Date.now()}`);
    await page.getByRole('textbox', { name: 'Public protein sequence' }).fill(PUBLIC_PROTEIN_SEQUENCE);
    await page.locator('#pool-home-sequence-public').check();
    await page.getByRole('button', { name: 'Run model', exact: true }).click();
    await expect.poll(async () => {
      const snapshot = await readSnapshot(page, 'pool-home-run-result');
      const failure = providerStartupError(snapshot);
      if (failure) throw new Error(failure);
      return snapshot.parsed?.transport;
    }, { timeout: ACTUAL_INFERENCE_TIMEOUT_MS }).toBe('local_capsule');
    const result = (await readSnapshot(page, 'pool-home-run-result')).parsed;
    expect(result.status).toBe('completed');
    expect(result.embeddingDimensions).toBe(480);
    expect(result.receiptHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.networkFailure.code).toBe('peer_provider_not_found');
    expect(result.relay).toBe('none');
    expect(result.requesterAcceptance).toBeUndefined();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('reploid.pool.participation.v1')).mode)).toBe('request');
    expect(await page.evaluate(() => sessionStorage.getItem('reploid.pool.contribution-resume.v1'))).toBeNull();
    expect(modelRequests.some(url => /shard_\d+\.bin/.test(url))).toBe(true);
    await testInfo.attach('local-capsule-result.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
    await page.reload();
    await expect(page.locator('[data-pool-run-surface]')).toHaveAttribute('data-run-state', 'inspecting');
    const restored = (await readSnapshot(page, 'pool-home-run-result')).parsed;
    expect(restored.receiptHash).toBe(result.receiptHash);
    expect(restored.transport).toBe('local_capsule');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('reploid.pool.participation.v1')).mode)).toBe('request');
  });
  test.skip(process.env.REPLOID_E2E_ACTUAL_INFERENCE !== '1', 'Set REPLOID_E2E_ACTUAL_INFERENCE=1 to run the real Doppler browser workload.');

  test('loads ESM-2, embeds a public protein sequence, and returns a signed peer receipt', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(900000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      const providerPage = await openPoolPage(nodes.providerContext, baseURL, '/compute', roomId, 'provider');
      const initialArtifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      let observeReloadRequests = false;
      let shardRequestsAfterReload = 0;
      providerPage.on('request', (request) => {
        if (observeReloadRequests && /\/shard_\d+\.bin(?:$|[?#])/i.test(request.url())) {
          shardRequestsAfterReload += 1;
        }
      });
      await expect(providerPage.locator('#pool-provider-model')).toHaveValue(LAUNCH_MODEL.modelId);
      const runPage = await openPoolPage(nodes.requesterContext, baseURL, '/ask', roomId, 'requester');
      await waitForProviderListening(providerPage, initialArtifactRequests);
      const firstProvider = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      await expectPinnedArtifactOrigin(initialArtifactRequests, LAUNCH_MODEL, providerPage.url());
      expect(firstProvider.runtime?.persistentCache).toMatchObject({
        backend: 'opfs'
      });
      expect(firstProvider.runtime?.persistentCache?.fetchedBytes).toBeGreaterThan(0);
      expect(firstProvider.runtime?.persistentCache?.corruptCacheBytes).toBe(0);
      expect(firstProvider.runtime?.persistentCache?.manifestHash).toBe(LAUNCH_MODEL.manifestHash);

      const result = await runActualSequence(runPage, PUBLIC_PROTEIN_SEQUENCE);

      expect(result.transport).toBe('webrtc_peer_room');
      expectForcedTurnTransport(result);
      expect(result.outputKind).toBe('sequence.embedding.v1');
      expect(result.sequenceResultHash).toMatch(/^sha256:/);
      expect(result.embeddingDimensions).toBe(480);
      expect(result.receiptHash).toMatch(/^sha256:/);
      expect(result.receiptRecord?.receipt?.model?.id || result.receiptRecord?.receipt?.model?.modelId).toBe(LAUNCH_MODEL.modelId);
      expect(result.receiptPayloads).toHaveLength(1);
      expect(result.agreement.accepted).toBe(true);
      expect(result.requesterAcceptance?.accepted).toBe(true);
      expect(result.researchSubmissionHash).toBeUndefined();
      expect(result.researchResultHash).toBeUndefined();
      expect(result.embeddingPublicationConsent).not.toBe(true);
      expect(result.requesterAcceptance?.requesterSignature).toBeTruthy();
      expect(result.requesterAcceptance?.requesterId).not.toBe(result.assignment?.providerId);
      await expect(runPage.locator('#pool-run-result-embedding-outcome')).toBeVisible();
      await expect(runPage.locator('#pool-run-result-embedding-outcome')).toContainText('480 dimensions');
      await expect(runPage.locator('[data-pool-copy-embedding]')).toBeDisabled();
      const contributorEvidence = runPage.locator('details.pool-contributor-details');
      await expect(contributorEvidence).toBeVisible();
      await contributorEvidence.locator(':scope > summary').click();
      await expect(contributorEvidence).toHaveJSProperty('open', true);
      await testInfo.attach(`poolday-${RELAY_MODE}-protein-requester-journey.png`, {
        body: await runPage.screenshot({ fullPage: true }),
        contentType: 'image/png'
      });
      await attachRelayReceipt(testInfo, 'protein', roomId, result);

      observeReloadRequests = true;
      await providerPage.reload({ waitUntil: 'domcontentloaded' });
      await providerPage.waitForSelector('.pool-home');
      await waitForRestoredProviderListening(providerPage);
      const restoredProvider = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      expect(restoredProvider.identity?.roleId).toBe(firstProvider.identity?.roleId);
      expect(restoredProvider.runtime?.persistentCache).toMatchObject({
        backend: 'opfs',
        fromCache: true
      });
      expect(restoredProvider.runtime?.persistentCache?.manifestHash).toBe(LAUNCH_MODEL.manifestHash);
      expect(restoredProvider.runtime?.persistentCache?.fetchedBytes).toBe(0);
      expect(restoredProvider.runtime?.persistentCache?.cacheBytes).toBeGreaterThan(0);
      expect(shardRequestsAfterReload).toBe(0);
      await attachIncompleteBrowserQualificationObservation(testInfo, {
        model: LAUNCH_MODEL,
        providerPage,
        artifactRequests: initialArtifactRequests,
        firstProvider,
        restoredProvider,
        result
      });
    } finally {
      await nodes.close();
    }
  });

  test('preserves an actual ESM-2 request for explicit recovery after requester reload', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(900000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      const providerPage = await openPoolPage(nodes.providerContext, baseURL, '/compute', roomId, 'interruption-provider');
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      const requesterPage = await openPoolPage(nodes.requesterContext, baseURL, '/ask', roomId, 'interruption-requester');
      await waitForProviderListening(providerPage, artifactRequests);

      await submitActualSequence(requesterPage, LONG_PUBLIC_PROTEIN_SEQUENCE);
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Computing', {
        timeout: 30000
      });
      const requestStatusBeforeReload = await requesterPage.locator('[data-pool-run-status]').textContent();
      expect(requestStatusBeforeReload).not.toBe('Ready');

      await requesterPage.reload({ waitUntil: 'domcontentloaded' });
      await requesterPage.waitForSelector('.pool-home');
      await expect(requesterPage.locator('[data-pool-run-status]')).toHaveText('Previous request needs a decision');
      await expect(requesterPage.locator('#pool-run-result-raw')).toContainText('Code: peer_request_interrupted');
      await expect(requesterPage.locator('#pool-run-result-recovery')).toContainText('has not been resumed or sent again');
      await expect(requesterPage.locator('#pool-run-prompt')).toHaveValue(LONG_PUBLIC_PROTEIN_SEQUENCE);
      await requesterPage.waitForTimeout(1000);
      await expect(requesterPage.locator('[data-pool-run-status]')).toHaveText('Previous request needs a decision');
      const providerStatusAfterReload = await providerPage.locator('[data-pool-provider-status]').textContent();

      await requesterPage.locator('[data-pool-run-recovery-action="discard_interrupted_request"]').click();
      await expect(requesterPage.locator('[data-pool-run-status]')).toHaveText('Ready for a new request');
      await expect(requesterPage.locator('[data-pool-run-output]')).toBeHidden();
      await testInfo.attach('poolday-actual-interruption-recovery-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_interruption_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          sequenceLength: LONG_PUBLIC_PROTEIN_SEQUENCE.length,
          executionStartObserved: true,
          providerStatusBeforeReload: 'Computing',
          providerStatusAfterReload,
          requestStatusBeforeReload,
          recoveryCode: 'peer_request_interrupted',
          automaticRetry: false,
          userDecisionRequired: true,
          userDecision: 'discarded',
          lateResultPublishedInReloadedPage: false,
          claimBoundary: 'Actual ESM-2 provider execution had started before requester reload. The reloaded page required an explicit retry or discard decision, did not retry automatically, and did not publish a late result before discard. This dirty local observation is not a clean-release browser qualification check.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await nodes.close();
    }
  });

  test('creates a new actual ESM-2 request after explicit interruption retry', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(1800000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      await Promise.all([...new Set([nodes.providerContext, nodes.requesterContext])].map((context) => (
        context.addInitScript(() => {
          window.REPLOID_POOL_RECEIPT_WINDOW_MS = 600000;
          window.REPLOID_POOL_QUEUE_WINDOW_MS = 600000;
        })
      )));
      const providerPage = await openPoolPage(nodes.providerContext, baseURL, '/compute', roomId, 'interruption-retry-provider');
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      const requesterPage = await openPoolPage(nodes.requesterContext, baseURL, '/ask', roomId, 'interruption-retry-requester');
      await waitForProviderListening(providerPage, artifactRequests);

      await submitActualSequence(requesterPage, MAX_PUBLIC_PROTEIN_SEQUENCE);
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Computing', {
        timeout: 30000
      });
      const interruptedProviderEvent = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      const interruptedAssignmentId = interruptedProviderEvent?.assignment?.assignmentId || null;
      expect(interruptedAssignmentId).toBeTruthy();

      await requesterPage.reload({ waitUntil: 'domcontentloaded' });
      await requesterPage.waitForSelector('.pool-home');
      await expect(requesterPage.locator('[data-pool-run-status]')).toHaveText('Previous request needs a decision');
      await expect(requesterPage.locator('#pool-run-result-raw')).toContainText('Code: peer_request_interrupted');
      await expect(requesterPage.locator('#pool-run-prompt')).toHaveValue(MAX_PUBLIC_PROTEIN_SEQUENCE);
      await requesterPage.locator('[data-pool-run-recovery-action="retry_interrupted_request"]').click();

      const retried = await waitForActualResult({
        page: requesterPage,
        resultId: 'pool-run-result',
        timeoutMs: 1500000,
        isComplete: (parsed) => (
          parsed.transport === 'webrtc_peer_room'
          && parsed.receiptHash
          && typeof parsed.sequenceResultHash === 'string'
        )
      });
      expect(retried.assignment?.assignmentId).toBeTruthy();
      expect(retried.assignment.assignmentId).not.toBe(interruptedAssignmentId);
      expect(retried.receiptHash).toMatch(/^sha256:/);
      expect(retried.agreement?.accepted).toBe(true);
      expect(retried.requesterAcceptance?.accepted).toBe(true);
      expect(retried.deliveryPolicy).toEqual({
        queueWindowMs: 600000,
        receiptWindowMs: 600000,
        queueDeadlineStartsOn: 'provider_queued_status',
        receiptDeadlineStartsOn: 'input_dispatch_or_provider_execution_started'
      });
      const retriedStatusTypes = retried.executionStatusEvidence.map((status) => status.type);
      expect(retriedStatusTypes).toContain('execution_started');
      if (retriedStatusTypes.includes('queued')) {
        expect(retriedStatusTypes.indexOf('queued')).toBeLessThan(
          retriedStatusTypes.indexOf('execution_started')
        );
      }
      expect(retried.executionStatusEvidence.every((status) => (
        status.assignmentId === retried.assignment.assignmentId
        && status.providerId === retried.assignment.providerId
        && status.claimBoundary.includes('not a signed receipt')
      ))).toBe(true);

      await testInfo.attach('poolday-actual-interruption-retry-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_interruption_retry_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          sequenceLength: MAX_PUBLIC_PROTEIN_SEQUENCE.length,
          executionStartObserved: true,
          recoveryCode: 'peer_request_interrupted',
          automaticRetry: false,
          userDecision: 'retry',
          interruptedAssignmentId,
          retriedAssignmentId: retried.assignment.assignmentId,
          distinctAssignment: retried.assignment.assignmentId !== interruptedAssignmentId,
          retryQueuedBehindInterruptedExecution: retriedStatusTypes.includes('queued'),
          queueStatusObserved: retriedStatusTypes.includes('queued'),
          executionStartedStatusObserved: retriedStatusTypes.includes('execution_started'),
          deliveryPolicy: retried.deliveryPolicy,
          retriedReceiptHash: retried.receiptHash,
          retriedAgreementAccepted: retried.agreement?.accepted === true,
          retriedRequesterAccepted: retried.requesterAcceptance?.accepted === true,
          claimBoundary: retriedStatusTypes.includes('queued')
            ? 'After actual ESM-2 execution began and requester reload required a decision, explicit retry created a distinct assignment. The single-job provider queued it until the abandoned execution settled, then returned a newly accepted receipt. This dirty local observation is not automatic resume, exactly-once execution, or clean-release browser qualification.'
            : 'After actual ESM-2 execution began and requester reload required a decision, explicit retry created a distinct assignment. The retry reached the provider without a reported queue wait, started a new execution, and returned a newly accepted receipt. This dirty local observation is not automatic resume, exactly-once execution, or clean-release browser qualification.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await nodes.close();
    }
  });

  test('cancels actual ESM-2 work after execution starts without publishing a receipt', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(900000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      const providerPage = await openPoolPage(nodes.providerContext, baseURL, '/compute', roomId, 'cancellation-provider');
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      const requesterPage = await openPoolPage(nodes.requesterContext, baseURL, '/ask', roomId, 'cancellation-requester');
      await waitForProviderListening(providerPage, artifactRequests);
      await requesterPage.evaluate(() => {
        window.REPLOID_POOL_RECEIPT_WINDOW_MS = 5000;
      });

      await submitActualSequence(requesterPage, LONG_PUBLIC_PROTEIN_SEQUENCE);
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Computing', {
        timeout: 30000
      });
      const toggle = providerPage.locator('#pool-provider-worker-toggle');
      await expect(toggle).toHaveAttribute('data-contribution-action', 'stop');
      await toggle.click();
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Stopping', {
        timeout: 30000
      });
      const stopping = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      expect(stopping).toMatchObject({
        runner: 'stopping',
        cancellation: {
          status: 'cancelled',
          reason: 'provider_stopped',
          cancellation: {
            requested: true,
            method: 'abort_signal',
            signal: { requested: true, method: 'abort_signal' },
            session: { requested: false, method: null }
          }
        }
      });

      await expect(requesterPage.locator('[data-pool-run-status]')).toHaveText(
        'No matching provider is currently available',
        { timeout: 30000 }
      );
      const requesterFailure = await requesterPage.locator('#pool-run-result-raw').textContent();
      expect(requesterFailure).toContain('Code: peer_provider_unresponsive');
      expect(requesterFailure).not.toContain('receiptHash');
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Idle', {
        timeout: ACTUAL_INFERENCE_TIMEOUT_MS
      });
      const closed = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      expect(closed).toMatchObject({ runner: 'stopped', runtime: { ok: true, status: 'closed' } });
      await waitForProviderListening(providerPage, artifactRequests);
      const recovered = await runActualSequence(requesterPage, PUBLIC_PROTEIN_SEQUENCE);
      expect(recovered.requesterAcceptance?.accepted).toBe(true);
      expect(recovered.receiptHash).toMatch(/^sha256:[a-f0-9]{64}$/);
      await testInfo.attach('poolday-actual-cancellation-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_cancellation_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          sequenceLength: LONG_PUBLIC_PROTEIN_SEQUENCE.length,
          mode: 'after_start',
          runtimeCancellation: stopping.cancellation || null,
          runtimeCleanup: closed.runtime,
          subsequentJob: {
            sequence: PUBLIC_PROTEIN_SEQUENCE,
            assignmentId: recovered.assignment?.id,
            receiptHash: recovered.receiptHash,
            requesterAccepted: recovered.requesterAcceptance.accepted
          },
          receiptPublished: false,
          requesterFailureCode: 'peer_provider_unresponsive',
          claimBoundary: 'Actual Poolday cancellation requested the per-execution abort signal, invalidated late output, closed the runtime after settlement, and allowed a new accepted job on the same provider. This does not prove physical GPU preemption before queue settlement, independent operators, or clean-release qualification.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await nodes.close();
    }
  });

  test('rejects a superseded actual ESM-2 result before receipt publication', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(900000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      const providerPage = await openPoolPage(nodes.providerContext, baseURL, '/compute', roomId, 'stale-provider');
      await providerPage.evaluate(async () => {
        const { createDopplerRuntime } = await import('/pool/doppler-runtime.js');
        const runtime = createDopplerRuntime({
          resultReleaseBarrier: async ({ signal }) => {
            window.REPLOID_E2E_RESULT_RELEASE_HELD = true;
            await new Promise((resolve) => {
              if (signal.aborted) {
                resolve();
                return;
              }
              signal.addEventListener('abort', resolve, { once: true });
            });
          }
        });
        window.REPLOID_DOPPLER_RUNTIME = runtime;
        window.REPLOID_POOL_ATTACH_DOPPLER_HANDLE = (handle, model = null, runtimeInfo = null) => (
          runtime.attachHandle(handle, model, runtimeInfo)
        );
      });
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      const requesterPage = await openPoolPage(nodes.requesterContext, baseURL, '/ask', roomId, 'stale-requester');
      await waitForProviderListening(providerPage, artifactRequests);
      await requesterPage.evaluate(() => {
        window.REPLOID_POOL_RECEIPT_WINDOW_MS = 5000;
      });

      await submitActualSequence(requesterPage, PUBLIC_PROTEIN_SEQUENCE);
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Computing', {
        timeout: 30000
      });
      await expect.poll(() => providerPage.evaluate(() => (
        window.REPLOID_E2E_RESULT_RELEASE_HELD === true
      )), {
        timeout: 300000,
        intervals: [250, 500, 1000]
      }).toBe(true);
      const toggle = providerPage.locator('#pool-provider-worker-toggle');
      await toggle.click();
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Idle', {
        timeout: 30000
      });
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveAttribute('data-provider-state', 'offline');
      const settled = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      expect(settled).toMatchObject({
        runner: 'stopped',
        runtime: {
          ok: true,
          status: 'closed',
          workSettlement: {
            status: 'stale_result_rejected',
            epoch: 0,
            errorName: 'StaleResultError',
            errorCode: 'pool_runtime_stale_result',
            reason: 'provider_stopped'
          }
        }
      });
      await expect(requesterPage.locator('[data-pool-run-status]')).toHaveText(
        'No matching provider is currently available',
        { timeout: 30000 }
      );
      const requesterFailure = await requesterPage.locator('#pool-run-result-raw').textContent();
      expect(requesterFailure).toContain('Code: peer_provider_unresponsive');
      expect(requesterFailure).not.toContain('receiptHash');
      await testInfo.attach('poolday-actual-stale-result-rejection-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_stale_result_rejection_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          sequenceLength: PUBLIC_PROTEIN_SEQUENCE.length,
          mode: 'after_backend_result_before_release',
          resultReleaseBarrier: 'qualification_probe',
          runtimeSettlement: settled.runtime?.workSettlement || null,
          receiptPublished: false,
          requesterFailureCode: 'peer_provider_unresponsive',
          claimBoundary: 'Actual ESM-2 completed behind a qualification-only result-release barrier; Poolday invalidated its epoch and rejected the superseded output before receipt construction. This dirty local observation is not a clean-release qualification check.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await nodes.close();
    }
  });

  test('rejects a corrupted ESM-2 manifest before advertising the provider', async ({ browser, baseURL }, testInfo) => {
    test.skip(!STRICT_ARTIFACT_PREFLIGHT, 'Strict artifact preflight is required for the corruption probe.');
    test.setTimeout(300000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    const manifestUrl = buildModelArtifactUrls(LAUNCH_MODEL).manifest;
    const manifestArtifactHash = LAUNCH_MODEL.executablePack.artifacts.find(artifact => artifact.role === 'manifest').hash;
    let corruptionEvidence = null;
    try {
      await nodes.providerContext.route(manifestUrl, async (route) => {
        const upstream = await route.fetch();
        const originalText = await upstream.text();
        const corruptedManifest = {
          ...JSON.parse(originalText),
          manifestHash: manifestArtifactHash,
          corruptionProbe: 'uncommitted_manifest_mutation'
        };
        const corruptedText = JSON.stringify(corruptedManifest);
        corruptionEvidence = {
          manifestUrl,
          configuredManifestHash: manifestArtifactHash,
          selfDeclaredManifestHash: corruptedManifest.manifestHash,
          originalTextHash: `sha256:${createHash('sha256').update(originalText).digest('hex')}`,
          corruptedTextHash: `sha256:${createHash('sha256').update(corruptedText).digest('hex')}`
        };
        await route.fulfill({
          response: upstream,
          body: corruptedText,
          headers: {
            ...upstream.headers(),
            'content-type': 'application/json'
          }
        });
      });

      const providerPage = await openPoolPage(
        nodes.providerContext,
        baseURL,
        '/compute',
        roomId,
        'corruption-provider'
      );
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      const toggle = providerPage.locator('#pool-provider-worker-toggle');
      await expect(toggle).toHaveAttribute('data-contribution-action', 'start');
      await toggle.click();
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Starting');
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Could not start', {
        timeout: 30000
      });
      const rejected = await readSnapshot(providerPage, 'pool-provider-result');
      expect(rejected.providerState).toBe('error');
      await expect(providerPage.locator('[data-pool-provider-notice]')).toContainText('Nothing was shared');
      expect(rejected.raw).toContain('Error: This tab could not start');
      expect(rejected.raw).toContain('model manifest hash does not match configured manifestHash');
      expect(rejected.raw).toContain('Code: model_artifact_unavailable');
      expect(rejected.raw).toContain('Artifact: manifest_unavailable');
      await expect(toggle).toHaveAttribute('data-contribution-action', 'start');
      expect(corruptionEvidence).toMatchObject({
        configuredManifestHash: manifestArtifactHash,
        selfDeclaredManifestHash: manifestArtifactHash,
        originalTextHash: manifestArtifactHash
      });
      expect(corruptionEvidence.corruptedTextHash).not.toBe(manifestArtifactHash);
      expect(artifactRequests.some((url) => /shard_\d+\.bin(?:$|[?#])/i.test(url))).toBe(false);
      await testInfo.attach('poolday-actual-corruption-rejection-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_corruption_rejection_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          corruption: corruptionEvidence,
          providerAdvertised: false,
          shardRequested: false,
          rejectionCode: 'model_artifact_unavailable',
          rejectionReason: 'model manifest hash does not match configured manifestHash',
          claimBoundary: 'Actual Chromium strict preflight rejected mutated manifest bytes before model load or provider advertisement. This dirty local probe does not qualify the browser release or establish shard-corruption recovery.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await nodes.close();
    }
  });

  test('recovers a corrupted cached ESM-2 shard before provider advertisement', async ({ browser, baseURL }, testInfo) => {
    test.skip(!STRICT_ARTIFACT_PREFLIGHT, 'Strict artifact preflight is required for the cached-shard recovery probe.');
    test.setTimeout(900000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      const providerPage = await openPoolPage(
        nodes.providerContext,
        baseURL,
        '/compute',
        roomId,
        'cached-shard-recovery-provider'
      );
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      const requesterPage = await openPoolPage(
        nodes.requesterContext,
        baseURL,
        '/ask',
        roomId,
        'cached-shard-recovery-requester'
      );
      await waitForProviderListening(providerPage, artifactRequests);
      const primedProvider = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      expect(primedProvider.runtime?.persistentCache).toMatchObject({ backend: 'opfs', fromCache: false, corruptCacheBytes: 0 });
      expect(primedProvider.runtime?.persistentCache?.fetchedBytes).toBeGreaterThan(0);
      const baseline = await runActualSequence(requesterPage, PUBLIC_PROTEIN_SEQUENCE);

      const toggle = providerPage.locator('#pool-provider-worker-toggle');
      await toggle.click();
      await expect(providerPage.locator('[data-pool-provider-status]')).toHaveText('Idle', {
        timeout: 30000
      });
      const mutation = await corruptCachedModelShard(providerPage, LAUNCH_MODEL);
      expect(mutation.originalHash).toBe(rawSha256(mutation.expectedHash));
      expect(mutation.mutatedHash).not.toBe(mutation.originalHash);
      expect(mutation.bytes).toBeGreaterThan(0);

      let recoveryShardRequests = 0;
      providerPage.on('request', (request) => {
        if (/\/shard_\d+\.bin(?:$|[?#])/i.test(request.url())) recoveryShardRequests += 1;
      });
      await waitForProviderListening(providerPage, artifactRequests);
      const recoveredProvider = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      expect(recoveredProvider.runtime?.persistentCache?.corruptCacheBytes).toBe(mutation.bytes);
      expect(recoveredProvider.runtime?.persistentCache?.cacheBytes).toBeGreaterThan(0);
      expect(recoveredProvider.runtime?.persistentCache).toMatchObject({
        backend: 'opfs',
        fromCache: false
      });
      expect(recoveryShardRequests).toBe(1);

      const recovered = await runActualSequence(requesterPage, PUBLIC_PROTEIN_SEQUENCE);
      expect(recovered.sequenceResultHash).toBe(baseline.sequenceResultHash);
      expect(recovered.receiptHash).not.toBe(baseline.receiptHash);
      expect(recovered.agreement?.accepted).toBe(true);
      expect(recovered.requesterAcceptance?.accepted).toBe(true);
      await testInfo.attach('poolday-actual-cached-shard-recovery-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_cached_shard_recovery_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          mutation,
          cachePreflight: recoveredProvider.runtime?.cachePreflight || null,
          persistentCache: recoveredProvider.runtime?.persistentCache || null,
          recoveryShardRequests,
          baselineOutputHash: baseline.sequenceResultHash,
          recoveredOutputHash: recovered.sequenceResultHash,
          outputRestored: recovered.sequenceResultHash === baseline.sequenceResultHash,
          baselineReceiptHash: baseline.receiptHash,
          recoveredReceiptHash: recovered.receiptHash,
          receiptsDistinct: recovered.receiptHash !== baseline.receiptHash,
          recoveredAgreementAccepted: recovered.agreement?.accepted === true,
          recoveredRequesterAccepted: recovered.requesterAcceptance?.accepted === true,
          claimBoundary: 'Actual Chromium mutated one Capsule-pinned OPFS shard. Acquisition rejected the digest mismatch, fetched that exact artifact again, and restored the same bounded output before advertising recovered work. Doppler independently verified the complete Capsule closure. This dirty local observation is not a clean-release browser qualification check.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await nodes.close();
    }
  });

  test('runs ESM-2 sequence inference between separate provider and requester nodes', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(600000);
    const roomId = roomIdFor(testInfo);
    const nodes = await createInferenceNodeContexts(browser);
    try {
      const providerPage = await openPoolPage(nodes.providerContext, baseURL, '/compute', roomId, 'sequence-provider');
      const artifactRequests = trackModelArtifactRequests(providerPage, SEQUENCE_MODEL);
      await providerPage.locator('#pool-provider-model').selectOption(SEQUENCE_MODEL.modelId);
      await expect(providerPage.locator('#pool-provider-model')).toHaveValue(SEQUENCE_MODEL.modelId);
      const requesterPage = await openPoolPage(nodes.requesterContext, baseURL, '/', roomId, 'sequence-requester');
      await waitForProviderListening(providerPage, artifactRequests);
      await expectPinnedArtifactOrigin(artifactRequests, SEQUENCE_MODEL, providerPage.url());
      const provider = (await readSnapshot(providerPage, 'pool-provider-result')).parsed;
      await requesterPage.bringToFront();
      await requesterPage.locator('[data-pool-lane="sequence"]').click();
      await expect(requesterPage.locator('#pool-home-request-model')).toHaveValue(SEQUENCE_MODEL.modelId);
      await requesterPage.locator('#pool-home-ask-prompt').fill(PUBLIC_PROTEIN_SEQUENCE);
      await requesterPage.locator('#pool-home-sequence-public').check();
      await requesterPage.locator('#pool-home-run-submit').click();

      try {
        await waitForActualResult({
          page: requesterPage,
          resultId: 'pool-home-run-result',
          isComplete: (parsed) => (
            parsed.transport === 'webrtc_peer_room'
            && Boolean(parsed.sequenceResultHash)
          )
        });
      } catch (error) {
        const providerSnapshot = await readSnapshot(providerPage, 'pool-provider-result');
        const requesterSnapshot = await readSnapshot(requesterPage, 'pool-home-run-result');
        throw new Error(
          `Actual ESM-2 cross-node inference did not complete.\n`
          + `provider=${stringifySnapshot(providerSnapshot)}\n`
          + `requester=${stringifySnapshot(requesterSnapshot)}\n`
          + error.message
        );
      }

      const result = (await readSnapshot(requesterPage, 'pool-home-run-result')).parsed;
      expect(result.transport).toBe('webrtc_peer_room');
      expectForcedTurnTransport(result);
      expect(result.outputKind).toBe('sequence.embedding.v1');
      expect(result.sequenceResultHash).toMatch(/^sha256:/);
      expect(result.embeddingDimensions).toBeGreaterThan(0);
      expect(result.receiptRecord?.receipt?.sequence?.sequenceLength).toBe(22);
      expect(JSON.stringify(result.receiptRecord?.receipt || {})).not.toContain(PUBLIC_PROTEIN_SEQUENCE);
      expect(result.assignment?.providerId).toBe(provider.advert?.body?.providerId);
      expect(result.requesterAcceptance?.requesterId).not.toBe(result.assignment?.providerId);
      expect(result.requesterAcceptance?.accepted).toBe(true);
      expect(result.requesterAcceptance?.requesterSignature).toBeTruthy();
      expect(result.researchSubmissionHash).toBeUndefined();
      expect(result.researchResultHash).toBeUndefined();
      await attachRelayReceipt(testInfo, 'protein', roomId, result);
    } finally {
      await nodes.close();
    }
  });

  test('queues two public protein sequences through one loaded provider', async ({ browser, baseURL }, testInfo) => {
    const roomId = roomIdFor(testInfo);
    const context = await browser.newContext();
    await installActualRuntimeConfig(context);
    try {
      const providerPage = await openPoolPage(context, baseURL, '/compute', roomId, 'provider');
      const artifactRequests = trackModelArtifactRequests(providerPage, LAUNCH_MODEL);
      await expect(providerPage.locator('#pool-provider-model')).toHaveValue(LAUNCH_MODEL.modelId);
      const firstRunPage = await openPoolPage(context, baseURL, '/ask', roomId, 'requester-one');
      const secondRunPage = await openPoolPage(context, baseURL, '/ask', roomId, 'requester-two');
      await waitForProviderListening(providerPage, artifactRequests);
      const [first, second] = await Promise.all([
        runActualSequence(firstRunPage, PUBLIC_PROTEIN_SEQUENCE),
        runActualSequence(secondRunPage, SECOND_PUBLIC_PROTEIN_SEQUENCE)
      ]);

      for (const result of [first, second]) {
        expect(result.transport).toBe('webrtc_peer_room');
        expect(result.outputKind).toBe('sequence.embedding.v1');
        expect(result.sequenceResultHash).toMatch(/^sha256:/);
        expect(result.embeddingDimensions).toBeGreaterThan(0);
        expect(result.receiptHash).toMatch(/^sha256:/);
        expect(result.receiptRecord?.receipt?.model?.id || result.receiptRecord?.receipt?.model?.modelId).toBe(LAUNCH_MODEL.modelId);
        expect(result.receiptPayloads).toHaveLength(1);
        expect(result.agreement.accepted).toBe(true);
        expect(result.researchSubmissionHash).toBeUndefined();
        expect(result.researchResultHash).toBeUndefined();
      }
      expect(first.assignment.providerId).toBe(second.assignment.providerId);
      expect(first.receiptHash).not.toBe(second.receiptHash);
      await testInfo.attach('poolday-actual-queue-continuity-observation.json', {
        body: Buffer.from(JSON.stringify({
          schema: 'poolday.actual_browser_queue_continuity_observation/v1',
          status: 'observed',
          qualificationEligible: false,
          release: browserQualificationReleaseIdentity(),
          roomId,
          modelId: LAUNCH_MODEL.modelId,
          modelHash: LAUNCH_MODEL.modelHash,
          manifestHash: LAUNCH_MODEL.manifestHash,
          providerId: first.assignment.providerId,
          assignmentIds: [first.assignment.assignmentId, second.assignment.assignmentId],
          receiptHashes: [first.receiptHash, second.receiptHash],
          accepted: [first.agreement.accepted, second.agreement.accepted],
          claimBoundary: 'One loaded same-operator browser provider serialized two assignments and returned distinct accepted receipts. This is transport continuity evidence, not independent reproduction or browser qualification.'
        }, null, 2)),
        contentType: 'application/json'
      });
    } finally {
      await context.close().catch(() => null);
    }
  });

  test('loads two independent ESM-2 provider tabs and settles a real ring quorum', async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(1200000);
    test.skip(
      process.env.REPLOID_E2E_ACTUAL_MULTI_PROVIDER !== '1',
      'Set REPLOID_E2E_ACTUAL_MULTI_PROVIDER=1 to load independent Doppler runtimes in two provider tabs.'
    );
    const roomId = roomIdFor(testInfo);
    const nodes = await createMultiProviderNodeContexts(browser, 2);
    try {
      const firstProviderPage = await openPoolPage(nodes.providerContexts[0], baseURL, '/compute', roomId, 'provider-one');
      const secondProviderPage = await openPoolPage(nodes.providerContexts[1], baseURL, '/compute', roomId, 'provider-two');
      const firstArtifactRequests = trackModelArtifactRequests(firstProviderPage, LAUNCH_MODEL);
      const secondArtifactRequests = trackModelArtifactRequests(secondProviderPage, LAUNCH_MODEL);
      await waitForProviderListening(firstProviderPage, firstArtifactRequests);
      await waitForProviderListening(secondProviderPage, secondArtifactRequests);

      const firstProvider = (await readSnapshot(firstProviderPage, 'pool-provider-result')).parsed;
      const secondProvider = (await readSnapshot(secondProviderPage, 'pool-provider-result')).parsed;
      expect(firstProvider.identity?.roleId).toMatch(/^provider_/);
      expect(secondProvider.identity?.roleId).toMatch(/^provider_/);
      expect(secondProvider.identity?.roleId).not.toBe(firstProvider.identity?.roleId);

      const runPage = await openPoolPage(nodes.requesterContext, baseURL, '/room-1', roomId, 'ring-requester');
      const publicationResponses = [];
      runPage.on('response', (response) => {
        if (new URL(response.url()).pathname !== '/pool/research/records'
          || response.request().method() !== 'POST') return;
        publicationResponses.push(response.text().then((text) => {
          let body;
          try { body = JSON.parse(text); } catch { body = { error: text.slice(0, 1000) }; }
          return { status: response.status(), recordHash: body.record?.recordHash || null,
            error: body.error || null, reasons: body.reasons || null };
        }));
      });
      const result = await runActualSequence(
        runPage,
        PUBLIC_PROTEIN_SEQUENCE,
        'ring_quorum_receipt'
      );

      expect(result.transport).toBe('webrtc_peer_room');
      expectForcedTurnTransport(result);
      expect(result.outputKind).toBe('sequence.embedding.v1');
      expect(result.sequenceResultHash).toMatch(/^sha256:/);
      expect(result.agreement?.accepted).toBe(true);
      expect(result.assignments).toHaveLength(2);
      expect(result.receiptPayloads).toHaveLength(2);
      expect(new Set(result.assignments.map((assignment) => assignment.providerId)).size).toBe(2);
      expect(result.receiptHashes?.length || 0).toBeGreaterThanOrEqual(
        result.agreement?.requiredAgreement || 2
      );
      expect(new Set(result.receiptHashes || []).size).toBe(2);
      expect(new Set(result.receiptPayloads.map((payload) => (
        payload?.body?.receipt?.providerId
        || payload?.body?.receipt?.provider?.providerId
        || payload?.body?.providerId
      ))).size).toBe(2);
      expect(result.requesterAcceptance?.accepted).toBe(true);
      expect(result.researchSubmissionHash).toMatch(/^sha256:/);
      expect(result.researchResultHash).toMatch(/^sha256:/);
      expect(result.embeddingPublicationConsent).toBe(true);
      if (RELAY_MODE === 'server') {
        const publications = await Promise.all(publicationResponses);
        await testInfo.attach('poolday-research-publication.json', {
          body: Buffer.from(JSON.stringify(publications, null, 2)), contentType: 'application/json'
        });
        expect(result.researchPublication, JSON.stringify(publications)).toBe('coordinator_synced');
        const published = await runPage.request.get(new URL(
          `/pool/research/records/${encodeURIComponent(result.researchResultHash)}`,
          runPage.url()
        ).toString());
        expect(published.ok()).toBe(true);
        expect((await published.json()).record?.recordHash).toBe(result.researchResultHash);
      }
      await attachRelayReceipt(testInfo, 'protein-ring-2', roomId, result);
    } finally {
      await nodes.close();
    }
  });
});

  });
