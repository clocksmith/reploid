import { describe, expect, it, vi } from 'vitest';
import { createFleetAccount } from '../../apps/poolday/host/fleet-account.js';
import { creditDetails, creditTiles } from '../../apps/poolday/ui/pool-home/fleet-account-view.js';
import {
  ACCOUNT_COMPUTER_GRANT_SCHEMA,
  ACCOUNT_KEY_BUNDLE_SCHEMA,
  deriveAccountKeyId,
  verifyAccountSessionProof,
  verifyComputerGrant
} from '../../shared/pool/account-root-proof.js';

const view = (id, balance, held, debtLimit) => ({
  schema: 'reploid.fleet-self-serve/v1',
  account: { id, label: `Reploid account ${id}`, verified: debtLimit > 0 },
  credits: { unit: 'noncash-service-credit', balance, held, available: balance - held, debtLimit, spendable: balance - held + debtLimit },
  computers: [],
  pairings: []
});

async function makeRootIdentity() {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const [publicJwk, privateJwk] = await Promise.all([
    crypto.subtle.exportKey('jwk', keyPair.publicKey),
    crypto.subtle.exportKey('jwk', keyPair.privateKey)
  ]);
  const derived = await deriveAccountKeyId(publicJwk);
  return { ...derived, privateJwk, keyPair };
}

/** A scripted /v1/fleet service verifying real `Authorization: Reploid <proof>` and computer grants. */
function service(origin = 'https://replo.id') {
  const accounts = new Map();
  let pairing = null;
  const calls = [], bodies = [];
  const replayCache = new Map();
  const reply = (status, value) => ({ ok: status < 300, status, json: async () => value });
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url, origin);
    const route = parsed.pathname, method = init.method || 'GET';
    calls.push(`${method} ${route}`);
    const parsedBody = init.body ? JSON.parse(init.body) : undefined;
    bodies.push({ method, route, body: parsedBody });
    if (url.startsWith('http://127.0.0.1:')) return reply(200, { token: 'bridge-secret-'.padEnd(40, 'x') });
    if (route === '/v1/fleet/client') return reply(200, { schema: 'reploid.fleet-self-serve/v1', available: true, authMode: 'reploid-root-key' });
    const authHeader = String(init.headers?.Authorization || '');
    const match = /^Reploid\s+([A-Za-z0-9_-]+)$/.exec(authHeader);
    if (!match) return reply(401, { code: 'sign_in_required', error: 'Sign in first.' });
    let verified;
    try {
      verified = await verifyAccountSessionProof(match[1], { audience: origin, method, path: route, replayCache });
    } catch {
      return reply(401, { code: 'sign_in_required', error: 'Your sign-in expired.' });
    }
    const existing = accounts.get(verified.keyId) || null;
    if (route === '/v1/fleet/account' && method === 'GET') {
      return existing ? reply(200, existing) : reply(404, { code: 'account_required', error: 'Create your Reploid account first.' });
    }
    if (route === '/v1/fleet/account') {
      const next = existing ?? view(`acct-${verified.fingerprint.toLowerCase()}`, 0, 0, parsedBody?.invite ? 40 : 0);
      accounts.set(verified.keyId, next);
      return reply(200, next);
    }
    if (route === '/v1/fleet/pairings') {
      pairing = { id: 'pair-1', state: 'open', code: 'ABCD-EFGH', command: 'npx reploid join ABCD-EFGH' };
      return reply(200, pairing);
    }
    if (route === '/v1/fleet/pairings/pair-1' && method === 'GET') {
      return reply(200, { id: 'pair-1', state: pairing.state, ...(pairing.computer ? { computer: pairing.computer } : {}) });
    }
    if (route.endsWith('/confirm')) {
      if (parsedBody.fingerprint !== '5C0E-CD2F') return reply(409, { code: 'fingerprint_mismatch', error: 'Mismatch' });
      const verifiedGrant = await verifyComputerGrant(parsedBody.grant, {
        expectedAccountKeyId: verified.keyId,
        expectedComputerId: 'peer:5c0ecd2fd5fd8a105a4f8068'
      });
      pairing.state = 'confirmed';
      const updated = {
        ...existing,
        computers: [{ participantId: verifiedGrant.computerParticipantId, fingerprint: '5C0E-CD2F', name: 'Laptop', grant: parsedBody.grant }]
      };
      accounts.set(verified.keyId, updated);
      return reply(200, { id: 'pair-1', state: 'confirmed', computer: pairing.computer });
    }
    return reply(404, { error: 'Unknown' });
  };
  return { fetchImpl, calls, bodies, accounts, claimBy: computer => { pairing.state = 'claimed'; pairing.computer = computer; } };
}

describe('decentralized self-serve account in the browser', () => {
  it('authenticates with the local P-256 root key, creates the account, signs a computer grant on confirm, and connects the local host', async () => {
    const remote = service();
    const identity = await makeRootIdentity();
    const privateComputers = { connect: vi.fn(async () => {}) };
    const port = createFleetAccount({
      fetchImpl: remote.fetchImpl,
      origin: 'https://replo.id',
      getAccountIdentity: async () => identity,
      privateComputers,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await port.load();
    expect(port.state()).toMatchObject({
      available: true,
      signedIn: true,
      account: null,
      keyId: identity.keyId,
      keyFingerprint: identity.fingerprint
    });

    await port.createAccount('7KQ2-M9XD');
    expect(port.state().account.credits.spendable).toBe(40);

    await port.startPairing();
    await expect(port.confirmPairing()).rejects.toThrow('No computer has claimed');
    remote.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await port.refreshPairing();
    await port.confirmPairing();

    const enrolled = port.state().account.computers;
    expect(enrolled).toHaveLength(1);
    expect(enrolled[0].grant).toMatchObject({
      schema: ACCOUNT_COMPUTER_GRANT_SCHEMA,
      accountKeyId: identity.keyId,
      computerParticipantId: 'peer:5c0ecd2fd5fd8a105a4f8068'
    });

    await port.useThisComputer();
    expect(privateComputers.connect).toHaveBeenCalledWith('http://127.0.0.1:18800', expect.stringMatching(/^bridge-secret-/));
    expect(port.state().pairing).toBeNull();
  });

  it('exports and restores portable reploid.account-key/v1 bundles to switch accounts across browsers', async () => {
    const remote = service();
    const alice = await makeRootIdentity();
    const bob = await makeRootIdentity();
    let stored = alice;
    const port = createFleetAccount({
      fetchImpl: remote.fetchImpl,
      origin: 'https://replo.id',
      getAccountIdentity: async () => stored,
      importKeyBundle: async raw => {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        expect(parsed.schema).toBe(ACCOUNT_KEY_BUNDLE_SCHEMA);
        stored = parsed.keyId === bob.keyId ? bob : alice;
        return stored;
      },
      setTimer: () => 1,
      clearTimer: () => {}
    });

    await port.load();
    await port.createAccount('7KQ2-M9XD');
    const aliceAccountId = port.state().account.account.id;
    const aliceBundle = await port.exportKey();
    expect(aliceBundle).toMatchObject({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: alice.keyId, fingerprint: alice.fingerprint });

    // Restore Bob's key bundle -> switches active identity and account immediately.
    const bobBundle = { schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: bob.keyId, fingerprint: bob.fingerprint, jwk: bob.privateJwk };
    await port.importKey(JSON.stringify(bobBundle));
    expect(port.state()).toMatchObject({ signedIn: true, account: null, keyId: bob.keyId, keyFingerprint: bob.fingerprint });
    await port.createAccount();
    expect(port.state().account.account.id).not.toBe(aliceAccountId);

    // Restore Alice's exported backup -> recovers Alice's exact account.
    await port.importKey(JSON.stringify(aliceBundle));
    expect(port.state().account.account.id).toBe(aliceAccountId);
    expect(port.state().keyFingerprint).toBe(alice.fingerprint);
  });

  it('shows one number, Held only while something is held, and keeps the balance for Details', () => {
    expect(creditTiles(view('1', 12, 0, 40).credits)).toEqual([['Available credits', '52']]);
    expect(creditTiles(view('1', 12, 4, 40).credits)).toEqual([['Available credits', '48'], ['Held', '4']]);
    expect(creditTiles(view('1', -50, 0, 40).credits)).toEqual([['Available credits', '0']]);
    // A paired host's ledger row has the same fields; an older one without a limit states what it has.
    expect(creditTiles({ balance: 42, held: 0 })).toEqual([['Available credits', '42']]);
    expect(creditTiles(null)).toEqual([]);
    expect(creditDetails(view('1', 12, 0, 40).credits)).toEqual([['Balance', '12'], ['Starter credit', '40']]);
    expect(creditDetails(view('1', 12, 0, 0).credits)).toEqual([]);
  });

  it('sends the invite code a new account needs, and only when one was typed', async () => {
    const remote = service();
    const identity = await makeRootIdentity();
    const port = createFleetAccount({
      fetchImpl: remote.fetchImpl,
      origin: 'https://replo.id',
      getAccountIdentity: async () => identity,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await port.load();
    await port.createAccount('7KQ2-M9XD');
    await port.createAccount();
    expect(remote.bodies.filter(row => row.method === 'POST' && row.route === '/v1/fleet/account').map(row => row.body)).toEqual([{ invite: '7KQ2-M9XD' }, {}]);
  });
});
