/**
 * The hosted self-serve account for service credits (`/v1/fleet/*`), on the page's own server unless the hosted
 * page names a separate account service (`fleetOrigin` in shared/config/hosted-api.json).
 *
 * Off unless the server publishes `GET /v1/fleet/client`; a service that does not answer leaves it off.
 * Authentication uses a local ECDSA P-256 account root key stored in this browser (`shared/pool/account-root-proof.js`)
 * with short-lived per-request proofs (`Authorization: Reploid <token>`) bound to method, path, audience, and
 * request body SHA-256, plus portable key backup/restore with generation isolation and bridge invalidation.
 */
import {
  createAccountSessionProof,
  createComputerGrant,
  exportAccountKeyBundle,
  getAccountRootIdentity,
  importAccountKeyBundle,
  previewAccountKeyBundle
} from '../../../shared/pool/account-root-proof.js';
import { hostedFleetOrigin } from '../../../shared/config/hosted-api.js';

const PAIRING_POLL_MS = 2000;

function resolveAudience(origin) {
  if (origin) return new URL(origin).origin;
  const current = globalThis.location?.origin;
  return current && current !== 'null' ? current : 'https://replo.id';
}

function createServiceCaller({ fetchImpl, origin, getIdentity, now, cryptoApi }) {
  return async (method, route, body, { session = true } = {}) => {
    const serialized = body === undefined ? '' : JSON.stringify(body);
    const headers = {};
    if (session) {
      const identity = await getIdentity();
      if (!identity?.keyPair?.privateKey) throw Object.assign(Error('Account key is unavailable.'), { code: 'sign_in_required' });
      const proof = await createAccountSessionProof({
        audience: resolveAudience(origin),
        method,
        path: route.split('?')[0],
        body: serialized,
        getAccountIdentity: async () => identity,
        now: now(),
        cryptoApi
      });
      headers.Authorization = `Reploid ${proof}`;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetchImpl(origin + route, {
      method,
      credentials: 'omit',
      cache: 'no-store',
      headers,
      ...(body === undefined ? {} : { body: serialized })
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(value.error || 'The account service did not respond.'), { code: value.code, status: response.status });
    return value;
  };
}

async function claimLocalBridge({ fetchImpl, privateComputers, pairing, accountKeyId }) {
  if (!privateComputers) throw Error('Private computers are not available on this page.');
  if (pairing?.state !== 'confirmed' || !pairing.code) throw Error('Pair the computer first.');
  const url = `http://127.0.0.1:${pairing.computer?.bridgePort || 18784}`;
  let response;
  try {
    response = await fetchImpl(`${url}/claim`, {
      method: 'POST', credentials: 'omit', redirect: 'error', targetAddressSpace: 'loopback',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pairing.code })
    });
  } catch { throw Error('Start the host on that computer first, then try again.'); }
  const value = await response.json().catch(() => ({}));
  if (!response.ok || typeof value.token !== 'string') throw Error(value.error || 'The host did not accept this browser.');
  await privateComputers.connect(url, value.token, { accountKeyId });
}

async function disconnectMismatchedBridge(privateComputers, activeKeyId) {
  if (!privateComputers?.disconnect || !activeKeyId) return;
  const boundKeyId = privateComputers.state?.()?.accountKeyId ?? null;
  if (boundKeyId && boundKeyId !== activeKeyId) await privateComputers.disconnect();
}

async function confirmClaimedPairing({ pairing, ensureIdentity, call, now, cryptoApi }) {
  if (pairing?.state !== 'claimed') throw Error('No computer has claimed this code yet.');
  const grant = await createComputerGrant({
    accountIdentity: await ensureIdentity(),
    computerParticipantId: pairing.computer.participantId,
    computerName: pairing.computer.name ?? null,
    role: 'worker',
    epoch: 1,
    issuedAt: now(),
    cryptoApi
  });
  return call('POST', `/v1/fleet/pairings/${pairing.id}/confirm`, { fingerprint: pairing.computer.fingerprint, grant });
}

function projectFleetState({ client, loaded, signedIn, busy, error, identity, account, pairing }) {
  return {
    available: client?.available === true,
    loaded,
    signedIn,
    busy,
    error,
    client,
    keyId: identity?.keyId ?? '',
    keyFingerprint: identity?.fingerprint ?? '',
    account: account ? structuredClone(account) : null,
    pairing: pairing ? structuredClone(pairing) : null
  };
}

function resolveFleetOptions(options = {}) {
  const defaults = {
    fetchImpl: globalThis.fetch?.bind(globalThis),
    origin: hostedFleetOrigin(),
    getAccountIdentity: getAccountRootIdentity,
    exportKeyBundle: exportAccountKeyBundle,
    importKeyBundle: importAccountKeyBundle,
    previewKeyBundle: previewAccountKeyBundle,
    now: Date.now,
    cryptoApi: globalThis.crypto,
    privateComputers: null,
    onChange: () => {},
    setTimer: globalThis.setTimeout?.bind(globalThis),
    clearTimer: globalThis.clearTimeout?.bind(globalThis)
  };
  const resolved = { ...defaults };
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) resolved[key] = value;
  }
  return resolved;
}

function isSupportedClient(nextClient) {
  return nextClient?.schema === 'reploid.fleet-self-serve/v1'
    && (!nextClient.authMode || nextClient.authMode === 'reploid-root-key');
}

function createPairingPoller({ setTimer, clearTimer, isCurrent, getPairing, onTick }) {
  let timer = null;
  const stop = () => { if (timer !== null) clearTimer?.(timer); timer = null; };
  const start = (expectedId, gen) => {
    stop();
    const current = getPairing();
    if (!isCurrent(gen) || !current || current.id !== expectedId || !['open', 'claimed'].includes(current.state)) return;
    timer = setTimer?.(async () => {
      timer = null;
      if (!isCurrent(gen) || getPairing()?.id !== expectedId) return;
      try { await onTick(); } catch { /* The next poll or the person's action retries. */ }
      if (isCurrent(gen) && getPairing()?.id === expectedId) start(expectedId, gen);
    }, PAIRING_POLL_MS);
  };
  return { start, stop };
}

export function createFleetAccount(options) {
  const opts = resolveFleetOptions(options);
  let client = null, identity = null, signedIn = false, account = null, pairing = null, error = '', busy = false, loaded = false, closed = false, generation = 0;
  let importQueue = Promise.resolve();
  const changed = () => { if (!closed) opts.onChange(); };
  const isCurrent = gen => !closed && gen === generation;
  const ensureIdentity = async () => (identity ??= await opts.getAccountIdentity({ cryptoApi: opts.cryptoApi }));
  const call = createServiceCaller({ fetchImpl: opts.fetchImpl, origin: opts.origin, getIdentity: ensureIdentity, now: opts.now, cryptoApi: opts.cryptoApi });
  const act = async operation => {
    busy = true; error = ''; changed();
    try { return await operation(); }
    catch (cause) { error = cause.message; throw cause; }
    finally { busy = false; changed(); }
  };
  const readAccount = async (gen = generation) => {
    try {
      const currentIdentity = await ensureIdentity();
      if (!isCurrent(gen)) return;
      await disconnectMismatchedBridge(opts.privateComputers, currentIdentity?.keyId);
      const next = await call('GET', '/v1/fleet/account');
      if (!isCurrent(gen)) return;
      account = next; signedIn = true;
    } catch (cause) {
      if (!isCurrent(gen)) return;
      if (cause.code === 'account_required') { account = null; signedIn = true; return; }
      if (cause.code === 'sign_in_required') { account = null; signedIn = false; return; }
      throw cause;
    }
  };
  const refreshPairing = async () => {
    if (!pairing) return null;
    const expectedId = pairing.id, gen = generation;
    const next = await call('GET', `/v1/fleet/pairings/${expectedId}`);
    if (!isCurrent(gen) || pairing?.id !== expectedId) return null;
    pairing = { ...pairing, ...next };
    if (next.state === 'confirmed') await readAccount(gen);
    if (isCurrent(gen)) changed();
    return pairing;
  };
  const poller = createPairingPoller({ setTimer: opts.setTimer, clearTimer: opts.clearTimer, isCurrent, getPairing: () => pairing, onTick: refreshPairing });
  const runSerializedImport = raw => {
    const run = () => act(async () => {
      const previousKeyId = identity?.keyId ?? null;
      const imported = await opts.importKeyBundle(raw, { now: opts.now(), cryptoApi: opts.cryptoApi });
      const gen = ++generation;
      identity = imported; account = null; pairing = null; poller.stop();
      if (previousKeyId !== imported.keyId && opts.privateComputers?.disconnect) await opts.privateComputers.disconnect();
      await readAccount(gen);
      return { keyId: imported.keyId, fingerprint: imported.fingerprint };
    });
    const next = importQueue.then(run, run);
    importQueue = next.catch(() => { /* Keep import serialization queue alive after a failed restore. */ });
    return next;
  };

  return {
    state: () => projectFleetState({ client, loaded, signedIn, busy, error, identity, account, pairing }),
    async load() {
      const gen = generation;
      try {
        const nextClient = await call('GET', '/v1/fleet/client', undefined, { session: false });
        client = isSupportedClient(nextClient) ? nextClient : null;
        if (client) await readAccount(gen);
      } catch (cause) { if (!client) client = null; else error = cause.message; }
      loaded = true; changed();
    },
    createAccount: invite => act(async () => { const gen = generation, next = await call('POST', '/v1/fleet/account', invite ? { invite } : {}); if (isCurrent(gen)) { account = next; signedIn = true; } }),
    previewKey: raw => opts.previewKeyBundle(raw, { cryptoApi: opts.cryptoApi }),
    exportKey: () => opts.exportKeyBundle({ getAccountIdentity: ensureIdentity, now: opts.now(), cryptoApi: opts.cryptoApi }),
    importKey: runSerializedImport,
    refresh: () => act(() => readAccount(generation)),
    async reread() {
      if (!client?.available || !signedIn || busy) return;
      const gen = generation;
      try { await readAccount(gen); if (isCurrent(gen)) changed(); } catch { /* The next read retries. */ }
    },
    startPairing: () => act(async () => { const gen = generation, next = await call('POST', '/v1/fleet/pairings', {}); if (!isCurrent(gen)) return null; pairing = next; poller.start(pairing.id, gen); return pairing; }),
    refreshPairing: () => act(refreshPairing),
    confirmPairing: () => act(async () => {
      const expectedId = pairing?.id, gen = generation;
      const confirmed = await confirmClaimedPairing({ pairing, ensureIdentity, call, now: opts.now, cryptoApi: opts.cryptoApi });
      if (!isCurrent(gen) || pairing?.id !== expectedId) return;
      pairing = { ...pairing, ...confirmed }; poller.stop(); await readAccount(gen);
    }),
    cancelPairing: () => act(async () => {
      const expectedId = pairing?.id, gen = generation; poller.stop();
      if (pairing && ['open', 'claimed'].includes(pairing.state)) {
        await call('POST', `/v1/fleet/pairings/${expectedId}/cancel`, {}).catch(() => { /* Local cancel clears UI state even if the remote code already expired. */ });
      }
      if (isCurrent(gen) && pairing?.id === expectedId) pairing = null;
    }),
    closePairing() { poller.stop(); if (!['open', 'claimed'].includes(pairing?.state)) pairing = null; changed(); },
    useThisComputer: () => act(async () => {
      const expectedId = pairing?.id, gen = generation;
      await claimLocalBridge({ fetchImpl: opts.fetchImpl, privateComputers: opts.privateComputers, pairing, accountKeyId: identity?.keyId ?? null });
      if (isCurrent(gen) && pairing?.id === expectedId) pairing = null;
    }),
    statement: () => call('GET', '/v1/fleet/statement'),
    revoke: participantId => act(async () => { const gen = generation, next = await call('POST', '/v1/fleet/computers/revoke', { participantId }); if (isCurrent(gen)) account = next; }),
    close() { closed = true; generation++; poller.stop(); }
  };
}
