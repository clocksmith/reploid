// @vitest-environment node
// What a paired provider and requester refuse before anything is sent (server/jobs/paired-computers.js). The jobs
// themselves run between processes in tests/integration/paired-jobs-cli.test.js.
import { afterEach, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import wrtc from '@roamhq/wrtc';
import { contactLink, openPairedJobs, openPairedProvider, parseContactLink } from '../../server/jobs/paired-computers.js';
import { createProviderConnector } from '../../server/jobs/operation-connect.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { PACK_CANCEL_SCHEMA, packPeerModel, signPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { PACK_JOB_POLICY } from '../../shared/pool/peer-pack-job-policy.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { operationFixture, packPeerIdentity } from '../fixtures/peer-pack-operation.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const providerId = 'sha256:' + 'a'.repeat(64);

describe('pairing links', () => {
  it('carry a contact there and back, over IPv4, IPv6 and a name', () => {
    for (const relayBaseUrl of ['http://192.0.2.7:8791/pool', 'http://[2001:db8::7]:8791/pool', 'https://box.example/pool']) {
      const contact = { providerId, relayBaseUrl, roomId: 'paired-1' };
      expect(parseContactLink(contactLink(contact))).toEqual(contact);
    }
  });
  it('are refused when any part is missing or added', () => {
    const good = contactLink({ providerId, relayBaseUrl: 'http://192.0.2.7:8791/pool', roomId: 'r' });
    for (const bad of [undefined, '', 'r', good.split('#')[0], good.replace('#sha256:', '#'), good.replace('http:', 'file:'), good.replace('/r#', '/r/messages#'),
      good.replace('/r#', '/#'), good.replace('/r#', '/r?x=1#'), good.replace('//', '//user:secret@')]) {
      expect(() => parseContactLink(bad), String(bad)).toThrow('Expected the link');
    }
  });
});

it('a provider names who it answers and one address they can reach, before it creates any state', async () => {
  const directory = path.join(os.tmpdir(), `reploid-paired-none-${crypto.randomUUID()}`);
  const open = options => openPairedProvider({ directory, requesters: [providerId], ...options });
  for (const requesters of [[], ['*'], [providerId, 'peer:1']]) await expect(open({ requesters })).rejects.toThrow('requester id');
  for (const host of ['0.0.0.0', '::', '', '0', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0']) await expect(open({ host })).rejects.toThrow('not every address');
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});

describe('a running provider', () => {
  const closers = [];
  afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
  const until = async (check, label) => {
    for (let i = 0; i < 1000; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
    throw new Error(`${label} did not settle`);
  };

  /** A provider that answers `jobs` and `member`, and `connect(identity)` to it as anyone who knows its link can try. */
  async function setup() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-paired-'));
    closers.push(() => fs.rm(root, { recursive: true, force: true }));
    const registry = createPackOperationRegistry(), f = await operationFixture('generate', registry), refused = [];
    const RTCPeerConnectionImpl = wrtc.RTCPeerConnection, member = await packPeerIdentity();
    const jobs = await openPairedJobs({ directory: path.join(root, 'asking'), models: [f.model], registry, RTCPeerConnectionImpl });
    closers.push(() => jobs.close());
    const provider = await openPairedProvider({ directory: path.join(root, 'providing'), model: f.model, executor: f.executor, registry,
      requesters: [jobs.requesterId, member.keyId], RTCPeerConnectionImpl, onError: error => refused.push(error.message) });
    closers.push(() => provider.close());
    const contact = await jobs.pair(provider.link);
    const connect = async (identity, signal) => {
      const open = createProviderConnector({ identity, contacts: { get: () => contact }, rtcConfig: { iceServers: [] }, RTCPeerConnectionImpl });
      const advert = await open.currentAdvert({ providerId: contact.providerId });
      return open({ providerId: contact.providerId, signal, assignment: { assignmentId: crypto.randomUUID(), requesterId: identity.keyId,
        providerId: contact.providerId, providerAdvertHash: advert.messageHash, model: packPeerModel(f.model), expiresAt: new Date(Date.now() + 60000).toISOString() } });
    };
    return { f, jobs, provider, contact, member, connect, refused, root };
  }

  it('gives a requester that was not named no connection, no record and no place from one that was', async () => {
    const { f, jobs, provider, contact, connect, refused } = await setup();
    const given = new AbortController();
    const asking = connect(await packPeerIdentity(), given.signal).then(() => 'connected', error => error.message);
    await until(() => refused.length, 'refusal');
    expect(refused).toEqual(['Operation room: requester not admitted']);
    expect(provider.getState()).toMatchObject({ connections: 0, execution: { attempts: 0 } });

    const { jobId } = await jobs.submit('caller', { requestId: 'r1', providerId: contact.providerId, model: f.model, input: f.input, options: f.options });
    await until(async () => (await jobs.jobs.read('caller', { jobId })).state === 'completed', 'the named requester\'s job');
    expect(provider.getState().execution.attempts).toBe(1);
    given.abort(new Error('still not connected'));
    expect(await asking).toBe('still not connected');
  }, 30000);

  it('takes from a connection only what its own requester signed', async () => {
    const { provider, contact, member, connect, root } = await setup();
    const connection = await connect(member);
    closers.push(() => connection.close());
    const cancellation = (identity, jobId) => signPackPeerMessage({ identity, policy: PACK_JOB_POLICY, type: PEER_MESSAGE_TYPES.HEARTBEAT,
      recipient: contact.providerId, expiresAt: Date.now() + 60000,
      body: { schema: PACK_CANCEL_SCHEMA, jobHash: `sha256:${'b'.repeat(64)}`, jobId, attemptId: 'attempt' } });
    await connection.bus.send(await cancellation(await packPeerIdentity(), 'of-a-stranger'));
    // Sent after it on the same ordered channel: once this one is kept, the other was dropped.
    await connection.bus.send(await cancellation(member, 'its-own'));
    const kept = async () => {
      const journal = path.join(root, 'providing', 'journal'), file = (await fs.readdir(journal).catch(() => [])).find(name => name.endsWith('.sqlite'));
      if (!file) return [];
      const db = new DatabaseSync(path.join(journal, file), { readOnly: true });
      try { return db.prepare("SELECT key FROM records WHERE store = 'attempts'").all().map(row => row.key); } catch { return []; } finally { db.close(); }
    };
    await until(async () => (await kept()).length > 0, 'the requester\'s own cancellation');
    await new Promise(resolve => setTimeout(resolve, 100));
    const keys = await kept();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain('its-own');
    // It names a job this provider never saw, so it takes none of the room kept for jobs.
    expect(provider.getState().execution.attempts).toBe(0);
  }, 30000);
});
