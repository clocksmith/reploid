/**
 * The hosted self-serve account for service credits (`/v1/fleet/*`), on the page's own server unless the hosted
 * page names a separate account service (`fleetOrigin` in shared/config/hosted-api.json).
 *
 * Off unless the server publishes `GET /v1/fleet/client`; a service that does not answer leaves it off.
 * Authentication uses a local ECDSA P-256 account root key stored in this browser (`shared/pool/account-root-proof.js`)
 * with short-lived per-request proofs (`Authorization: Reploid <token>`) and portable key backup/restore.
 * Pairing shows a single-use code for `npx reploid join`, then the fingerprint the computer printed; the person
 * confirms it here, signing a portable computer ownership grant before the key is enrolled.
 * Balances, prices and outcomes all come from the server's ledger; nothing here computes a charge.
 */
import {
  createAccountSessionProof,
  createComputerGrant,
  exportAccountKeyBundle,
  getAccountRootIdentity,
  importAccountKeyBundle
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
    const headers = {};
    if (session) {
      const identity = await getIdentity();
      if (!identity?.keyPair?.privateKey) throw Object.assign(Error('Account key is unavailable.'), { code: 'sign_in_required' });
      const proof = await createAccountSessionProof({
        audience: resolveAudience(origin),
        method,
        path: route.split('?')[0],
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
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(value.error || 'The account service did not respond.'), { code: value.code, status: response.status });
    return value;
  };
}

async function claimLocalBridge({ fetchImpl, privateComputers, pairing }) {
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
  await privateComputers.connect(url, value.token);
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
  return {
    fetchImpl: options.fetchImpl ?? globalThis.fetch?.bind(globalThis),
    origin: options.origin ?? hostedFleetOrigin(),
    getAccountIdentity: options.getAccountIdentity ?? getAccountRootIdentity,
    exportKeyBundle: options.exportKeyBundle ?? exportAccountKeyBundle,
    importKeyBundle: options.importKeyBundle ?? importAccountKeyBundle,
    now: options.now ?? Date.now,
    cryptoApi: options.cryptoApi ?? globalThis.crypto,
    privateComputers: options.privateComputers ?? null,
    onChange: options.onChange ?? (() => {}),
    setTimer: options.setTimer ?? globalThis.setTimeout?.bind(globalThis),
    clearTimer: options.clearTimer ?? globalThis.clearTimeout?.bind(globalThis)
  };
}

export function createFleetAccount(options) {
  const {
    fetchImpl, origin, getAccountIdentity, exportKeyBundle, importKeyBundle,
    now, cryptoApi, privateComputers, onChange, setTimer, clearTimer
  } = resolveFleetOptions(options);
  let client = null, identity = null, signedIn = false, account = null, pairing = null, error = '', busy = false, loaded = false, closed = false, timer = null;
  const changed = () => { if (!closed) onChange(); };
  const ensureIdentity = async () => (identity ??= await getAccountIdentity({ cryptoApi }));
  const call = createServiceCaller({ fetchImpl, origin, getIdentity: ensureIdentity, now, cryptoApi });
  const act = async operation => {
    busy = true; error = ''; changed();
    try { return await operation(); }
    catch (cause) { error = cause.message; throw cause; }
    finally { busy = false; changed(); }
  };
  const readAccount = async () => {
    try {
      await ensureIdentity();
      account = await call('GET', '/v1/fleet/account');
      signedIn = true;
    } catch (cause) {
      if (cause.code === 'account_required') { account = null; signedIn = true; return; }
      if (cause.code === 'sign_in_required') { account = null; signedIn = false; return; }
      throw cause;
    }
  };
  const stopPolling = () => { if (timer !== null) clearTimer?.(timer); timer = null; };
  const poll = () => {
    stopPolling();
    if (closed || !pairing || !['open', 'claimed'].includes(pairing.state)) return;
    timer = setTimer?.(async () => {
      timer = null;
      try { await refreshPairing(); } catch { /* The next poll or the person's action retries. */ }
      poll();
    }, PAIRING_POLL_MS);
  };
  const refreshPairing = async () => {
    if (!pairing) return null;
    const next = await call('GET', `/v1/fleet/pairings/${pairing.id}`);
    pairing = { ...pairing, ...next };
    if (next.state === 'confirmed') await readAccount();
    changed();
    return pairing;
  };

  return {
    state: () => projectFleetState({ client, loaded, signedIn, busy, error, identity, account, pairing }),
    async load() {
      try {
        client = await call('GET', '/v1/fleet/client', undefined, { session: false });
        if (client?.schema !== 'reploid.fleet-self-serve/v1') client = null;
        if (client) await readAccount();
      } catch { client = null; }
      loaded = true; changed();
    },
    createAccount: invite => act(async () => { account = await call('POST', '/v1/fleet/account', invite ? { invite } : {}); signedIn = true; }),
    exportKey: () => exportKeyBundle({ getAccountIdentity: ensureIdentity, now: now(), cryptoApi }),
    importKey: raw => act(async () => {
      const imported = await importKeyBundle(raw, { now: now(), cryptoApi });
      identity = imported; account = null; pairing = null; stopPolling(); await readAccount();
      return { keyId: imported.keyId, fingerprint: imported.fingerprint };
    }),
    refresh: () => act(readAccount),
    async reread() {
      if (!client?.available || !signedIn || busy) return;
      try { await readAccount(); changed(); } catch { /* The next read retries. */ }
    },
    startPairing: () => act(async () => { pairing = await call('POST', '/v1/fleet/pairings', {}); poll(); return pairing; }),
    refreshPairing: () => act(refreshPairing),
    confirmPairing: () => act(async () => {
      pairing = { ...pairing, ...await confirmClaimedPairing({ pairing, ensureIdentity, call, now, cryptoApi }) };
      stopPolling(); await readAccount();
    }),
    cancelPairing: () => act(async () => {
      stopPolling();
      if (pairing && ['open', 'claimed'].includes(pairing.state)) await call('POST', `/v1/fleet/pairings/${pairing.id}/cancel`, {}).catch(() => null);
      pairing = null;
    }),
    closePairing() { stopPolling(); if (!['open', 'claimed'].includes(pairing?.state)) pairing = null; changed(); },
    useThisComputer: () => act(async () => { await claimLocalBridge({ fetchImpl, privateComputers, pairing }); pairing = null; }),
    statement: () => call('GET', '/v1/fleet/statement'),
    revoke: participantId => act(async () => { account = await call('POST', '/v1/fleet/computers/revoke', { participantId }); }),
    close() { closed = true; stopPolling(); }
  };
}
