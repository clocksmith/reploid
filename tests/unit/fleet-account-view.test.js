import { describe, expect, it, vi } from 'vitest';
import { createFleetAccount } from '../../apps/poolday/host/fleet-account.js';
import { createPrivateComputers } from '../../apps/poolday/host/private-computers.js';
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

/** A scripted /v1/fleet service verifying real `Authorization: Reploid <proof>` (with bodySha256) and computer grants. */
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
    const rawBody = typeof init.body === 'string' ? init.body : '';
    const parsedBody = rawBody ? JSON.parse(rawBody) : undefined;
    bodies.push({ method, route, body: parsedBody });
    if (url.startsWith('http://127.0.0.1:')) return reply(200, { token: 'bridge-secret-'.padEnd(40, 'x') });
    if (route === '/v1/fleet/client') return reply(200, { schema: 'reploid.fleet-self-serve/v1', available: true, authMode: 'reploid-root-key' });
    const authHeader = String(init.headers?.Authorization || '');
    const match = /^Reploid\s+([A-Za-z0-9_-]+)$/.exec(authHeader);
    if (!match) return reply(401, { code: 'sign_in_required', error: 'Sign in first.' });
    let verified;
    try {
      verified = await verifyAccountSessionProof(match[1], { audience: origin, method, path: route, body: rawBody, replayCache });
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
    if (route === '/v1/fleet/computers/revoke' && method === 'POST') {
      const updated = {
        ...existing,
        computers: (existing?.computers || []).map(c => (c.participantId === parsedBody?.participantId ? { ...c, revokedAt: Date.now() } : c))
      };
      accounts.set(verified.keyId, updated);
      return reply(200, updated);
    }
    return reply(404, { error: 'Unknown' });
  };
  return { fetchImpl, calls, bodies, accounts, claimBy: computer => { pairing.state = 'claimed'; pairing.computer = computer; } };
}

describe('decentralized self-serve account in the browser', () => {
  it('authenticates with the local P-256 root key, signs a computer grant on confirm, and binds the local host bridge to that account key', async () => {
    const remote = service();
    const identity = await makeRootIdentity();
    const privateComputers = { connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), state: () => ({ accountKeyId: identity.keyId }) };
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
    expect(privateComputers.connect).toHaveBeenCalledWith(
      'http://127.0.0.1:18800',
      expect.stringMatching(/^bridge-secret-/),
      expect.objectContaining({ accountKeyId: identity.keyId, source: 'self-serve' })
    );
    expect(port.state().pairing).toBeNull();
  });

  it('prevents a delayed bridge claim from reconnecting an old account after key switch and gates restored self-serve bridges on ownership', async () => {
    const remote = service();
    const alice = await makeRootIdentity();
    const bob = await makeRootIdentity();
    let stored = alice;
    let releaseClaim = null;
    const wrappedFetch = async (url, init) => {
      if (String(url).startsWith('http://127.0.0.1:') && String(url).endsWith('/claim')) {
        await new Promise(resolve => { releaseClaim = resolve; });
      }
      return remote.fetchImpl(url, init);
    };
    const privateComputers = { connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), authorizeAccountKey: vi.fn(async () => {}), state: () => ({}) };
    const port = createFleetAccount({
      fetchImpl: wrappedFetch,
      origin: 'https://replo.id',
      getAccountIdentity: async () => stored,
      importKeyBundle: async raw => { const parsed = JSON.parse(raw); stored = parsed.keyId === bob.keyId ? bob : alice; return stored; },
      privateComputers,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await port.load();
    await port.createAccount('7KQ2-M9XD');
    await port.startPairing();
    remote.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await port.refreshPairing();
    await port.confirmPairing();

    const delayedClaim = port.useThisComputer();
    await vi.waitFor(() => expect(releaseClaim).toBeTypeOf('function'));
    await port.importKey(JSON.stringify({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: bob.keyId, fingerprint: bob.fingerprint, jwk: bob.privateJwk }));
    releaseClaim();
    await delayedClaim;
    expect(privateComputers.connect).not.toHaveBeenCalled();

    // Restored self-serve bridge must NOT contact /state before authorization, disconnects on account_required (rebind) or revoked computer,
    // drops untagged legacy records, and leaves independently authorized manual bridges untouched across key switches.
    const map = new Map();
    const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
    let bridgeStateCalls = 0;
    const mockBridgeFetch = async () => {
      bridgeStateCalls += 1;
      return {
        ok: true,
        json: async () => ({
          schema: 'reploid.fleet-browser/v1',
          privacyProtocol: 'reploid.paired-route/v3',
          poolIdentity: 'pool-1',
          requester: { id: 'c1', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068' },
          models: [{ id: 'm1', identity: 'sha256:1', availability: 'ready', executionRoutes: [{}] }],
          computers: []
        })
      };
    };
    const token = 's'.repeat(40);
    storage.setItem('reploid.private-computers:v2', JSON.stringify({ url: 'http://127.0.0.1:18800', token, source: 'self-serve', accountKeyId: alice.keyId }));
    const restored = createPrivateComputers({ storage, fetchImpl: mockBridgeFetch });
    await restored.refresh();
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(bridgeStateCalls).toBe(0);
    expect(restored.state().connected).toBe(false);
    expect(restored.models()).toEqual([]);
    // Transient /state failure during authorization keeps saved credential without enabling connected state.
    const transient = createPrivateComputers({ storage, fetchImpl: async () => { throw new Error('offline'); } });
    await transient.authorizeAccountKey(alice.keyId, { allowedParticipantIds: ['peer:5c0ecd2fd5fd8a105a4f8068'] });
    expect(transient.state().connected).toBe(false);
    expect(storage.getItem('reploid.private-computers:v2')).not.toBeNull();
    transient.close();
    // Account lookup returning account_required (e.g. after operator rebind) disconnects without sending bearer token to /state.
    await restored.authorizeAccountKey(null);
    expect(bridgeStateCalls).toBe(0);
    expect(storage.getItem('reploid.private-computers:v2')).toBeNull();
    restored.close();

    // Matching key + active participant authorizes; subsequent refresh reporting an unauthorized requester disconnects immediately.
    let currentRequester = 'peer:5c0ecd2fd5fd8a105a4f8068';
    const changingFetch = async () => ({
      ok: true,
      json: async () => ({
        schema: 'reploid.fleet-browser/v1',
        privacyProtocol: 'reploid.paired-route/v3',
        poolIdentity: 'pool-1',
        requester: { id: 'c1', participantId: currentRequester },
        models: [{ id: 'm1', identity: 'sha256:1', availability: 'ready', executionRoutes: [{}] }],
        computers: []
      })
    });
    storage.setItem('reploid.private-computers:v2', JSON.stringify({ url: 'http://127.0.0.1:18800', token, source: 'self-serve', accountKeyId: alice.keyId }));
    const restored2 = createPrivateComputers({ storage, fetchImpl: changingFetch });
    await restored2.authorizeAccountKey(alice.keyId, { allowedParticipantIds: ['peer:5c0ecd2fd5fd8a105a4f8068'] });
    expect(restored2.state().connected).toBe(true);
    expect(restored2.models()).toHaveLength(1);
    currentRequester = 'peer:999999999999999999999999';
    await restored2.refresh();
    expect(restored2.state().connected).toBe(false);
    expect(storage.getItem('reploid.private-computers:v2')).toBeNull();
    restored2.close();

    // Cancelling during /state inside connect() never exposes connected=true or persists credentials.
    let releaseState = null;
    let sawConnectedDuringCancel = false;
    const cancelMap = new Map();
    const cancelStorage = { getItem: k => cancelMap.get(k) ?? null, setItem: (k, v) => cancelMap.set(k, v), removeItem: k => cancelMap.delete(k) };
    const cancelPrivate = createPrivateComputers({
      storage: cancelStorage,
      fetchImpl: async () => { await new Promise(resolve => { releaseState = resolve; }); return mockBridgeFetch(); },
      onChange: () => { if (cancelPrivate.state().connected) sawConnectedDuringCancel = true; }
    });
    let validFlag = true;
    const connecting = cancelPrivate.connect('http://127.0.0.1:18800', token, {
      accountKeyId: alice.keyId, source: 'self-serve', allowedParticipantIds: ['peer:5c0ecd2fd5fd8a105a4f8068'], isStillValid: () => validFlag
    });
    await vi.waitFor(() => expect(releaseState).toBeTypeOf('function'));
    validFlag = false;
    releaseState();
    await connecting;
    expect(sawConnectedDuringCancel).toBe(false);
    expect(cancelPrivate.state().connected).toBe(false);
    expect(cancelStorage.getItem('reploid.private-computers:v2')).toBeNull();
    cancelPrivate.close();

    // Account rebind returning account_required during pending /claim invalidates the pairing so delayed /claim never connects.
    let releaseRebindClaim = null;
    const rebindBridge = { connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), authorizeAccountKey: vi.fn(async () => {}), state: () => ({}) };
    const remoteRebind = service();
    const portRebind = createFleetAccount({
      fetchImpl: async (url, init) => {
        if (String(url).startsWith('http://127.0.0.1:') && String(url).endsWith('/claim')) {
          await new Promise(resolve => { releaseRebindClaim = resolve; });
        }
        return remoteRebind.fetchImpl(url, init);
      },
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      privateComputers: rebindBridge,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await portRebind.load();
    await portRebind.createAccount('7KQ2-M9XD');
    await portRebind.startPairing();
    remoteRebind.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await portRebind.refreshPairing();
    await portRebind.confirmPairing();
    const pendingRebindUse = portRebind.useThisComputer();
    await vi.waitFor(() => expect(releaseRebindClaim).toBeTypeOf('function'));
    remoteRebind.accounts.delete(alice.keyId);
    await portRebind.refresh();
    releaseRebindClaim();
    await pendingRebindUse;
    expect(rebindBridge.connect).not.toHaveBeenCalled();

    // Revoking a computer immediately disconnects an already-connected self-serve bridge AND blocks a pending /state activation.
    const revMap = new Map();
    const revStorage = { getItem: k => revMap.get(k) ?? null, setItem: (k, v) => revMap.set(k, v), removeItem: k => revMap.delete(k) };
    const revPrivate = createPrivateComputers({ storage: revStorage, fetchImpl: mockBridgeFetch });
    const remoteRev = service();
    const portRev = createFleetAccount({
      fetchImpl: remoteRev.fetchImpl,
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      privateComputers: revPrivate,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await portRev.load();
    await portRev.createAccount('7KQ2-M9XD');
    await portRev.startPairing();
    remoteRev.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await portRev.refreshPairing();
    await portRev.confirmPairing();
    await portRev.useThisComputer();
    expect(revPrivate.state().connected).toBe(true);
    await portRev.revoke('peer:5c0ecd2fd5fd8a105a4f8068');
    expect(revPrivate.state().connected).toBe(false);
    expect(revStorage.getItem('reploid.private-computers:v2')).toBeNull();
    revPrivate.close();

    // Out-of-order stale background account read released AFTER revoke() during pending /state must NOT reverse revocation or activate the bridge.
    let releaseBgRead = null;
    let holdBgRead = false;
    let releaseRevState = null;
    const oooMap = new Map();
    const oooStorage = { getItem: k => oooMap.get(k) ?? null, setItem: (k, v) => oooMap.set(k, v), removeItem: k => oooMap.delete(k) };
    const oooPrivate = createPrivateComputers({
      storage: oooStorage,
      fetchImpl: async () => { await new Promise(resolve => { releaseRevState = resolve; }); return mockBridgeFetch(); }
    });
    const remoteOoo = service();
    const portOoo = createFleetAccount({
      fetchImpl: async (url, init) => {
        if (holdBgRead && String(url).endsWith('/v1/fleet/account') && (init?.method || 'GET') === 'GET') {
          holdBgRead = false;
          const res = await remoteOoo.fetchImpl(url, init);
          await new Promise(resolve => { releaseBgRead = resolve; });
          return res;
        }
        return remoteOoo.fetchImpl(url, init);
      },
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      privateComputers: oooPrivate,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await portOoo.load();
    await portOoo.createAccount('7KQ2-M9XD');
    await portOoo.startPairing();
    remoteOoo.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await portOoo.refreshPairing();
    await portOoo.confirmPairing();

    // 1. Start delayed background read (sees active computer); 2. Start useThisComputer holding /state; 3. Complete revoke(); 4. Release stale read then /state.
    holdBgRead = true;
    const staleBg = portOoo.reread();
    await vi.waitFor(() => expect(releaseBgRead).toBeTypeOf('function'));
    const pendingAct = portOoo.useThisComputer();
    await vi.waitFor(() => expect(releaseRevState).toBeTypeOf('function'));
    await portOoo.revoke('peer:5c0ecd2fd5fd8a105a4f8068');
    expect(portOoo.state().account.computers[0].revokedAt).toEqual(expect.any(Number));
    releaseBgRead();
    await staleBg;
    expect(portOoo.state().account.computers[0].revokedAt).toEqual(expect.any(Number));
    releaseRevState();
    await pendingAct;
    expect(oooPrivate.state().connected).toBe(false);
    expect(oooPrivate.models()).toEqual([]);
    expect(oooStorage.getItem('reploid.private-computers:v2')).toBeNull();
    oooPrivate.close();

    // Cancelling pairing while bridge /claim is pending prevents connecting the cancelled pairing.
    let releaseCancelledClaim = null;
    const cancelBridge = { connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), authorizeAccountKey: vi.fn(async () => {}), state: () => ({}) };
    const remote2 = service();
    const port2 = createFleetAccount({
      fetchImpl: async (url, init) => {
        if (String(url).startsWith('http://127.0.0.1:') && String(url).endsWith('/claim')) {
          await new Promise(resolve => { releaseCancelledClaim = resolve; });
        }
        return remote2.fetchImpl(url, init);
      },
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      privateComputers: cancelBridge,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await port2.load();
    await port2.createAccount('7KQ2-M9XD');
    await port2.startPairing();
    remote2.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await port2.refreshPairing();
    await port2.confirmPairing();
    const pendingUse = port2.useThisComputer();
    await vi.waitFor(() => expect(releaseCancelledClaim).toBeTypeOf('function'));
    await port2.cancelPairing();
    releaseCancelledClaim();
    await pendingUse;
    expect(cancelBridge.connect).not.toHaveBeenCalled();

    // Untagged legacy record is dropped on load; manual record stays connected even across key import.
    storage.setItem('reploid.private-computers:v2', JSON.stringify({ url: 'http://127.0.0.1:18800', token }));
    const legacy = createPrivateComputers({ storage, fetchImpl: mockBridgeFetch });
    expect(storage.getItem('reploid.private-computers:v2')).toBeNull();
    legacy.close();
    storage.setItem('reploid.private-computers:v2', JSON.stringify({ url: 'http://127.0.0.1:18800', token, source: 'manual' }));
    const manual = createPrivateComputers({ storage, fetchImpl: mockBridgeFetch });
    await vi.waitFor(() => expect(manual.state().connected).toBe(true));
    const portManual = createFleetAccount({
      fetchImpl: remote.fetchImpl,
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      importKeyBundle: async () => bob,
      privateComputers: manual,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await portManual.load();
    await portManual.importKey(JSON.stringify({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: bob.keyId, fingerprint: bob.fingerprint, jwk: bob.privateJwk }));
    expect(manual.state().connected).toBe(true);
    manual.close();

    // Delayed initial identity lookup resolving after importKey must NOT overwrite the imported root.
    let releaseSlowInit = null;
    const portRace = createFleetAccount({
      fetchImpl: remote.fetchImpl,
      origin: 'https://replo.id',
      getAccountIdentity: () => new Promise(resolve => { releaseSlowInit = () => resolve(alice); }),
      importKeyBundle: async () => bob,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    const slowLoad = portRace.load();
    await vi.waitFor(() => expect(releaseSlowInit).toBeTypeOf('function'));
    await portRace.importKey(JSON.stringify({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: bob.keyId, fingerprint: bob.fingerprint, jwk: bob.privateJwk }));
    releaseSlowInit();
    await slowLoad;
    expect(portRace.state().keyId).toBe(bob.keyId);
  });

  it('prevents stale pairing polls from regressing confirmed state, rejects non-root-key authMode, and serializes overlapping imports', async () => {
    // Reject missing or test authMode.
    const testModePort = createFleetAccount({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ schema: 'reploid.fleet-self-serve/v1', available: true, authMode: 'test' }) }),
      origin: 'https://replo.id'
    });
    await testModePort.load();
    expect(testModePort.state().available).toBe(false);

    // Stale refreshPairing returning claimed must NOT regress confirmed or restart polling.
    const remote = service();
    const alice = await makeRootIdentity();
    const bob = await makeRootIdentity();
    let stored = alice;
    let releaseStalePoll = null;
    let holdNextPoll = false;
    const setTimer = vi.fn(() => 1);
    const wrappedFetch = async (url, init) => {
      if (holdNextPoll && String(url).endsWith('/v1/fleet/pairings/pair-1') && (init?.method || 'GET') === 'GET') {
        holdNextPoll = false;
        const result = await remote.fetchImpl(url, init);
        await new Promise(resolve => { releaseStalePoll = resolve; });
        return result;
      }
      return remote.fetchImpl(url, init);
    };
    const importOrder = [];
    const port = createFleetAccount({
      fetchImpl: wrappedFetch,
      origin: 'https://replo.id',
      getAccountIdentity: async () => stored,
      importKeyBundle: async raw => {
        const parsed = JSON.parse(raw);
        importOrder.push(`start:${parsed.keyId}`);
        await new Promise(resolve => setTimeout(resolve, 10));
        stored = parsed.keyId === bob.keyId ? bob : alice;
        importOrder.push(`end:${parsed.keyId}`);
        return stored;
      },
      setTimer,
      clearTimer: () => {}
    });
    await port.load();
    await port.createAccount('7KQ2-M9XD');
    await port.startPairing();
    remote.claimBy({ name: 'Laptop', participantId: 'peer:5c0ecd2fd5fd8a105a4f8068', fingerprint: '5C0E-CD2F', bridgePort: 18800 });
    await port.refreshPairing();
    holdNextPoll = true;
    const stalePoll = port.refreshPairing();
    await vi.waitFor(() => expect(releaseStalePoll).toBeTypeOf('function'));
    await port.confirmPairing();
    expect(port.state().pairing.state).toBe('confirmed');
    const timersAfterConfirm = setTimer.mock.calls.length;
    releaseStalePoll();
    await stalePoll;
    expect(port.state().pairing.state).toBe('confirmed');
    expect(setTimer.mock.calls.length).toBe(timersAfterConfirm);

    // Overlapping importKey calls serialize strictly.
    const b1 = JSON.stringify({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: bob.keyId, fingerprint: bob.fingerprint, jwk: bob.privateJwk });
    const b2 = JSON.stringify({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: alice.keyId, fingerprint: alice.fingerprint, jwk: alice.privateJwk });
    await Promise.all([port.importKey(b1), port.importKey(b2)]);
    expect(importOrder).toEqual([`start:${bob.keyId}`, `end:${bob.keyId}`, `start:${alice.keyId}`, `end:${alice.keyId}`]);

    // An obsolete pairing's late failure does NOT pollute the newer pairing's error state within the same generation.
    let rejectOldPoll = null;
    let pairingCounter = 0;
    const errPort = createFleetAccount({
      fetchImpl: async (url, init) => {
        const route = new URL(url, 'https://replo.id').pathname;
        if (route === '/v1/fleet/pairings' && init?.method === 'POST') {
          pairingCounter += 1;
          return { ok: true, status: 200, json: async () => ({ id: `pair-${pairingCounter}`, state: 'open', code: 'ABCD-EFGH', command: 'npx reploid join ABCD-EFGH' }) };
        }
        if (route === '/v1/fleet/pairings/pair-1' && (init?.method || 'GET') === 'GET') {
          return new Promise((_resolve, reject) => { rejectOldPoll = () => reject(new Error('Obsolete pairing failed')); });
        }
        if (route === '/v1/fleet/pairings/pair-1/cancel') return { ok: true, status: 200, json: async () => ({ id: 'pair-1', state: 'cancelled' }) };
        return remote.fetchImpl(url, init);
      },
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await errPort.load();
    await errPort.startPairing();
    const oldPoll = errPort.refreshPairing();
    await vi.waitFor(() => expect(rejectOldPoll).toBeTypeOf('function'));
    await errPort.cancelPairing();
    await errPort.startPairing();
    rejectOldPoll();
    await expect(oldPoll).rejects.toThrow('Obsolete pairing failed');
    expect(errPort.state().error).toBe('');

    // Overlapping startPairing calls: slower first start neither replaces newer pairing nor pollutes its error.
    let resolveFirstStart = null;
    let startCount = 0;
    const overlapPort = createFleetAccount({
      fetchImpl: async (url, init) => {
        const route = new URL(url, 'https://replo.id').pathname;
        if (route === '/v1/fleet/pairings' && init?.method === 'POST') {
          startCount += 1;
          if (startCount === 1) {
            return new Promise(resolve => { resolveFirstStart = () => resolve({ ok: true, status: 200, json: async () => ({ id: 'pair-old', state: 'open', code: 'AAAA-AAAA', command: 'npx reploid join AAAA-AAAA' }) }); });
          }
          return { ok: true, status: 200, json: async () => ({ id: 'pair-new', state: 'open', code: 'BBBB-BBBB', command: 'npx reploid join BBBB-BBBB' }) };
        }
        return remote.fetchImpl(url, init);
      },
      origin: 'https://replo.id',
      getAccountIdentity: async () => alice,
      setTimer: () => 1,
      clearTimer: () => {}
    });
    await overlapPort.load();
    const firstStart = overlapPort.startPairing();
    await vi.waitFor(() => expect(resolveFirstStart).toBeTypeOf('function'));
    await overlapPort.startPairing();
    expect(overlapPort.state().pairing.id).toBe('pair-new');
    resolveFirstStart();
    await firstStart;
    expect(overlapPort.state().pairing.id).toBe('pair-new');
  });

  it('disconnects the previous spending bridge on key switch and discards stale in-flight reads from the old key', async () => {
    const remote = service();
    const alice = await makeRootIdentity();
    const bob = await makeRootIdentity();
    let stored = alice;
    let releaseStaleRead = null;
    let holdFirstReread = false;
    const wrappedFetch = async (url, init) => {
      if (holdFirstReread && String(url).endsWith('/v1/fleet/account') && (init?.method || 'GET') === 'GET') {
        holdFirstReread = false;
        const result = await remote.fetchImpl(url, init);
        await new Promise(resolve => { releaseStaleRead = resolve; });
        return result;
      }
      return remote.fetchImpl(url, init);
    };
    let boundKeyId = alice.keyId;
    const privateComputers = {
      connect: vi.fn(async (_url, _token, options) => { boundKeyId = options?.accountKeyId ?? null; }),
      disconnect: vi.fn(async () => { boundKeyId = null; }),
      state: () => ({ accountKeyId: boundKeyId })
    };
    const port = createFleetAccount({
      fetchImpl: wrappedFetch,
      origin: 'https://replo.id',
      getAccountIdentity: async () => stored,
      importKeyBundle: async raw => {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        expect(parsed.schema).toBe(ACCOUNT_KEY_BUNDLE_SCHEMA);
        stored = parsed.keyId === bob.keyId ? bob : alice;
        return stored;
      },
      privateComputers,
      setTimer: () => 1,
      clearTimer: () => {}
    });

    await port.load();
    await port.createAccount('7KQ2-M9XD');
    const aliceAccountId = port.state().account.account.id;
    const aliceBundle = await port.exportKey();
    expect(await port.previewKey(JSON.stringify(aliceBundle))).toMatchObject({ keyId: alice.keyId, fingerprint: alice.fingerprint });

    // Start an in-flight reread under Alice, then switch keys to Bob before Alice's response resolves.
    holdFirstReread = true;
    const staleReread = port.reread();
    await vi.waitFor(() => expect(releaseStaleRead).toBeTypeOf('function'));

    const bobBundle = { schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: bob.keyId, fingerprint: bob.fingerprint, jwk: bob.privateJwk };
    await port.importKey(JSON.stringify(bobBundle));
    expect(privateComputers.disconnect).toHaveBeenCalledTimes(1);
    expect(port.state()).toMatchObject({ signedIn: true, account: null, keyId: bob.keyId, keyFingerprint: bob.fingerprint });

    // Resolving Alice's delayed response must NOT overwrite Bob's clean state.
    releaseStaleRead();
    await staleReread;
    expect(port.state()).toMatchObject({ account: null, keyId: bob.keyId, keyFingerprint: bob.fingerprint });

    // Creating Bob's account, binding Bob's bridge, and then restoring Alice disconnects Bob's bridge and recovers Alice's exact account.
    await port.createAccount();
    expect(port.state().account.account.id).not.toBe(aliceAccountId);
    await privateComputers.connect('http://127.0.0.1:18800', 'b'.repeat(40), { accountKeyId: bob.keyId, source: 'self-serve' });
    await port.importKey(JSON.stringify(aliceBundle));
    expect(privateComputers.disconnect).toHaveBeenCalledTimes(2);
    expect(port.state().account.account.id).toBe(aliceAccountId);
    expect(port.state().keyFingerprint).toBe(alice.fingerprint);
  });

  it('shows one number, Held only while something is held, and keeps the balance for Details', () => {
    expect(creditTiles(view('1', 12, 0, 40).credits)).toEqual([['Available credits', '52']]);
    expect(creditTiles(view('1', 12, 4, 40).credits)).toEqual([['Available credits', '48'], ['Held', '4']]);
    expect(creditTiles(view('1', -50, 0, 40).credits)).toEqual([['Available credits', '0']]);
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
