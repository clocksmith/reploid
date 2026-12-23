// @vitest-environment node
// What each side of a direct connection between paired computers refuses (server/jobs/direct-messages.js), and that it
// refuses before a WebRTC connection exists: every connection either side creates is counted. The working path, between
// processes, is in tests/integration/paired-jobs-cli.test.js and paired-no-room.test.js.
import net from 'node:net';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { createPairedConnector, openDirectChannel } from '../../server/jobs/direct-connect.js';
import { signAdvertRequest, signAnswer, signConnectRequest } from '../../server/jobs/direct-messages.js';
import { createDirectProvider } from '../../server/jobs/direct-provider.js';
import { serveQuestions } from '../../server/jobs/signed-http.js';
import { createPackPeerConnection, packPeerModel, signPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { createSignedPeerMessage, PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { operationCapabilities, operationFixture, packPeerIdentity } from '../fixtures/peer-pack-operation.js';

const RTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
const closers = [];
/** Native WebRTC that counts its connections and the descriptions they took from the other side. */
const counted = () => {
  const count = { connections: 0, described: 0 };
  return { count, RTCPeerConnectionImpl: class extends RTC {
    constructor(...args) { super(...args); count.connections += 1; }
    setRemoteDescription(...args) { count.described += 1; return super.setRemoteDescription(...args); }
  } };
};
/** A whole offer of this computer's own, as a requester makes one; its connection never opens. */
const wholeOffer = () => new Promise((resolve, reject) => {
  const channel = openDirectChannel({ RTCPeerConnectionImpl: RTC, exchange: offer => { resolve(offer); return new Promise(() => {}); } });
  closers.push(() => channel.close());
  channel.open().catch(reject);
});
let f, asker, stranger, other, offer;
beforeAll(async () => {
  f = await operationFixture('generate');
  [asker, stranger, other] = await Promise.all([packPeerIdentity(), packPeerIdentity(), packPeerIdentity()]);
});
beforeEach(async () => { offer = await wholeOffer(); });
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

describe('a provider that answers one named computer', () => {
  let identity, provider, count, running;
  const start = async (port = 0) => {
    const { count: made, RTCPeerConnectionImpl } = counted();
    count = made;
    provider = createDirectProvider({ host: '127.0.0.1', port, identity, models: [f.model], executor: { ...f.executor, getState: () => ({ ...f.executor.getState(), active: running }) }, journal: { close() {} }, RTCPeerConnectionImpl,
      observeCapabilities: () => operationCapabilities(f.model), authorize: () => true, admitRequester: id => id === asker.keyId });
    await provider.start();
  };
  beforeEach(async () => { running = false; identity = await packPeerIdentity(); await start(); closers.push(() => provider.close()); });

  const post = async (message, headers = { 'Content-Type': 'application/json' }, address = provider.address) => {
    const response = await fetch(address, { method: 'POST', headers, body: typeof message === 'string' ? message : JSON.stringify(message) });
    return { status: response.status, body: await response.json() };
  };
  const advertHash = async () => (await post(await signAdvertRequest(asker, identity.keyId))).body.messageHash;
  const connect = async ({ from = asker, to = identity.keyId, assignmentId = 'job-1', ...more } = {}) =>
    signConnectRequest(from, to, { assignmentId, offer, ...more, advertHash: more.advertHash ?? await advertHash() });
  /** The same request signed by the asker with other times or another body. */
  const signed = async ({ body = {}, ...times }) => createSignedPeerMessage({ type: PEER_MESSAGE_TYPES.HEARTBEAT, fromPeerId: asker.keyId, toPeerId: identity.keyId,
    publicKey: asker.publicKey, privateKey: asker.privateKey, body: { ...(await connect()).body, ...body }, expiresAt: new Date(Date.now() + 10_000).toISOString(), ...times });
  const at = offset => new Date(Date.now() + offset).toISOString();
  const refused = async (sent, status, about) => {
    const answer = await post(await sent);
    expect([answer.status, answer.body.error]).toEqual([status, expect.stringContaining(about)]);
    expect(count.connections).toBe(0);
    expect(provider.getState()).toMatchObject({ connections: 0, execution: { attempts: 0 } });
  };

  it('refuses everyone else, and whatever the named computer did not sign for it, before it creates a connection', async () => {
    await refused(signAdvertRequest(stranger, identity.keyId), 403, 'does not answer');
    await refused(connect({ from: stranger }), 403, 'does not answer');
    await refused(null, 403, 'does not answer');
    // A stranger that writes the named computer's id into its own message, with its own key or the named one's.
    const theirs = await connect({ from: stranger });
    await refused({ ...theirs, fromPeerId: asker.keyId }, 400, 'identity does not bind');
    await refused({ ...theirs, fromPeerId: asker.keyId, publicKey: asker.publicKey }, 400, 'signature invalid');
    await refused(connect({ to: other.keyId }), 400, 'scope');
    const good = await connect();
    await refused({ ...good, body: { ...good.body, offer: good.body.offer.replace(/(a=fingerprint:sha-256 )(..)/, (_all, label, first) => label + (first === '00' ? '01' : '00')) } }, 400, 'mismatch');
    await refused({ ...good, body: { ...good.body, assignmentId: 'job-2' } }, 400, 'mismatch');
    // A room's connection ticket carries no offer, so it opens nothing here.
    await refused(createPackPeerConnection({ identity: asker, assignment: { assignmentId: 'job-1', requesterId: asker.keyId, providerId: identity.keyId,
      providerAdvertHash: await advertHash(), model: packPeerModel(f.model), expiresAt: at(10_000) } }), 400, 'unknown message');
  });

  it('refuses a request that is too old, lives too long or names an advert it did not give out', async () => {
    const old = await signed({ createdAt: at(-900), expiresAt: at(250) });
    await new Promise(resolve => setTimeout(resolve, 300));
    await refused(old, 400, 'expired');
    await refused(signed({ createdAt: at(60_000), expiresAt: at(70_000) }), 400, 'scope or validity');
    await refused(signed({ expiresAt: at(config.peerJobs.limits.maxJobMs - 1000) }), 400, 'lasts too long');
    await refused(connect({ advertHash: `sha256:${'0'.repeat(64)}` }), 409, 'not a current one');
  });

  it('refuses an offer that is not whole or names an address of another computer, and one it cannot read', async () => {
    const bare = offer.split('\r\n').filter(line => !line.startsWith('a=candidate')).join('\r\n');
    await refused(connect({ offer: bare }), 400, 'addresses of its own computer');
    await refused(connect({ offer: `${offer}a=candidate:1 1 udp 1 192.0.2.9 9 typ srflx raddr 0.0.0.0 rport 0\r\n` }), 400, 'addresses of its own computer');
    await refused(connect({ offer: `${offer}a=candidate:1 1 udp 1 192.0.2.9 9 typ relay raddr 0.0.0.0 rport 0\r\n` }), 400, 'addresses of its own computer');
    await refused(connect({ offer: `${offer}a=candidate:1 1 udp 1 192.0.2.9 9 typ relay raddr 0.0.0.0 rport 0 typ host\r\n` }), 400, 'addresses of its own computer');
    await refused(connect({ offer: offer + 'a=x\r\n'.repeat(20_000) }), 413, 'too large');
    await refused('{', 400, 'not JSON');
    expect((await post(await connect(), { 'Content-Type': 'text/plain' })).status).toBe(415);
    for (const path of ['/pool/peer/rooms/any/messages', '/', '/jobs/']) expect((await post(await connect(), undefined, new URL(path, provider.address))).status).toBe(404);
    expect((await fetch(provider.address)).status).toBe(404);
    expect(count.connections).toBe(0);
  });

  it('gives its advert once for each question, so a copied one makes it sign nothing more', async () => {
    const question = await signAdvertRequest(asker, identity.keyId), both = await Promise.all([post(question), post(question)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 403]);
    // As many copies as would push an advert a connection still names out of the provider's memory.
    const waiting = await connect();
    for (let copy = 0; copy < 70; copy += 1) await refused(question, 403, 'used before');
    expect((await post(waiting)).status).toBe(200);
  });

  it('takes a request once: a repeat is refused, and so is the second of two that arrive together', async () => {
    const request = await connect();
    const both = await Promise.all([post(request), post(request)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 403]);
    expect(count).toEqual({ connections: 1, described: 1 });
    expect(await post(request)).toMatchObject({ status: 403, body: { error: 'this request was used before' } });
    expect(count.connections).toBe(1);
    // Another job waits; the same requester back for this job takes the place of its earlier connection.
    expect(await post(await connect({ assignmentId: 'job-2' }))).toMatchObject({ status: 409 });
    expect(count.connections).toBe(1);
    expect((await post(await connect())).status).toBe(200);
    expect(count.connections).toBe(2);
    expect(provider.getState().connections).toBe(1);
  });

  it('lets a quiet connection give way to another job, but not one whose job runs', async () => {
    expect((await post(await connect())).status).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 4000);
      expect(await post(await connect({ assignmentId: 'job-2' }))).toMatchObject({ status: 409 });
      vi.setSystemTime(Date.now() + 2000);
      const waiting = await connect({ assignmentId: 'job-2' });
      running = true;
      expect(await post(waiting)).toMatchObject({ status: 409, body: { error: 'it is connected for another job' } });
      expect(count.connections).toBe(1);
      running = false;
      expect((await post(await connect({ assignmentId: 'job-2' }))).status).toBe(200);
      expect(count.connections).toBe(2);
      expect(provider.getState().connections).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('keeps no connection for an asker that hung up', async () => {
    const body = JSON.stringify(await connect()), { port } = provider;
    await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.end(`POST /jobs HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, () => socket.destroy()));
      socket.on('close', resolve).on('error', reject);
    });
    await vi.waitFor(async () => expect((await post(await connect({ assignmentId: 'job-2' }))).status).toBe(200), { timeout: 2000, interval: 50 });
  });

  it('gives one address no more than its share of the open connections', async () => {
    const sockets = [], opened = () => new Promise((resolve, reject) => {
      const socket = net.connect(provider.port, '127.0.0.1', () => resolve(socket));
      socket.on('error', reject); sockets.push(socket);
    });
    try {
      for (let held = 0; held < 16; held += 1) await opened();
      const over = await opened();
      await new Promise(resolve => over.on('close', resolve).resume());
      expect(sockets.filter(socket => !socket.destroyed)).toHaveLength(16);
      sockets[0].destroy();
      await vi.waitFor(async () => expect((await post(await signAdvertRequest(asker, identity.keyId))).status).toBe(200), { timeout: 2000 });
    } finally { for (const socket of sockets) socket.destroy(); }
  });

  it('takes no request captured before it restarted, used or not', async () => {
    const [used, unused] = [await connect(), await connect()];
    expect((await post(used)).status).toBe(200);
    const { port } = provider;
    await provider.close();
    await start(port);
    await refused(used, 409, 'not a current one');
    await refused(unused, 409, 'not a current one');
    expect((await post(await connect())).status).toBe(200);
  });
});

describe('a requester', () => {
  /** Connects to an address that answers with what `reply(request, honest)` returns, where another computer may sit. */
  async function connecting(reply) {
    const provider = await packPeerIdentity(), { count, RTCPeerConnectionImpl } = counted();
    const service = await serveQuestions({ host: '127.0.0.1', port: 0, path: '/jobs', async answer(message) {
      if (message.body.schema !== 'reploid.peer.direct-advert/v1') return reply(message, provider);
      return signPackPeerMessage({ identity: provider, type: PEER_MESSAGE_TYPES.PROVIDER_ADVERT, body: {}, expiresAt: Date.now() + 30_000 });
    } });
    closers.push(() => service.close());
    const connect = createPairedConnector({ identity: asker, RTCPeerConnectionImpl, contacts: { get: () => ({ providerId: provider.keyId, address: service.address }) } });
    const asked = Date.now();
    const error = await connect({ providerId: provider.keyId, assignment: { assignmentId: 'job-1' } }).then(() => 'connected', failure => failure.message);
    // It never used what it was answered, and did not ask again.
    expect(count.described).toBe(0);
    expect(Date.now() - asked).toBeLessThan(3000);
    return error;
  }

  it('uses no answer that its provider did not sign for this very request', async () => {
    expect(await connecting(request => signAnswer(stranger, request, offer))).toContain('scope');
    expect(await connecting((request, provider) => signAnswer({ ...stranger, keyId: provider.keyId }, request, offer))).toContain('identity does not bind');
    // The provider's true answer to another offer, as an earlier or a copied one would be.
    expect(await connecting(async (request, provider) => signAnswer(provider, await signConnectRequest(asker, provider.keyId, { ...request.body, offer: await wholeOffer() }), offer)))
      .toContain('the answer is to another request');
    expect(await connecting(async (request, provider) => signAnswer(provider, { ...request, fromPeerId: stranger.keyId }, offer))).toContain('scope');
    expect(await connecting(async (request, provider) => { const answer = await signAnswer(provider, request, offer); return { ...answer, body: { ...answer.body, answer: `${offer}a=x\r\n` } }; })).toContain('mismatch');
    expect(await connecting((request, provider) => signAnswer(provider, request, offer.replaceAll('typ host', 'typ relay')))).toContain('addresses of its own computer');
  });

  it('takes no advert from another key', async () => {
    const provider = await packPeerIdentity();
    const service = await serveQuestions({ host: '127.0.0.1', port: 0, path: '/jobs', answer: () => signPackPeerMessage({ identity: stranger,
      type: PEER_MESSAGE_TYPES.PROVIDER_ADVERT, body: {}, expiresAt: Date.now() + 30_000 }) });
    closers.push(() => service.close());
    const connect = createPairedConnector({ identity: asker, RTCPeerConnectionImpl: RTC, contacts: { get: () => null } });
    await expect(connect.currentAdvert({ providerId: provider.keyId, contact: { providerId: provider.keyId, address: service.address } })).rejects.toThrow('scope');
    await expect(connect.currentAdvert({ providerId: provider.keyId })).rejects.toThrow('No saved contact');
  });
});
