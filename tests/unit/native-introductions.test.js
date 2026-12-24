// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createIntroductionContactStore, openIntroductionEndpoint, readNativeIntroductions } from '../../server/native-introductions.js';
import { createWebSocketIntroductionRoute } from '../../packages/reploid/src/transport/index.js';
import { createContact } from '../../packages/reploid/src/transport/introduction-records.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import policy from '../../packages/reploid/src/transport/introduction-policy.json' with { type: 'json' };

const id = letter => 'peer:' + letter.repeat(24);
let directory, closers;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'reploid-introductions-')); closers = []; });
afterEach(async () => { await Promise.all(closers.map(close => close())); await rm(directory, { recursive: true, force: true }); });
const person = async (roomId = 'room') => { const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
  return { id: identity.peerId, contact: (await createContact({ identity, peerId: 'p', roomId, sequence: 1, policy })).record }; };

async function endpoint() {
  const host = await person(), named = await person(), stranger = await person();
  const introductions = { currentContact: vi.fn(async () => host.contact),
    receive: vi.fn(async (_via, _type, envelope, reply) => { reply({ record: 'answer to ' + envelope.record.n, forwarded: false }); }) };
  const state = { introductions }, errors = [];
  const server = await openIntroductionEndpoint({ listen: { host: '127.0.0.1', port: 0, participants: [named.id] },
    getIntroductions: () => state.introductions, onError: error => errors.push(error.message) });
  closers.push(() => server.close());
  const enter = async (contact, received = []) => createWebSocketIntroductionRoute({ id: 'a', url: 'ws://127.0.0.1:' + server.port,
    expectedParticipantId: host.id, WebSocket }).open({ contact, signal: AbortSignal.timeout(5000), receive: async value => { received.push(value); } });
  return { introductions, state, errors, enter, host, named, stranger };
}

it('answers a named participant with its current contact and carries only that participant\'s records', async () => {
  const f = await endpoint(), received = [], session = await f.enter(f.named.contact, received);
  expect(session.contact).toEqual(f.host.contact);
  session.publish({ record: { n: 1, body: { participantId: f.named.id } }, forwarded: false });
  session.publish({ record: { n: 2, body: { participantId: f.named.id } }, forwarded: false });
  await vi.waitFor(() => expect(received.map(row => row.record)).toEqual(['answer to 1', 'answer to 2']));
  session.publish({ record: { n: 3, body: { participantId: f.stranger.id } }, forwarded: false });
  await vi.waitFor(() => expect(f.errors).toEqual(['Unexpected introduction record']));
  expect(f.introductions.receive).toHaveBeenCalledTimes(2);
});

it('tells a stranger nothing, asks nobody to forward, and refuses everyone once closed', async () => {
  const f = await endpoint();
  await expect(f.enter(f.stranger.contact)).rejects.toThrow('closed');
  expect(f.introductions.currentContact).not.toHaveBeenCalled();
  // Giving a named participant's ID is not enough: its contact must be signed by it, for this room.
  const forged = structuredClone(f.stranger.contact); forged.body.participantId = f.named.id;
  await expect(f.enter(forged)).rejects.toThrow('closed');
  const session = await f.enter(f.named.contact);
  session.publish({ record: { body: { participantId: f.named.id } }, forwarded: true });
  await vi.waitFor(() => expect(f.errors).toContain('Unexpected introduction record'));
  f.state.introductions = null;
  await expect(f.enter(f.named.contact)).rejects.toThrow('closed');
  expect(f.introductions.receive).not.toHaveBeenCalled();
});

it('reads one file, and refuses an open listener, an unnamed route or an unprotected address', async () => {
  const file = path.join(directory, 'introductions.json'), read = async value => { await writeFile(file, JSON.stringify(value)); return readNativeIntroductions(file); };
  const listen = { host: '127.0.0.1', port: 1, participants: [id('b')] }, route = { id: 'desk', url: 'wss://desk.example', participantId: id('a') };
  const parsed = await read({ listen, routes: [route] });
  expect(parsed.listen).toEqual(listen); expect(parsed.routes.map(row => row.id)).toEqual(['desk']);
  for (const [value, reason] of [[{}, '"listen", "routes"'], [{ listen: { ...listen, participants: [] } }, 'participant IDs'], [{ listen: { ...listen, open: true } }, 'participant IDs'], [{ listen: { ...listen, host: '0.0.0.0' } }, 'loopback'],
    [{ routes: [{ ...route, participantId: undefined }] }, 'participantId'], [{ routes: [route, route] }, 'its own id'], [{ routes: [{ ...route, url: 'ws://desk.example' }] }, 'WSS']]) {
    await expect(read(value)).rejects.toThrow(reason);
  }
});

it('keeps contacts privately and treats a damaged file as empty', async () => {
  const file = path.join(directory, 'contacts.json'), store = createIntroductionContactStore(file);
  expect(await store.load()).toEqual([]);
  await store.save([{ routeId: 'a', contact: (await person()).contact }]);
  expect(await store.load()).toHaveLength(1); expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readFile(file, 'utf8')).not.toContain('private');
  await writeFile(file, '{'); expect(await store.load()).toEqual([]);
});
