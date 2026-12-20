// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { signAsParticipant } from '../../packages/reploid/src/artifacts/participant-proofs.js';
import { openFleetCredits } from '../../server/fleet/credits.js';
import { openSelfServeFleet } from '../../server/fleet/self-serve.js';
import { keyFingerprint, normalizePairingCode, pairingClaimBody, pairingPollBody } from '../../shared/pool/fleet-pairing-records.js';
import { mountSelfServeFleet, openHostedSelfServe } from '../../server/fleet/self-serve-mount.js';
import { createSelfServeHttpHandler, firebaseSessionAuthenticator, rootKeySessionAuthenticator } from '../../server/fleet/self-serve-http.js';
import { joinFleetByCode } from '../../server/fleet/join.js';
import { runAccountMigration } from '../../server/fleet/migrate-account-key.js';
import { verifyCreditStatement } from '../../server/fleet/credit-statement.js';
import { createAccountSessionProof, createComputerGrant, getAccountRootIdentity, resetAccountRootIdentityForTests, verifyComputerGrant } from '../../shared/pool/account-root-proof.js';
import { createFleetServiceHandler } from '../../server/fleet/service.js';
import { selfServeConfiguration, settleAnswer } from '../helpers/self-serve-fleet.js';

const alice = { issuer: 'test', subject: 'alice', verified: true };
const anon = { issuer: 'test', subject: 'anon', verified: false };
let root, clock, credits, fleet;

async function open(options = {}) {
  credits = await openFleetCredits({ file: path.join(root, 'credits.sqlite'), computers: [], openEnrollment: true, now: () => clock,
    policy: selfServeConfiguration(root).creditPolicy });
  fleet = await openSelfServeFleet({ credits, file: path.join(root, 'accounts.sqlite'), now: () => clock, models: [],
    network: { serviceUrl: 'https://replo.id/v1/fleet', signalingUrl: 'wss://signal.example/ws', roomId: 'reploid-swarm-fleet', roomToken: 'r'.repeat(40) },
    starterDebt: { verified: 40, unverified: 0 }, accountCreation: 'open', ...options });
}
async function claim(code, key, name = 'Laptop') {
  const body = pairingClaimBody({ code, participantId: key.peerId, publicJwk: key.publicJwk, name, bridgePort: 18784, at: clock, nonce: randomUUID() });
  return fleet.claim({ ...body, signature: await signAsParticipant(key, body.schema, body) });
}
async function poll(pairingId, key) {
  const body = pairingPollBody({ pairingId, participantId: key.peerId, at: clock, nonce: randomUUID() });
  return fleet.poll({ ...body, signature: await signAsParticipant(key, body.schema, body) });
}

beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'self-serve-unit-')); clock = Date.parse('2026-11-25T00:00:00Z'); });
afterEach(async () => { fleet?.close(); credits?.close(); fleet = credits = null; await rm(root, { recursive: true, force: true }); });

describe('pairing codes', () => {
  it('normalizes what a person types and prints an eight-character fingerprint', () => {
    expect(normalizePairingCode(' abcd efgh ')).toBe('ABCD-EFGH');
    expect(normalizePairingCode('ab0d-efgh')).toBe('AB0D-EFGH');
    expect(normalizePairingCode('oil1-2345')).toBe('0111-2345');
    expect(normalizePairingCode('ABCD-EFG')).toBeNull();
    expect(normalizePairingCode('ABCU-EFGH')).toBeNull();
    expect(keyFingerprint('peer:5c0ecd2fd5fd8a105a4f8068')).toBe('5C0E-CD2F');
  });

  it('expire, work once, and bind to the key that claimed them', async () => {
    await open();
    await fleet.createAccount(alice);
    const key = await createSigningIdentity({ algorithm: 'Ed25519' }), other = await createSigningIdentity({ algorithm: 'Ed25519' });
    const expired = fleet.createPairing(alice);
    clock += fleet.limits.pairingTtlMs + 1;
    await expect(claim(expired.code, key)).rejects.toThrow('not valid');
    const pairing = fleet.createPairing(alice);
    expect(pairing.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    const claimed = await claim(pairing.code.toLowerCase(), key);
    expect(claimed).toMatchObject({ state: 'claimed', fingerprint: keyFingerprint(key.peerId) });
    await expect(claim(pairing.code, other)).rejects.toThrow('not valid');
    await expect(poll(pairing.id, other)).rejects.toThrow('No pairing claimed by this computer');
    expect(await poll(pairing.id, key)).toEqual({ state: 'claimed' });
    // Claiming enrolled nothing; the browser's confirmation does.
    expect(credits.enrollment.byPeer.has(key.peerId)).toBe(false);
    await fleet.confirm(alice, pairing.id, { fingerprint: keyFingerprint(key.peerId) });
    expect(credits.enrollment.byPeer.get(key.peerId)).toMatchObject({ computerId: expect.stringMatching(/^acct-/) });
    expect(await poll(pairing.id, key)).toMatchObject({ state: 'confirmed', network: { roomToken: 'r'.repeat(40) } });
    clock += fleet.limits.confirmedPollMs + 1;
    await expect(poll(pairing.id, key)).rejects.toThrow('already has its settings');
  });

  it('refuses a forged claim signature and a key already on an account', async () => {
    await open();
    await fleet.createAccount(alice);
    const key = await createSigningIdentity({ algorithm: 'Ed25519' }), forger = await createSigningIdentity({ algorithm: 'Ed25519' });
    const pairing = fleet.createPairing(alice);
    const body = pairingClaimBody({ code: pairing.code, participantId: key.peerId, publicJwk: key.publicJwk, name: 'Laptop', bridgePort: null, at: clock, nonce: 'n' });
    await expect(fleet.claim({ ...body, signature: await signAsParticipant(forger, body.schema, body) })).rejects.toThrow('Invalid pairing signature');
    await claim(pairing.code, key);
    await fleet.confirm(alice, pairing.id, { fingerprint: keyFingerprint(key.peerId) });
    await fleet.createAccount(anon);
    await expect(claim(fleet.createPairing(anon).code, key)).rejects.toThrow('already paired');
  });

  it('bounds open codes per account and new accounts per network', async () => {
    await open({ limits: { maxOpenPairings: 2, accountsPerClientPerHour: 2 } });
    await fleet.createAccount(alice, { client: 'net-a' });
    fleet.createPairing(alice); fleet.createPairing(alice);
    expect(() => fleet.createPairing(alice)).toThrow('Finish or cancel');
    await fleet.createAccount(anon, { client: 'net-a' });
    await expect(fleet.createAccount({ issuer: 'test', subject: 'third', verified: false }, { client: 'net-a' })).rejects.toThrow('Too many new accounts');
    // Asking again for an existing account is not a new account.
    expect((await fleet.createAccount(alice, { client: 'net-a' })).account.id).toBe((await fleet.account(alice)).account.id);
  });
});

describe('open-enrollment ledger', () => {
  it('appends accounts, keys, removals and debt limits through its journal and conserves credit', async () => {
    await open();
    const [a, b, c] = await Promise.all([0, 1, 2].map(() => createSigningIdentity({ algorithm: 'Ed25519' })));
    await credits.enrollAccount({ id: 'acct-a', name: 'A', ownerId: 'acct-a', debtLimit: 5, providers: [{ participantId: a.peerId, publicJwk: a.publicJwk }] });
    await expect(credits.enrollAccount({ id: 'acct-b', name: 'B', ownerId: 'acct-b', providers: [{ participantId: a.peerId, publicJwk: a.publicJwk }] }))
      .rejects.toThrow('exactly one enrolled computer');
    // Concurrent appends are checked one after another, so one key cannot land on two accounts.
    const results = await Promise.allSettled([
      credits.enrollAccount({ id: 'acct-b', name: 'B', ownerId: 'acct-b', providers: [{ participantId: b.peerId, publicJwk: b.publicJwk }] }),
      credits.enrollKey('acct-a', { participantId: b.peerId, publicJwk: b.publicJwk })]);
    expect(results.map(row => row.status)).toEqual(['fulfilled', 'rejected']);
    await credits.enrollKey('acct-a', { participantId: c.peerId, publicJwk: c.publicJwk });
    await credits.revokeKey('acct-a', c.peerId);
    await expect(credits.revokeKey('acct-a', c.peerId)).rejects.toThrow('No active key');
    expect(credits.debtLimitFor('acct-a')).toBe(5);
    await credits.setDebtLimit('acct-a', 1000);
    expect(credits.debtLimitFor('acct-a')).toBe(40);
    expect(credits.snapshot().accounts.map(row => row.balance)).toEqual([0, 0]);
    expect(credits.enrollmentLog('acct-a').map(row => row.kind)).toEqual(['computer', 'key', 'revoke', 'debt-limit']);
    credits.close();
    credits = await openFleetCredits({ file: path.join(root, 'credits.sqlite'), computers: [], openEnrollment: true, policy: selfServeConfiguration(root).creditPolicy });
    expect(credits.enrollment.byPeer.get(c.peerId).revokedAt).toEqual(expect.any(Number));
    expect(credits.enrollment.byId.get('acct-b').providers).toHaveLength(1);
  });

  it('keeps a fixed operator enrollment fixed', async () => {
    const key = await createSigningIdentity({ algorithm: 'Ed25519' });
    credits = await openFleetCredits({ file: path.join(root, 'fixed.sqlite'), policy: selfServeConfiguration(root).creditPolicy,
      computers: [{ id: 'm', name: 'M', ownerId: 'o', providers: [{ participantId: key.peerId, publicJwk: key.publicJwk }] }] });
    await expect(credits.enrollKey('m', { participantId: key.peerId, publicJwk: key.publicJwk })).rejects.toThrow('fixed operator enrollment');
    credits.close();
    await expect(openFleetCredits({ file: path.join(root, 'fixed.sqlite'), computers: [], openEnrollment: true,
      policy: selfServeConfiguration(root).creditPolicy })).rejects.toThrow('explicit migration required');
    credits = null;
  });
});

describe('signed directory', () => {
  // OPS-04, 2026-11-26: a host started from join's settings (or by trade.js earner) follows no placement, so it never
  // sent an observation; a self-serve directory then never listed it to another account, and that account's requester
  // had nobody it could send a credited request to. A serving host now reports its presence, which lists it while fresh.
  it('lists another account\'s serving computer while it reports its presence, and stops listing it when the report is stale', async () => {
    const [mine, theirs] = await Promise.all([0, 1].map(() => createSigningIdentity({ algorithm: 'Ed25519' })));
    credits = await openFleetCredits({ file: path.join(root, 'credits.sqlite'), now: () => clock, policy: selfServeConfiguration(root).creditPolicy,
      computers: [{ id: 'mine', name: 'Mine', ownerId: 'me', providers: [{ participantId: mine.peerId, publicJwk: mine.publicJwk }] },
        { id: 'theirs', name: 'Theirs', ownerId: 'them', providers: [{ participantId: theirs.peerId, publicJwk: theirs.publicJwk }] }] });
    const placementPolicy = selfServeConfiguration(root).placementPolicy;
    const { invoke } = createFleetServiceHandler({ credits, models: [], placementPolicy, now: () => clock, directory: 'own' });
    const listed = async () => (await invoke(mine.peerId, 'computers', {})).computers.map(row => ({ id: row.id, online: row.online, participantIds: row.participantIds }));
    expect(await listed()).toEqual([{ id: 'mine', online: false, participantIds: [mine.peerId] }]);

    // The report names only the sender's own computer and key, within the clock bound; the reply says how long it lasts.
    await expect(invoke(theirs.peerId, 'present', { id: 'mine', participantId: theirs.peerId, observedAt: clock })).rejects.toThrow('Cannot report another computer');
    await expect(invoke(theirs.peerId, 'present', { id: 'theirs', participantId: theirs.peerId, observedAt: clock - 60000 })).rejects.toThrow('clock-skew');
    expect(await invoke(theirs.peerId, 'present', { id: 'theirs', participantId: theirs.peerId, observedAt: clock }))
      .toEqual({ accepted: true, expiresInMs: placementPolicy.maxObservationAgeMs });
    expect(await listed()).toEqual([{ id: 'mine', online: false, participantIds: [mine.peerId] },
      { id: 'theirs', online: true, participantIds: [theirs.peerId] }]);
    // Presence states no capacity: nothing that an observation would carry is invented for it.
    expect((await invoke(mine.peerId, 'computers', {})).computers[1]).not.toHaveProperty('resident');

    clock += placementPolicy.maxObservationAgeMs + 1;
    expect(await listed()).toEqual([{ id: 'mine', online: false, participantIds: [mine.peerId] }]);

    // Revoking the reporting sibling stops attributing presence/observations in directory, plan, and rank.
    const silentSibling = await createSigningIdentity({ algorithm: 'Ed25519' });
    const cfg = selfServeConfiguration(root);
    credits.close();
    credits = await openFleetCredits({ file: path.join(root, 'credits-sib.sqlite'), computers: [], openEnrollment: true, now: () => clock, policy: cfg.creditPolicy });
    await credits.enrollAccount({ id: 'acct-1', name: 'A', ownerId: 'acct-1', debtLimit: 0, providers: [{ participantId: mine.peerId, publicJwk: mine.publicJwk }] });
    await credits.enrollKey('acct-1', { participantId: silentSibling.peerId, publicJwk: silentSibling.publicJwk });
    const sibSvc = createFleetServiceHandler({ credits, models: cfg.models, placementPolicy, now: () => clock, directory: 'own' });
    await sibSvc.invoke(mine.peerId, 'present', { id: 'acct-1', participantId: mine.peerId, observedAt: clock });
    const sw = 'sha256:' + 'a'.repeat(64);
    await sibSvc.invoke(mine.peerId, 'observe', {
      id: 'acct-1', participantId: mine.peerId, observedAt: clock, softwareIdentity: sw,
      freeGpuBytes: 16e9, freeHostBytes: 32e9, maxStorageBufferBindingSize: 2e9,
      activeRequests: 0, preparing: false, resident: null,
      preferences: { enabled: true, maxGpuBytes: 16e9, maxHostBytes: 32e9, models: [{ id: cfg.models[0].id, identity: cfg.models[0].identity }] },
      measurements: [{
        modelIdentity: cfg.models[0].identity, mode: 'whole-model', qualified: true, receipt: 'rcpt-1',
        softwareIdentity: sw, observedAt: clock, prefillTokensPerSecond: 100, decodeTokensPerSecond: 50,
        loadMs: 100, requiredGpuBytes: 2e9, requiredHostBytes: 2e9, maxPromptTokens: 256, maxOutputTokens: 256, largestBindingBytes: 1e9
      }]
    });
    expect((await sibSvc.invoke(silentSibling.peerId, 'computers', {})).computers[0]).toMatchObject({ online: true, observedParticipantId: mine.peerId });
    const beforeRank = await sibSvc.invoke(silentSibling.peerId, 'rank', { id: cfg.models[0].id, identity: cfg.models[0].identity, promptTokens: 16, outputTokens: 16 });
    expect(beforeRank.providers).toHaveLength(1);
    expect(beforeRank.providers[0].participantIds).toContain(mine.peerId);
    await credits.revokeKey('acct-1', mine.peerId);
    const afterRevoke = (await sibSvc.invoke(silentSibling.peerId, 'computers', {})).computers[0];
    expect(afterRevoke.online).toBe(false);
    expect(afterRevoke.observedParticipantId).toBeUndefined();
    expect((await sibSvc.invoke(silentSibling.peerId, 'rank', { id: cfg.models[0].id, identity: cfg.models[0].identity, promptTokens: 16, outputTokens: 16 })).providers).toEqual([]);
    expect((await sibSvc.invoke(silentSibling.peerId, 'plan', {})).routes).toEqual([]);
  });
});

describe('hosted mount', () => {
  const app = { use() {} };
  it('stays off by default and refuses the test sign-in in production', async () => {
    expect(await mountSelfServeFleet(app, { env: {} })).toMatchObject({ mounted: false });
    await expect(mountSelfServeFleet(app, { env: { REPLOID_FLEET_SELF_SERVE: 'yes' } })).rejects.toThrow('must be "enabled"');
    await expect(mountSelfServeFleet(app, { env: { REPLOID_FLEET_SELF_SERVE: 'enabled', REPLOID_FLEET_SELF_SERVE_CONFIG: '/x.json',
      REPLOID_FLEET_ROOM_TOKEN: 'short' } })).rejects.toThrow('REPLOID_FLEET_ROOM_TOKEN');
    await expect(mountSelfServeFleet(app, { env: { REPLOID_FLEET_SELF_SERVE: 'enabled', REPLOID_FLEET_SELF_SERVE_CONFIG: '/x.json',
      REPLOID_FLEET_ROOM_TOKEN: 'r'.repeat(40), REPLOID_FLEET_TEST_SIGN_IN: 'enabled', K_SERVICE: 'reploid-pool' } })).rejects.toThrow('not permitted in production');
  });

  it('refuses to start where a caller on the machine\'s network could reach the routes around the edge Worker', async () => {
    const env = { REPLOID_FLEET_SELF_SERVE: 'enabled', REPLOID_FLEET_SELF_SERVE_CONFIG: '/x.json', REPLOID_FLEET_ROOM_TOKEN: 'r'.repeat(40) };
    const development = { ...env, REPLOID_FLEET_TEST_SIGN_IN: 'enabled' }, production = { ...env, NODE_ENV: 'production' };
    const readFile = async () => { throw Error('reached the configuration'); }, verifier = async () => async () => ({});
    const mount = (environment, listenHost) => mountSelfServeFleet(app, { env: environment, readFile, verifier, ...(listenHost ? { listenHost } : {}) });
    await expect(mount(development)).rejects.toThrow('REPLOID_HTTP_HOST must name the listen address');
    await expect(mount(production)).rejects.toThrow('REPLOID_HTTP_HOST must name the listen address');
    await expect(mount(production, '0.0.0.0')).rejects.toThrow('must be a loopback address, not 0.0.0.0');
    await expect(mount({ ...production, REPLOID_HTTP_HOST: '192.168.1.5' })).rejects.toThrow('must be a loopback address, not 192.168.1.5');
    // Allowed: a named address in development, loopback in production, and Cloud Run, whose front end is the only caller.
    for (const allowed of [mount(development, '192.168.1.5'), mount({ ...production, REPLOID_HTTP_HOST: '127.0.0.1' }), mount(production, '::1'),
      mount({ ...env, K_SERVICE: 'reploid-pool' })]) await expect(allowed).rejects.toThrow('reached the configuration');
  });

  it('gives starter debt only to verified Firebase sign-ins', async () => {
    const authenticate = firebaseSessionAuthenticator(async token => ({
      anonymous: { uid: 'u1', iss: 'i', firebase: { sign_in_provider: 'anonymous' } },
      google: { uid: 'u2', iss: 'i', firebase: { sign_in_provider: 'google.com' } },
      password: { uid: 'u3', iss: 'i', firebase: { sign_in_provider: 'password' }, email_verified: false } }[token]));
    expect(await authenticate('anonymous')).toMatchObject({ subject: 'u1', verified: false });
    expect(await authenticate('google')).toMatchObject({ subject: 'u2', verified: true });
    expect(await authenticate('password')).toMatchObject({ subject: 'u3', verified: false });
  });
});

describe('invite codes', () => {
  const bob = { issuer: 'test', subject: 'bob', verified: true };

  it('gate new accounts by default, work once, and leave existing accounts alone', async () => {
    await open({ accountCreation: undefined });
    expect(fleet.client().accountCreation).toBe('invite');
    await expect(fleet.createAccount(alice)).rejects.toMatchObject({ code: 'invite_required', status: 403 });
    await expect(fleet.createAccount(alice, { invite: '0000-0000' })).rejects.toMatchObject({ code: 'invite_invalid', status: 403 });

    const { code } = fleet.createInvite({ note: 'first tester' });
    const created = await fleet.createAccount(alice, { invite: code.toLowerCase().replace('-', ' ') });
    await expect(fleet.createAccount(bob, { invite: code })).rejects.toMatchObject({ code: 'invite_invalid' });
    // The account that spent the code needs no code again.
    expect((await fleet.createAccount(alice)).account.id).toBe(created.account.id);
    expect(fleet.invites()).toEqual([expect.objectContaining({ state: 'used', note: 'first tester', accountId: created.account.id })]);
    // Only the hash is kept.
    expect(JSON.stringify(fleet.invites())).not.toContain(code);
  });

  it('expire, and a refused attempt still counts against the per-network limit', async () => {
    await open({ accountCreation: 'invite', limits: { accountsPerClientPerHour: 2, inviteTtlMs: 1000 } });
    const { code } = fleet.createInvite();
    clock += 1001;
    await expect(fleet.createAccount(alice, { client: 'net-a', invite: code })).rejects.toMatchObject({ code: 'invite_invalid' });
    await expect(fleet.createAccount(alice, { client: 'net-a', invite: 'AAAA-AAAA' })).rejects.toMatchObject({ code: 'invite_invalid' });
    await expect(fleet.createAccount(alice, { client: 'net-a', invite: fleet.createInvite().code })).rejects.toMatchObject({ code: 'rate_limited' });
    expect(fleet.invites().map(invite => invite.state).sort()).toEqual(['expired', 'open']);
  });

  it('can be withdrawn by ID before use, never after, and the accounts file is owner-only', async () => {
    await open({ accountCreation: 'invite' });
    const wrong = fleet.createInvite({ note: 'sent to the wrong person' }), right = fleet.createInvite();
    expect(wrong.id).toMatch(/^inv-[0-9a-f]{8}$/);
    expect(fleet.revokeInvite(wrong.id)).toBe(true);
    expect(fleet.revokeInvite(wrong.id)).toBe(false);
    await expect(fleet.createAccount(alice, { invite: wrong.code })).rejects.toMatchObject({ code: 'invite_invalid' });
    await fleet.createAccount(alice, { invite: right.code });
    expect(fleet.revokeInvite(right.id)).toBe(false);
    expect(Object.fromEntries(fleet.invites().map(invite => [invite.id, invite.state]))).toEqual({ [wrong.id]: 'revoked', [right.id]: 'used' });
    expect((await stat(path.join(root, 'accounts.sqlite'))).mode & 0o777).toBe(0o600);
  });

  it('refuse a missing or malformed code without using up the network attempts', async () => {
    await open({ accountCreation: 'invite', limits: { accountsPerClientPerHour: 1 } });
    for (const invite of [undefined, '', 'ABC', {}]) await expect(fleet.createAccount(alice, { client: 'net-a', invite })).rejects.toMatchObject({ code: 'invite_required' });
    await expect(fleet.createAccount(alice, { client: 'net-a', invite: fleet.createInvite().code })).resolves.toMatchObject({ account: { verified: true } });
  });

  it('are not needed once the operator opens account creation, on the same database', async () => {
    await open({ accountCreation: 'invite' });
    const first = await fleet.createAccount(alice, { invite: fleet.createInvite().code });
    fleet.close(); credits.close();
    await open({ accountCreation: 'open' });
    expect(fleet.client().accountCreation).toBe('open');
    expect((await fleet.account(alice)).account.id).toBe(first.account.id);
    await expect(fleet.createAccount(bob)).resolves.toMatchObject({ account: { verified: true } });
  });
});

describe('decentralized root-key accounts, invite starter credit, and signed computer grants', () => {
  afterEach(() => { resetAccountRootIdentityForTests(); });

  it('publishes authMode reploid-root-key and grants starter credit via single-use invite without Google', async () => {
    await open({ accountCreation: 'open' });
    expect(fleet.client().authMode).toBe('reploid-root-key');

    const rootIdentity = await getAccountRootIdentity();
    const rootSession = {
      issuer: 'reploid-root-key',
      subject: rootIdentity.keyId,
      provider: 'reploid-root-key',
      verified: false,
      keyId: rootIdentity.keyId,
      fingerprint: rootIdentity.fingerprint,
      publicJwk: rootIdentity.publicJwk
    };

    // Without an invite in open mode, root-key accounts start earn-first (verified=false, debtLimit=0).
    const initial = await fleet.createAccount(rootSession);
    expect(initial.account.verified).toBe(false);
    expect(initial.credits.debtLimit).toBe(0);

    // Pair a computer so the account exists in the credit ledger before upgrading via invite.
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const pairing = fleet.createPairing(rootSession);
    await claim(pairing.code, computer, 'Studio');
    const grant = await createComputerGrant({
      accountIdentity: rootIdentity,
      computerParticipantId: computer.peerId,
      computerName: 'Studio',
      issuedAt: clock
    });

    // Root-key confirmations require a signed computer ownership grant.
    await expect(fleet.confirm(rootSession, pairing.id, { fingerprint: keyFingerprint(computer.peerId) }))
      .rejects.toMatchObject({ code: 'grant_required', status: 400 });

    // Reject a tampered or wrong-computer grant before enrolling anything.
    const wrongPeer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const wrongGrant = await createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: wrongPeer.peerId, issuedAt: clock });
    await expect(fleet.confirm(rootSession, pairing.id, { fingerprint: keyFingerprint(computer.peerId), grant: wrongGrant }))
      .rejects.toMatchObject({ code: 'invalid_grant', status: 400 });
    expect(credits.enrollment.byPeer.has(computer.peerId)).toBe(false);

    // Confirm with valid grant: stored in SQLite and returned in both accountView and poll().
    await fleet.confirm(rootSession, pairing.id, { fingerprint: keyFingerprint(computer.peerId), grant });
    const polled = await poll(pairing.id, computer);
    expect(polled.state).toBe('confirmed');
    expect(polled.grant).toEqual(grant);
    expect(await verifyComputerGrant(polled.grant, { expectedAccountKeyId: rootIdentity.keyId, expectedComputerId: computer.peerId }))
      .toMatchObject({ computerParticipantId: computer.peerId });

    // Redeeming a valid invite on the existing unverified root-key account upgrades verified + ledger debtLimit.
    await expect(fleet.createAccount(rootSession, { invite: '0000-0000' })).rejects.toMatchObject({ code: 'invite_invalid', status: 403 });
    const { code } = fleet.createInvite({ note: 'root-key starter' });
    const upgraded = await fleet.createAccount(rootSession, { invite: code });
    expect(upgraded.account.verified).toBe(true);
    expect(upgraded.credits.debtLimit).toBe(40);
    expect(upgraded.computers[0].grant).toEqual(grant);

    // Grant survives reopening the SQLite accounts database; revoking computer blocks poll() and deletes SQLite grant row.
    fleet.close(); credits.close();
    await open({ accountCreation: 'open' });
    expect((await fleet.account(rootSession)).computers[0].grant).toEqual(grant);
    await fleet.revoke(rootSession, computer.peerId);
    await expect(poll(pairing.id, computer)).rejects.toMatchObject({ code: 'computer_revoked', status: 403 });
    const { DatabaseSync } = await import('node:sqlite');
    const checkDb = new DatabaseSync(path.join(root, 'accounts.sqlite'));
    try {
      const remaining = checkDb.prepare('SELECT COUNT(*) AS count FROM self_serve_computer_grants WHERE participant_id=?').get(computer.peerId).count;
      expect(remaining).toBe(0);
    } finally { checkDb.close(); }
  });

  it('recovers an interrupted confirmation after ledger enrollment and after pairing expiry on restart', async () => {
    await open({ accountCreation: 'open' });
    const rootIdentity = await getAccountRootIdentity();
    const rootSession = { issuer: 'reploid-root-key', subject: rootIdentity.keyId, provider: 'reploid-root-key', verified: false, keyId: rootIdentity.keyId };
    const created = await fleet.createAccount(rootSession);
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const pairing = fleet.createPairing(rootSession);
    await claim(pairing.code, computer, 'Interrupted Host');
    const grant = await createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: computer.peerId, computerName: 'Interrupted Host', issuedAt: clock });

    // Simulate crash right after staging confirming+grant in accounts.sqlite AND enrolling the key in credits.sqlite, before marking confirmed.
    await credits.enrollAccount({
      id: created.account.id,
      name: created.account.label,
      ownerId: created.account.id,
      debtLimit: 0,
      providers: [{ participantId: computer.peerId, publicJwk: computer.publicJwk, name: 'Interrupted Host' }]
    });
    const { DatabaseSync } = await import('node:sqlite');
    const accountsDb = new DatabaseSync(path.join(root, 'accounts.sqlite'));
    try {
      accountsDb.prepare('INSERT INTO self_serve_computer_grants VALUES (?,?,?,?)').run(created.account.id, computer.peerId, JSON.stringify(grant), clock);
      accountsDb.prepare("UPDATE self_serve_pairings SET state='confirming', confirmed_at=? WHERE id=?").run(clock, pairing.id);
    } finally { accountsDb.close(); }

    // Advance past pairing expiry and reopen: reconciliation must recognize the same-account ledger entry and finish cleanly.
    clock += fleet.limits.pairingTtlMs + 5000;
    fleet.close(); credits.close();
    await open({ accountCreation: 'open' });
    expect(fleet.pairing(rootSession, pairing.id).state).toBe('confirmed');
    const polled = await poll(pairing.id, computer);
    expect(polled).toMatchObject({ state: 'confirmed', computerId: created.account.id, grant });
  });

  it('serializes concurrent confirmations per account so maxKeysPerAccount cannot be exceeded', async () => {
    await open({ accountCreation: 'open', limits: { maxKeysPerAccount: 1 } });
    const rootIdentity = await getAccountRootIdentity();
    const rootSession = { issuer: 'reploid-root-key', subject: rootIdentity.keyId, provider: 'reploid-root-key', verified: false, keyId: rootIdentity.keyId };
    const created = await fleet.createAccount(rootSession);
    const [firstKey, secondKey] = await Promise.all([createSigningIdentity({ algorithm: 'Ed25519' }), createSigningIdentity({ algorithm: 'Ed25519' })]);
    const [p1, p2] = [fleet.createPairing(rootSession), fleet.createPairing(rootSession)];
    await claim(p1.code, firstKey, 'One');
    await claim(p2.code, secondKey, 'Two');
    const [g1, g2] = await Promise.all([
      createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: firstKey.peerId, computerName: 'One', issuedAt: clock }),
      createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: secondKey.peerId, computerName: 'Two', issuedAt: clock })
    ]);
    const settled = await Promise.allSettled([
      fleet.confirm(rootSession, p1.id, { fingerprint: keyFingerprint(firstKey.peerId), grant: g1 }),
      fleet.confirm(rootSession, p2.id, { fingerprint: keyFingerprint(secondKey.peerId), grant: g2 })
    ]);
    expect(settled.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = settled.find(item => item.status === 'rejected');
    expect(rejected?.reason).toMatchObject({ code: 'too_many_computers', status: 409 });
    expect(credits.enrollment.byId.get(created.account.id).providers).toHaveLength(1);
  });

  it('reconciles a pending invite debt upgrade once without overriding a later operator limit reduction', async () => {
    await open({ accountCreation: 'open' });
    const rootIdentity = await getAccountRootIdentity();
    const rootSession = { issuer: 'reploid-root-key', subject: rootIdentity.keyId, provider: 'reploid-root-key', verified: false, keyId: rootIdentity.keyId };
    const created = await fleet.createAccount(rootSession);
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const pairing = fleet.createPairing(rootSession);
    await claim(pairing.code, computer, 'Box');
    const grant = await createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: computer.peerId, computerName: 'Box', issuedAt: clock });
    await fleet.confirm(rootSession, pairing.id, { fingerprint: keyFingerprint(computer.peerId), grant });

    const { code } = fleet.createInvite();
    const upgraded = await fleet.createAccount(rootSession, { invite: code });
    expect(upgraded.credits.debtLimit).toBe(40);

    // Operator deliberately lowers this account's debt limit; subsequent reads—even if pending marker cleanup was interrupted—must NOT raise it back.
    await credits.setDebtLimit(created.account.id, 7);
    const { DatabaseSync } = await import('node:sqlite');
    const dbCheck = new DatabaseSync(path.join(root, 'accounts.sqlite'));
    try {
      dbCheck.prepare('UPDATE self_serve_accounts SET pending_debt_limit=40, pending_debt_seq=1 WHERE id=?').run(created.account.id);
    } finally { dbCheck.close(); }
    fleet.close(); credits.close();
    await open({ accountCreation: 'open' });
    expect((await fleet.account(rootSession)).credits.debtLimit).toBe(7);
    expect(credits.enrollmentLog(created.account.id).filter(row => row.kind === 'debt-limit').map(row => row.entry.debtLimit)).toEqual([40, 7]);

    // Also verify when unverified and verified starter limits are both 40: lowering to 7 survives interrupted marker cleanup.
    fleet.close(); credits.close();
    const sameStarterRoot = path.join(root, 'same-starter');
    credits = await openFleetCredits({ file: path.join(sameStarterRoot, 'credits.sqlite'), computers: [], openEnrollment: true, now: () => clock,
      policy: selfServeConfiguration(sameStarterRoot).creditPolicy });
    fleet = await openSelfServeFleet({ credits, file: path.join(sameStarterRoot, 'accounts.sqlite'), now: () => clock, models: [],
      network: { serviceUrl: 'https://replo.id/v1/fleet', signalingUrl: 'wss://signal.example/ws', roomId: 'reploid-swarm-fleet', roomToken: 'r'.repeat(40) },
      starterDebt: { verified: 40, unverified: 40 }, accountCreation: 'open' });
    const created2 = await fleet.createAccount(rootSession);
    const box2 = await createSigningIdentity({ algorithm: 'Ed25519' });
    const pSame = fleet.createPairing(rootSession);
    await claim(pSame.code, box2, 'SameStarter');
    const gSame = await createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: box2.peerId, computerName: 'SameStarter', issuedAt: clock });
    await fleet.confirm(rootSession, pSame.id, { fingerprint: keyFingerprint(box2.peerId), grant: gSame });
    await credits.setDebtLimit(created2.account.id, 7);
    const dbSame = new DatabaseSync(path.join(sameStarterRoot, 'accounts.sqlite'));
    try { dbSame.prepare('UPDATE self_serve_accounts SET verified=1, pending_debt_limit=40, pending_debt_seq=1 WHERE id=?').run(created2.account.id); }
    finally { dbSame.close(); }
    expect((await fleet.account(rootSession)).credits.debtLimit).toBe(7);
  });

  it('reconciles competing cross-account confirmation immediately and allows idempotent same-computer claim recovery', async () => {
    await open({ accountCreation: 'open' });
    const [keyA, keyB] = await Promise.all([
      (async () => { resetAccountRootIdentityForTests(); return getAccountRootIdentity(); })(),
      (async () => { resetAccountRootIdentityForTests(); return getAccountRootIdentity(); })()
    ]);
    const sessA = { issuer: 'reploid-root-key', subject: keyA.keyId, provider: 'reploid-root-key', verified: false, keyId: keyA.keyId };
    const sessB = { issuer: 'reploid-root-key', subject: keyB.keyId, provider: 'reploid-root-key', verified: false, keyId: keyB.keyId };
    const [acctA, acctB] = await Promise.all([fleet.createAccount(sessA), fleet.createAccount(sessB)]);
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const [pA, pB] = [fleet.createPairing(sessA), fleet.createPairing(sessB)];
    await claim(pA.code, computer, 'SharedHost');
    await claim(pB.code, computer, 'SharedHost');
    const [gA, gB] = await Promise.all([
      createComputerGrant({ accountIdentity: keyA, computerParticipantId: computer.peerId, computerName: 'SharedHost', issuedAt: clock }),
      createComputerGrant({ accountIdentity: keyB, computerParticipantId: computer.peerId, computerName: 'SharedHost', issuedAt: clock })
    ]);
    const settled = await Promise.allSettled([
      fleet.confirm(sessA, pA.id, { fingerprint: keyFingerprint(computer.peerId), grant: gA }),
      fleet.confirm(sessB, pB.id, { fingerprint: keyFingerprint(computer.peerId), grant: gB })
    ]);
    expect(settled.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const loserIdx = settled[0].status === 'rejected' ? 0 : 1;
    expect(settled[loserIdx].reason).toMatchObject({ code: 'key_enrolled', status: 409 });
    const loserPairing = loserIdx === 0 ? fleet.pairing(sessA, pA.id) : fleet.pairing(sessB, pB.id);
    expect(loserPairing.state).toBe('cancelled');
    const { DatabaseSync } = await import('node:sqlite');
    const dbCheck = new DatabaseSync(path.join(root, 'accounts.sqlite'));
    try {
      const loserId = loserIdx === 0 ? acctA.account.id : acctB.account.id;
      expect(dbCheck.prepare('SELECT COUNT(*) AS count FROM self_serve_computer_grants WHERE account_id=? AND participant_id=?').get(loserId, computer.peerId).count).toBe(0);
    } finally { dbCheck.close(); }

    // Same computer retrying claim on the winning code after a lost HTTP response recovers idempotently and preserves its original bridgePort.
    const winnerCode = loserIdx === 0 ? pB.code : pA.code;
    const retried = await claim(winnerCode, computer, 'SharedHost');
    expect(retried).toMatchObject({ state: 'confirmed', bridgePort: 18784 });

    // Lost-response retry in joinFleetByCode without repeating --bridge-port still honors the server-returned originally claimed bridgePort.
    const portDir = path.join(root, 'lost-port-retry');
    let firstPortPeer = null;
    const portKey = await getAccountRootIdentity();
    const portRetry = await joinFleetByCode({
      code: '7KQ2-M9XD',
      service: 'https://replo.id',
      stateDirectory: portDir,
      pollMs: 5,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        if (String(url).endsWith('/v1/fleet/join')) {
          firstPortPeer = body.participantId;
          return {
            ok: true, status: 200,
            json: async () => ({ pairingId: 'pair-port', state: 'confirmed', fingerprint: keyFingerprint(body.participantId), bridgePort: 19876, accountKeyId: portKey.keyId })
          };
        }
        const g = await createComputerGrant({ accountIdentity: portKey, computerParticipantId: firstPortPeer, computerName: 'PortBox', issuedAt: clock });
        return {
          ok: true, status: 200,
          json: async () => ({
            state: 'confirmed', computerId: 'acct-port', accountLabel: 'Port', name: 'PortBox',
            network: { serviceUrl: 'https://replo.id/v1/fleet', signalingUrl: 'wss://signal.example/ws', roomId: 'room-1', roomToken: 'r'.repeat(40) },
            policy: { maxOutputTokens: 32 }, models: [], grant: g
          })
        };
      }
    });
    expect(JSON.parse(await readFile(portRetry.hostFile, 'utf8')).browserBridge.port).toBe(19876);
  });

  it('rejects revoked second claim cleanly without leaving confirming state or orphaned grants, and preserves 503 replay_cache_full over HTTP', async () => {
    await open({ accountCreation: 'open' });
    const rootIdentity = await getAccountRootIdentity();
    const rootSession = { issuer: 'reploid-root-key', subject: rootIdentity.keyId, provider: 'reploid-root-key', verified: false, keyId: rootIdentity.keyId };
    const created = await fleet.createAccount(rootSession);
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const [p1, p2] = [fleet.createPairing(rootSession), fleet.createPairing(rootSession)];
    await claim(p1.code, computer, 'Box');
    await claim(p2.code, computer, 'Box');
    const grant = await createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: computer.peerId, computerName: 'Box', issuedAt: clock });
    await fleet.confirm(rootSession, p1.id, { fingerprint: keyFingerprint(computer.peerId), grant });
    await fleet.revoke(rootSession, computer.peerId);
    await expect(fleet.confirm(rootSession, p2.id, { fingerprint: keyFingerprint(computer.peerId), grant }))
      .rejects.toMatchObject({ code: 'computer_revoked', status: 409 });
    expect(fleet.pairing(rootSession, p2.id).state).not.toBe('confirming');
    const { DatabaseSync } = await import('node:sqlite');
    const dbCheck = new DatabaseSync(path.join(root, 'accounts.sqlite'));
    try {
      expect(dbCheck.prepare('SELECT COUNT(*) AS count FROM self_serve_computer_grants WHERE account_id=? AND participant_id=?').get(created.account.id, computer.peerId).count).toBe(0);
    } finally { dbCheck.close(); }

    // 503 replay_cache_full from replayStore is preserved as HTTP 503 rather than masked as HTTP 401.
    const fullStore = { consume() { throw Object.assign(new Error('Full'), { name: 'SelfServeError', code: 'replay_cache_full', status: 503 }); } };
    const handler = createSelfServeHttpHandler({
      selfServe: { ...fleet, replayStore: { consume: () => { throw new (fleet.constructor?.SelfServeError || Error)('full'); } } },
      fleet: { handle() {} },
      authenticate: rootKeySessionAuthenticator({ audiences: ['https://replo.id'], now: () => clock, replayStore: fullStore })
    });
    // Use real SelfServeError via direct replayStore hook.
    const { SelfServeError } = await import('../../server/fleet/self-serve.js');
    const realHandler = createSelfServeHttpHandler({
      selfServe: { ...fleet, replayStore: { consume() { throw new SelfServeError('replay_cache_full', 'Full', 503); } } },
      fleet: { handle() {} },
      authenticate: rootKeySessionAuthenticator({ audiences: ['https://replo.id'], now: () => clock })
    });
    const proof = await createAccountSessionProof({ audience: 'https://replo.id', method: 'GET', path: '/v1/fleet/account', getAccountIdentity: async () => rootIdentity, now: () => clock });
    const req = Object.assign(new (await import('node:stream')).Readable({ read() { this.push(null); } }), {
      method: 'GET', url: '/v1/fleet/account', headers: { authorization: `Reploid ${proof}` }, socket: { remoteAddress: '127.0.0.1' }
    });
    let status = 0;
    const res = { headersSent: false, writeHead(code) { status = code; }, end() {} };
    await realHandler(req, res);
    expect(status).toBe(503);
    expect(handler).toBeTypeOf('function');
  });

  it('requires literal allowLegacyPairing === true and resumes native join across transient poll failures via pending-join.json', async () => {
    const stateDirectory = path.join(root, 'native-resume');
    const rootIdentity = await getAccountRootIdentity();
    let pollCalls = 0;
    let firstParticipantId = null;

    // String "false" must NOT enable legacy unsigned enrollment.
    await expect(joinFleetByCode({
      code: '7KQ2-M9XD',
      service: 'https://replo.id',
      stateDirectory: path.join(root, 'strict-legacy'),
      allowLegacyPairing: 'false',
      pollMs: 5,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ pairingId: 'pair-1', state: 'claimed', fingerprint: keyFingerprint(body.participantId) }) };
      }
    })).rejects.toThrow('valid root account key');

    // First run claims pairing on custom bridgePort 19876, hits an abort on poll before confirmation, preserving pending-join.json.
    const controller = new AbortController();
    await expect(joinFleetByCode({
      code: '7KQ2-M9XD',
      service: 'https://replo.id',
      stateDirectory,
      bridgePort: 19876,
      pollMs: 5,
      signal: controller.signal,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        if (String(url).endsWith('/v1/fleet/join')) {
          firstParticipantId = body.participantId;
          return { ok: true, status: 200, json: async () => ({ pairingId: 'pair-resume', state: 'claimed', fingerprint: keyFingerprint(body.participantId), accountKeyId: rootIdentity.keyId }) };
        }
        controller.abort(new Error('interrupted'));
        return { ok: false, status: 503, json: async () => ({ error: 'Temporary outage' }) };
      }
    })).rejects.toThrow('interrupted');

    // Second run resumes saved pairingId & bridgePort (19876), retries a transient 503, and writes host.json once confirmed.
    const grant = await createComputerGrant({ accountIdentity: rootIdentity, computerParticipantId: firstParticipantId, computerName: 'Resumed', issuedAt: clock });
    let claimCalls = 0;
    const resumed = await joinFleetByCode({
      code: '7KQ2-M9XD',
      service: 'https://replo.id',
      stateDirectory,
      pollMs: 5,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/v1/fleet/join')) { claimCalls += 1; throw new Error('should resume without re-claiming'); }
        pollCalls += 1;
        if (pollCalls === 1) return { ok: false, status: 503, json: async () => ({ error: 'Transient 503' }) };
        return {
          ok: true, status: 200,
          json: async () => ({
            state: 'confirmed', computerId: 'acct-resumed', accountLabel: 'Resumed', name: 'Resumed',
            network: { serviceUrl: 'https://replo.id/v1/fleet', signalingUrl: 'wss://signal.example/ws', roomId: 'room-1', roomToken: 'r'.repeat(40) },
            policy: { maxOutputTokens: 32 }, models: [], grant
          })
        };
      }
    });
    expect(claimCalls).toBe(0);
    expect(pollCalls).toBe(2);
    const savedResumedHost = JSON.parse(await readFile(resumed.hostFile, 'utf8'));
    expect(savedResumedHost.accountGrant).toEqual(grant);
    expect(savedResumedHost.browserBridge.port).toBe(19876);
  });

  it('requires decentralized accountKeyId + valid grant in joinFleetByCode by default and preserves preexisting credential files on failure', async () => {
    const stateDirectory = path.join(root, 'native-preserve');
    const existingHost = JSON.stringify({ preserved: 'host' });
    const existingRoom = 'preserved-room-token-00000000000000000000';
    const existingBridge = 'preserved-bridge-secret-0000000000000000';
    await (await import('node:fs/promises')).mkdir(stateDirectory, { recursive: true });
    await writeFile(path.join(stateDirectory, 'host.json'), existingHost);
    await writeFile(path.join(stateDirectory, 'room-token'), existingRoom);
    await writeFile(path.join(stateDirectory, 'browser-bridge-secret'), existingBridge);

    // Server omits accountKeyId on claim: default decentralized join must refuse without touching files on disk.
    await expect(joinFleetByCode({
      code: '7KQ2-M9XD',
      service: 'https://replo.id',
      stateDirectory,
      pollMs: 5,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ pairingId: 'pair-1', state: 'claimed', fingerprint: keyFingerprint(body.participantId) }) };
      }
    })).rejects.toThrow('valid root account key');

    // Server returns accountKeyId on claim, then a missing grant on confirm: must fail before writing any files.
    await expect(joinFleetByCode({
      code: '7KQ2-M9XD',
      service: 'https://replo.id',
      stateDirectory,
      pollMs: 5,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        if (String(url).endsWith('/v1/fleet/join')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pairingId: 'pair-1', state: 'claimed', fingerprint: keyFingerprint(body.participantId), accountKeyId: 'key:' + 'a'.repeat(24) })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            state: 'confirmed',
            computerId: 'acct-1',
            network: { serviceUrl: 'https://replo.id/v1/fleet', signalingUrl: 'wss://signal.example/ws', roomId: 'room-1', roomToken: 'x'.repeat(40) },
            policy: { maxOutputTokens: 64 },
            models: []
          })
        };
      }
    })).rejects.toThrow('without a signed computer ownership grant');

    expect(await readFile(path.join(stateDirectory, 'host.json'), 'utf8')).toBe(existingHost);
    expect(await readFile(path.join(stateDirectory, 'room-token'), 'utf8')).toBe(existingRoom);
    expect(await readFile(path.join(stateDirectory, 'browser-bridge-secret'), 'utf8')).toBe(existingBridge);
  });

  it('publishes authMode custom for custom authenticators in openHostedSelfServe', async () => {
    const customHosted = await openHostedSelfServe(selfServeConfiguration(path.join(root, 'custom-auth')), {
      roomToken: 'r'.repeat(40),
      authenticate: async () => ({ issuer: 'custom', subject: 'user-1', verified: true })
    });
    try {
      expect(customHosted.selfServe.client().authMode).toBe('custom');
    } finally {
      customHosted.close();
    }
  });

  it('grants verified starter credit immediately on invite-mode root-key account creation and persists replay nonces across restart', async () => {
    await open({ accountCreation: 'invite' });
    const rootIdentity = await getAccountRootIdentity();
    const rootSession = {
      issuer: 'reploid-root-key',
      subject: rootIdentity.keyId,
      provider: 'reploid-root-key',
      verified: false,
      keyId: rootIdentity.keyId
    };
    const { code } = fleet.createInvite();
    const created = await fleet.createAccount(rootSession, { invite: code });
    expect(created.account.verified).toBe(true);
    expect(created.credits.debtLimit).toBe(40);

    // Claimed pairing transitions to expired once expiresAt passes.
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const pairing = fleet.createPairing(rootSession);
    const claimed = await claim(pairing.code, computer, 'Temp');
    expect(claimed.accountKeyId).toBe(rootIdentity.keyId);
    clock += fleet.limits.pairingTtlMs + 1;
    expect(fleet.pairing(rootSession, pairing.id).state).toBe('expired');

    // SQLite replay store rejects already-expired timestamps and persists consumed nonces across database reopen.
    expect(fleet.replayStore.consume(`${rootIdentity.keyId}:expired`, clock, clock)).toBe(false);
    expect(fleet.replayStore.consume(`${rootIdentity.keyId}:nonce-1`, clock + 30000, clock)).toBe(true);
    expect(fleet.replayStore.consume(`${rootIdentity.keyId}:nonce-1`, clock + 30000, clock)).toBe(false);
    fleet.close(); credits.close();
    await open({ accountCreation: 'invite' });
    expect(fleet.replayStore.consume(`${rootIdentity.keyId}:nonce-1`, clock + 30000, clock)).toBe(false);
  });

  it('migrates a pre-root-key SQLite database via migrate-account-key.js preserving nonzero balance and settled history', async () => {
    clock = Date.now();
    const legacyAccounts = path.join(root, 'accounts.sqlite');
    const { DatabaseSync } = await import('node:sqlite');
    const legacyDb = new DatabaseSync(legacyAccounts);
    legacyDb.exec(`CREATE TABLE self_serve_accounts (id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, verified INTEGER NOT NULL, label TEXT NOT NULL);
      CREATE TABLE self_serve_pairings (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL, claim TEXT, confirmed_at INTEGER);
      CREATE TABLE self_serve_rate (key TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (key, window));`);
    legacyDb.prepare('INSERT INTO self_serve_accounts VALUES (?,?,?,?,?)').run('acct-legacy001', 'old-firebase-subject-hash', clock, 1, 'Reploid account LEGC');
    legacyDb.prepare('INSERT INTO self_serve_accounts VALUES (?,?,?,?,?)').run('acct-legacy002', 'old-firebase-subject-hash-2', clock, 1, 'Reploid account LGC2');
    legacyDb.close();

    // Seed credits.sqlite BEFORE opening the new self-serve layer with a real settled 12-credit transaction.
    const cfg = selfServeConfiguration(root);
    const [legacyProvider, legacyConsumer] = await Promise.all([
      createSigningIdentity({ algorithm: 'Ed25519' }),
      createSigningIdentity({ algorithm: 'Ed25519' })
    ]);
    const seedCredits = await openFleetCredits({ file: path.join(root, 'credits.sqlite'), computers: [], openEnrollment: true, policy: cfg.creditPolicy });
    await seedCredits.enrollAccount({
      id: 'acct-legacy001',
      name: 'Reploid account LEGC',
      ownerId: 'acct-legacy001',
      debtLimit: 40,
      providers: [{ participantId: legacyProvider.peerId, publicJwk: legacyProvider.publicJwk, name: 'Legacy Mac' }]
    });
    await seedCredits.enrollAccount({
      id: 'acct-legacy002',
      name: 'Reploid account LGC2',
      ownerId: 'acct-legacy002',
      debtLimit: 40,
      providers: [{ participantId: legacyConsumer.peerId, publicJwk: legacyConsumer.publicJwk, name: 'Legacy Consumer' }]
    });
    const serviceHandler = createFleetServiceHandler({ credits: seedCredits, models: cfg.models, placementPolicy: cfg.placementPolicy, directory: 'own' });
    const seedServer = http.createServer((req, res) => void serviceHandler.handle(req, res));
    await new Promise(resolve => seedServer.listen(0, '127.0.0.1', resolve));
    try {
      const fleetUrl = `http://127.0.0.1:${seedServer.address().port}/v1/fleet`;
      await settleAnswer({ fleetUrl, consumer: legacyConsumer, provider: legacyProvider, tokens: 12 });
    } finally {
      await new Promise(resolve => { seedServer.close(resolve); seedServer.closeAllConnections(); });
      seedCredits.close();
    }

    const logs = [];
    const rootIdentity = await getAccountRootIdentity();
    const listed = await runAccountMigration([legacyAccounts, 'list'], { log: line => logs.push(line) });
    expect(listed.map(row => row.id)).toEqual(['acct-legacy001', 'acct-legacy002']);
    await runAccountMigration([legacyAccounts, 'rebind', 'acct-legacy001', rootIdentity.keyId], { log: line => logs.push(line) });
    expect(logs.some(line => line.includes('Rebound acct-legacy001'))).toBe(true);

    await open({ accountCreation: 'invite' });
    const rootSession = { issuer: 'reploid-root-key', subject: rootIdentity.keyId, provider: 'reploid-root-key', verified: false, keyId: rootIdentity.keyId };
    const recovered = await fleet.account(rootSession);
    expect(recovered.account).toMatchObject({ id: 'acct-legacy001', verified: true });
    expect(recovered.credits).toMatchObject({ balance: 12, debtLimit: 40, spendable: 52 });
    expect(recovered.computers.map(item => item.participantId)).toEqual([legacyProvider.peerId]);
    const statement = fleet.statement(rootSession);
    expect(await verifyCreditStatement(statement, { participantIds: [legacyProvider.peerId] }))
      .toMatchObject({ ok: true, statedBalance: 12, recomputedBalance: 12, uncheckedCount: 0 });
  });
});
