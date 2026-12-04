import { chromium, test, expect } from "@playwright/test";
import express from "express";
import path from "node:path";
import { verifyReceipt } from "../../../packages/reploid/src/artifacts/receipt.js";
import { verifyLocalMeshWeights } from "../public-mesh-local-weights.js";

export function register() {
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
}
