import { once } from "node:events";
import { test, expect } from "@playwright/test";
import express from "express";
import { WebSocketServer } from "ws";
import policy from "../../../shared/config/swarm-bootstrap.json" with { type: 'json' };
import limits from "../../../packages/reploid/src/transport/introduction-policy.json" with { type: 'json' };

export function register() {
  test.describe("product-bootstrap-recovery", () => {


async function gate(page, name, origin) {
  await page.goto(origin);
  const contact = await page.evaluate(async name => {
    const mesh = await import('/tests/fixtures/public-mesh-failover-peer.js');
    window.mesh = mesh;
    return mesh.start(name, '', null);
  }, name);
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: limits.maxMessageBytes });
  await once(server, 'listening');
  let socket = null, requester = null, admissions = 0;
  await page.exposeFunction('deliverInvitation', envelope => {
    if (envelope.record.body.to !== requester) throw new Error('Bootstrap reply recipient changed');
    socket.send(JSON.stringify({ type: 'signal', envelope }));
    return true;
  });
  server.on('connection', client => {
    client.on('message', async data => {
      try {
        const message = JSON.parse(data);
        if (message.type === 'contact' && !socket && message.contact?.body?.roomId === policy.publicRoomId) {
          socket = client; requester = message.contact.body.peerId; admissions++;
          client.send(JSON.stringify({ type: 'contact', contact }));
        } else if (client === socket && message.type === 'signal' && message.envelope?.record.body.from === requester
          && message.envelope.record.body.to === name) {
          await page.evaluate(envelope => window.mesh.receive(envelope), message.envelope);
        } else { client.close(1008); }
      } catch { client.close(1008); }
    });
    client.on('close', () => { if (socket === client) { requester = null; socket = null; } });
  });
  return { entry: { id: name, url: 'ws://127.0.0.1:' + server.address().port, expectedParticipantId: contact.body.participantId },
    admissions: () => admissions, async close() {
      for (const client of server.clients) client.terminate();
      if (server.address()) await new Promise(resolve => server.close(resolve));
      await page.context().close();
    } };
}

test('a Poolday requester automatically reacquires a signed introduction after losing its only peer', async ({ browser }) => {
  test.setTimeout(125000);
  let routes = [];
  const app = express();
  app.get('/', (_req, res) => res.send('<!doctype html><title>Poolday bootstrap test</title>'));
  app.get('/shared/config/swarm-bootstrap.json', (_req, res) => res.json({ ...policy, introductionRoutes: routes,
    signalingUrl: 'ws://127.0.0.1:1/swarm', rtcConfigUrl: 'http://127.0.0.1:1/rtc-config' }));
  app.use('/shared/vendor/reploid', express.static('packages/reploid/src'));
  app.use('/vendor/doppler', express.static('shared/vendor/doppler'));
  for (const root of ['shared', 'apps/poolday', 'tests/fixtures']) app.use('/' + root, express.static(root));
  const host = app.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const origin = 'http://127.0.0.1:' + host.address().port;
  const gates = [];
  const requester = await browser.newContext();
  try {
    for (const name of ['laptop', 'alternate']) {
      const context = await browser.newContext();
      gates.push(await gate(await context.newPage(), name, origin));
    }
    routes = gates.map(item => item.entry);
    const page = await requester.newPage();
    await page.goto(origin);
    await page.evaluate(async () => {
      window.REPLOID_POOL_RTC_CONFIG = { iceServers: [] };
      const { createProductSession } = await import('/apps/poolday/host/product-session.js');
      window.product = await createProductSession({ storage: localStorage });
    });
    const peers = () => page.evaluate(() => window.product.swarm.getTrainingPeers().map(peer => peer.id));
    await expect.poll(peers, { timeout: 15000 }).toEqual(['laptop']);
    expect(gates[1].admissions()).toBe(0);
    await gates[0].close();
    await expect.poll(peers, { timeout: 90000, intervals: [100] }).toEqual([]);
    await expect.poll(peers, { timeout: 15000 }).toEqual(['alternate']);
    expect(gates[1].admissions()).toBe(1);
    await page.evaluate(() => window.product.close());
  } finally {
    await requester.close();
    await Promise.all(gates.map(item => item.close()));
    host.closeAllConnections();
    await new Promise(resolve => host.close(resolve));
  }
});

  });
}
