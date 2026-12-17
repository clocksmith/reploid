// @vitest-environment node
// A browser enrolls its own key as a computer on its service-credit account and earns by answering, in one process:
// the real account service and SQLite ledger over HTTP, root-key session proofs as the page sends them, and two
// meshes joined in memory. Provider execution is a function and both people are keys on one machine: this shows
// enrollment, admission and that the ledger pays the browser's account. It does not show a browser tab, WebRTC,
// model inference or two separate people.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { normalizeGenerationSettings } from '../../packages/reploid/src/mesh/generation-settings.js';
import { createFleetRequester } from '../../server/fleet/requester.js';
import { createWholeModelRequester } from '../../server/whole-model-requester.js';
import { createFleetClient } from '../../server/fleet/service.js';
import {
  FLEET_BROWSER_ENROLLMENT_KEY, browserComputerName, enrollBrowserComputer, ensureBrowserComputerIdentity, forgetBrowserEnrollment, isCreditedModel,
  openBrowserFleetProvider, readBrowserEnrollment
} from '../../apps/poolday/host/fleet-browser-computer.js';
import { createFleetAccount } from '../../apps/poolday/host/fleet-account.js';
import { projectFleetAccount } from '../../apps/poolday/host/decisions/computers.js';
import { SELF_SERVE_MODEL, browserAccountCaller, createTestRootIdentity, startSelfServeServer } from '../helpers/self-serve-fleet.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';
import { memoryStorage } from '../helpers/memory-storage.js';

// The ledger's test policy bounds a credited answer at 20 output tokens.
const model = { ...SELF_SERVE_MODEL, provider: 'doppler', generation: { maxTokens: 20 } };
const messages = [{ role: 'user', content: 'Count upward from one.' }];
const answer = tokens => ({ model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'one two three',
  completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 5, generatedTokenCount: tokens, stopReason: 'eos-token' } });

let root, hosted, cleanup;
beforeEach(async () => {
  cleanup = [];
  root = await mkdtemp(path.join(os.tmpdir(), 'fleet-browser-computer-'));
  // A root-key account has no verified sign-in, so the starter credit it may spend is the unverified one.
  hosted = await startSelfServeServer(root, { authMode: 'root-key', unverified: 40 });
});
afterEach(async () => {
  for (const close of cleanup.reverse()) await close();
  await hosted?.close();
  await rm(root, { recursive: true, force: true });
});

const accountCaller = identity => browserAccountCaller(hosted.origin, identity);

/** One person's browser profile: an account, and this browser enrolled on it as a computer. */
async function browserProfile(name) {
  const storage = memoryStorage(), accountIdentity = await createTestRootIdentity(), call = accountCaller(accountIdentity);
  await call('POST', '/v1/fleet/account', {});
  const computerIdentity = await ensureBrowserComputerIdentity({ storage });
  const enrollment = await enrollBrowserComputer({ call, accountIdentity, computerIdentity, name, storage });
  // The test service publishes a placeholder address; the page would be given the real one.
  const reachable = { ...enrollment, network: { ...enrollment.network, serviceUrl: hosted.fleetUrl } };
  return { storage, accountIdentity, call, computerIdentity, enrollment: reachable };
}

it('a browser enrolls its own key through the pairing routes and keeps what it needs to serve', async () => {
  const alice = await browserProfile('Alice’s browser');

  expect(alice.enrollment).toMatchObject({ participantId: alice.computerIdentity.peerId, accountKeyId: alice.accountIdentity.keyId,
    network: { roomId: 'reploid-swarm-fleet-test', signalingUrl: 'wss://signal.example/ws' }, maxOutputTokens: 20,
    models: [{ id: model.id, identity: model.identity }] });
  expect(alice.enrollment.network.roomToken.length).toBeGreaterThanOrEqual(32);
  // What the account lists is this browser's key, under the name the browser gave.
  const account = await alice.call('GET', '/v1/fleet/account');
  expect(account.computers.filter(row => row.revokedAt === undefined).map(row => row.participantId)).toEqual([alice.computerIdentity.peerId]);
  expect(account.openPairings ?? []).toEqual([]);
  // A reload reads the same enrollment and the same key; an unreadable record reads as not enrolled.
  expect(readBrowserEnrollment(alice.storage).participantId).toBe(alice.computerIdentity.peerId);
  expect((await ensureBrowserComputerIdentity({ storage: alice.storage })).peerId).toBe(alice.computerIdentity.peerId);
  alice.storage.setItem(FLEET_BROWSER_ENROLLMENT_KEY, '{"schema":"reploid.fleet-browser-computer/v1"');
  expect(readBrowserEnrollment(alice.storage)).toBeNull();
  forgetBrowserEnrollment(alice.storage);
  expect(alice.storage.getItem(FLEET_BROWSER_ENROLLMENT_KEY)).toBeNull();
});

it('a failed enrollment cancels its own code and saves nothing, and a key already on an account is refused', async () => {
  const storage = memoryStorage(), accountIdentity = await createTestRootIdentity(), real = accountCaller(accountIdentity);
  await real('POST', '/v1/fleet/account', {});
  const computerIdentity = await ensureBrowserComputerIdentity({ storage });
  let pairingId = null;
  // The service reports another key's fingerprint for the claim: the browser must not confirm it.
  const lying = async (method, route, body, options) => {
    const value = await real(method, route, body, options);
    if (route === '/v1/fleet/pairings') pairingId = value.id;
    return route === '/v1/fleet/join' ? { ...value, fingerprint: 'AAAA-AAAA' } : value;
  };
  await expect(enrollBrowserComputer({ call: lying, accountIdentity, computerIdentity, storage })).rejects.toMatchObject({ code: 'fingerprint_mismatch' });
  expect(readBrowserEnrollment(storage)).toBeNull();
  expect((await real('GET', `/v1/fleet/pairings/${pairingId}`)).state).toBe('cancelled');
  expect((await real('GET', '/v1/fleet/account')).computers).toEqual([]);

  // Enrolled once, the same key cannot be put on a second account.
  await enrollBrowserComputer({ call: real, accountIdentity, computerIdentity, storage });
  const other = await createTestRootIdentity(), otherCall = accountCaller(other);
  await otherCall('POST', '/v1/fleet/account', {});
  await expect(enrollBrowserComputer({ call: otherCall, accountIdentity: other, computerIdentity, storage: memoryStorage() }))
    .rejects.toMatchObject({ code: 'key_enrolled' });
});

it('an enrolled browser earns by answering another account, is not paid without a reservation, and serves only credited models', async () => {
  const [alice, bob] = await Promise.all([browserProfile('Alice’s browser'), browserProfile('Bob’s browser')]);
  const provider = openBrowserFleetProvider({ enrollment: alice.enrollment, identity: alice.computerIdentity, storage: alice.storage });
  cleanup.push(() => provider.stop());
  const admission = provider.admission(model);
  // A build that could write 64 tokens is still bounded by the ledger's 20 before anything reaches the ledger.
  const roomy = provider.admission({ ...model, generation: { maxTokens: 64 } });
  await expect(roomy.whole({ consumer: bob.computerIdentity.peerId, request: { consumer: bob.computerIdentity.peerId, requestId: 'too-long',
    messages, modelIdentity: model.identity, settings: normalizeGenerationSettings({ maxOutputTokens: 21 }) } }))
    .rejects.toThrow('Caller output limit exceeds the prepared model ceiling');
  // Without a reservation the ledger admits nothing, so nothing is served on credit.
  await expect(admission.whole({ consumer: bob.computerIdentity.peerId, request: { consumer: bob.computerIdentity.peerId,
    requestId: 'unreserved', messages } })).rejects.toMatchObject({ code: 'FLEET_REJECTED' });
  expect(isCreditedModel(alice.enrollment, { ...model, identity: 'sha256:' + 'b'.repeat(64) })).toBe(false);
  expect(() => provider.admission({ ...model, identity: 'sha256:' + 'b'.repeat(64) })).toThrow('does not credit this model');
  // The browser's key is paid into the account it was enrolled under.
  const accountId = await admission.settlementAccount();
  expect(accountId).toBe(alice.enrollment.computerId);
  await provider.present();

  let wholeRequester;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: [bob.computerIdentity, alice.computerIdentity], modelId: model.id, modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.admit') return admission.preadmit({ request: input.request, consumer: bob.computerIdentity.peerId });
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: bob.computerIdentity.peerId });
      return true;
    },
    execute: async () => answer(7),
    onGenerationTerminal: proof => admission.terminal(proof),
    ports: index => (index ? { onReceipt: receipt => admission.receipt(receipt), settlementAccount: () => admission.settlementAccount() } : {})
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const requester = createFleetRequester({ participant: { generate: (request, controls) => wholeRequester.generate(request, controls) },
    identity: bob.computerIdentity, credits: createFleetClient({ url: hosted.fleetUrl, identity: bob.computerIdentity }), maxOutputTokens: 20 });

  const result = await requester.generate({ threadId: 'thread-1', attemptId: crypto.randomUUID(), model, messages,
    privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) },
  { signal: new AbortController().signal, requestApproval: async () => true, onDelta() {} });

  expect(result.serviceCredit).toMatchObject({ charge: 7 });
  expect(mesh.errors).toEqual([]);
  // Seven output tokens at one credit each move from Bob's account to Alice's, and no hold remains.
  expect((await alice.call('GET', '/v1/fleet/account')).credits).toMatchObject({ balance: 7, held: 0 });
  expect((await bob.call('GET', '/v1/fleet/account')).credits).toMatchObject({ balance: -7, held: 0 });
});

it('Earn with this browser enrolls the browser once, turns its serving on and off, and a removed browser gets a new key', async () => {
  const storage = memoryStorage(), accountIdentity = await createTestRootIdentity(), allowed = [];
  const port = createFleetAccount({ fetchImpl: fetch, origin: hosted.origin, getAccountIdentity: async () => accountIdentity, storage,
    earning: { allow: async enabled => { allowed.push(enabled); } }, setTimer: () => 1, clearTimer: () => {} });
  cleanup.push(() => port.close());
  await port.load();
  await port.createAccount();
  const listed = () => port.state().account.computers.filter(row => row.revokedAt === undefined).map(row => row.participantId);
  // What the Computers page shows for the switch, given what the serving code reports.
  const shown = earning => projectFleetAccount(port, { network: { earning } });

  expect(shown({ enabled: false, phase: 'off', error: '' }).earning).toEqual({ available: true, enabled: false, status: '' });
  await port.earnWithThisBrowser(true);
  const first = readBrowserEnrollment(storage).participantId;
  expect(listed()).toEqual([first]);
  expect(port.state().browserComputerId).toBe(first);
  expect(allowed).toEqual([true]);
  const earning = shown({ enabled: true, phase: 'earning', error: '' });
  expect(earning.earning).toEqual({ available: true, enabled: true, status: 'Earning when this browser answers' });
  expect(earning.computers).toMatchObject([{ id: first, online: true, status: expect.stringMatching(/^Earning · /) }]);
  expect(shown({ enabled: true, phase: 'off', error: '' }).earning.status).toBe('Waiting for a model in this browser');
  expect(shown({ enabled: true, phase: 'failed', error: 'The room refused this computer' }).earning.status).toBe('The room refused this computer');

  // The account lists it under a name that is also right on the account's other computers.
  expect(port.state().account.computers[0].name).toBe(browserComputerName());
  expect(browserComputerName({ userAgentData: { platform: 'macOS' } })).toBe('macOS browser');
  expect(browserComputerName({})).toBe('Browser');

  // Off keeps the key and the listing; on again adds no second computer.
  await port.earnWithThisBrowser(false);
  await port.earnWithThisBrowser(true);
  expect(allowed).toEqual([true, false, true]);
  expect(listed()).toEqual([first]);

  // Removing this browser from the account stops its serving and retires the key the ledger now refuses.
  await port.revoke(first);
  expect(allowed.at(-1)).toBe(false);
  expect(readBrowserEnrollment(storage)).toBeNull();
  expect(shown({ enabled: true, phase: 'off', error: '' }).earning.enabled).toBe(false);
  await port.earnWithThisBrowser(true);
  const second = readBrowserEnrollment(storage).participantId;
  expect(second).not.toBe(first);
  expect(listed()).toEqual([second]);
});

it('a browser whose key is already on another account enrolls a new key instead of failing', async () => {
  const alice = await browserProfile('Alice’s browser');
  // The same browser profile is then used with another account key, and its saved enrollment record is lost.
  forgetBrowserEnrollment(alice.storage);
  const other = await createTestRootIdentity();
  const port = createFleetAccount({ fetchImpl: fetch, origin: hosted.origin, getAccountIdentity: async () => other, storage: alice.storage,
    earning: { allow: async () => {} }, setTimer: () => 1, clearTimer: () => {} });
  cleanup.push(() => port.close());
  await port.load();
  await port.createAccount();
  await port.earnWithThisBrowser(true);
  const enrolled = readBrowserEnrollment(alice.storage);
  expect(enrolled.participantId).not.toBe(alice.computerIdentity.peerId);
  expect(enrolled.accountKeyId).toBe(other.keyId);
  // Alice's account still lists only her original key.
  expect((await alice.call('GET', '/v1/fleet/account')).computers.map(row => row.participantId)).toEqual([alice.computerIdentity.peerId]);
});

it('without the serving port the account refuses to turn earning on and enrolls nothing', async () => {
  const storage = memoryStorage(), accountIdentity = await createTestRootIdentity();
  const port = createFleetAccount({ fetchImpl: fetch, origin: hosted.origin, getAccountIdentity: async () => accountIdentity, storage,
    setTimer: () => 1, clearTimer: () => {} });
  cleanup.push(() => port.close());
  await port.load();
  await port.createAccount();
  await expect(port.earnWithThisBrowser(true)).rejects.toMatchObject({ code: 'earning_unavailable' });
  expect(port.state().account.computers).toEqual([]);
  expect(projectFleetAccount(port, { network: {} }).earning).toEqual({ available: false, enabled: false, status: '' });
});
