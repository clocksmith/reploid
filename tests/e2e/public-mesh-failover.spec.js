import { test, expect } from '@playwright/test';
import express from 'express';
import path from 'node:path';

const prompt = 'Mesh disclosure canary: what is two plus two?';
const getState = page => page.evaluate(() => window.peer.state());
let server, origin;
test.beforeAll(async () => {
  const app = express();
  app.get('/', (_request, response) => response.send('<!doctype html><title>Public mesh failover</title>'));
  app.get('/tests/fixtures/public-mesh-failover-peer.js', (_request, response) =>
    response.sendFile(path.resolve('tests/fixtures/public-mesh-failover-peer.js')));
  // Serve the same library sources the release build copies into the vendor tree.
  app.use('/shared/vendor/reploid', express.static('packages/reploid/src'));
  for (const root of ['shared', 'apps/poolday']) app.use('/' + root, express.static(root));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));

for (const alternate of [false, true]) {
  test(alternate ? 'a surviving public contact introduces a workstation after the first laptop sleeps'
    : 'losing the only bridge leaves the public model unavailable', async ({ browser }, info) => {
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
        const context = contexts[id] = await browser.newContext();
        await context.route('**/*', route => {
          if (new URL(route.request().url()).origin === origin) return route.continue();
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
          return window.peer.start(args.id, args.prompt);
        }, { id, prompt });
      }
      await pair('workstation', 'laptop');
      if (alternate) await pair('workstation', 'alternate');
      await pages.workstation.evaluate(() => window.peer.offer());
      await pair('phone', 'laptop');
      const first = await pages.phone.evaluate(() => window.peer.lookup());
      expect(first.candidates).toContainEqual(expect.objectContaining({
        peerId: 'workstation', participantId: contacts.workstation.body.participantId }));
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
        expect(await pages.phone.evaluate(() => window.peer.discover())).toBe(true);
        expect(denied.error).toMatch(/denied|authoriz|approval/i);
        expect((await getState(pages.workstation)).disclosures).toEqual([]);
        const result = await ask(true);
        expect(result).toMatchObject({ peer: 'workstation', text: '4', previews: [{ peer: 'workstation', identity: participantId }] });
        expect(result.stages).toContain('approved');
        expect(result.stages).toContain('completed');
        snapshots.after = await snapshot();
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
      for (const state of Object.values(snapshots.after)) expect(state.peak).toBeLessThanOrEqual(2);
      expect(unexpected).toEqual([]);
    } finally {
      snapshots.final = await snapshot().catch(() => ({}));
      await info.attach('public-mesh-topology-and-disclosures', { contentType: 'application/json', body: JSON.stringify({
        hostScope: 'one host, isolated browser contexts', transport: 'real WebRTC', executor: 'scripted, no model inference',
        alternate, unexpected, snapshots
      }, null, 2) });
      await Promise.all(Object.values(contexts).map(context => context.close()));
    }
  });
}
