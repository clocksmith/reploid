/**
 * The hosted self-serve account for service credits (`/v1/fleet/*`), on the page's own server unless the hosted
 * page names a separate account service (`fleetOrigin` in shared/config/hosted-api.json).
 *
 * Off unless the server publishes `GET /v1/fleet/client` with `authMode: "reploid-root-key"`.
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
import { enrollBrowserComputer, ensureBrowserComputerIdentity, readBrowserEnrollment, resetBrowserComputer } from '../../../shared/host/fleet-browser-computer.js';

const PAIRING_POLL_MS = 2000;
const TERMINAL_PAIRING_STATES = new Set(['confirmed', 'cancelled', 'expired']);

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
        now,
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

async function claimLocalBridgeSecret({ fetchImpl, privateComputers, pairing }) {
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
  return { url, token: value.token };
}

async function syncBridgeOwnership(privateComputers, activeKeyId, allowedParticipantIds = null) {
  if (!privateComputers) return;
  if (typeof privateComputers.authorizeAccountKey === 'function') {
    await privateComputers.authorizeAccountKey(activeKeyId || null, { allowedParticipantIds });
    return;
  }
  const current = privateComputers.state?.();
  if (current?.source === 'manual') return;
  const boundKeyId = current?.accountKeyId ?? null;
  if (boundKeyId && boundKeyId !== activeKeyId && privateComputers.disconnect) {
    await privateComputers.disconnect();
  }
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

function projectFleetState({ client, loaded, signedIn, busy, error, identity, account, pairing, browserComputerId }) {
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
    pairing: pairing ? structuredClone(pairing) : null,
    // This browser's own computer key on the account, when it was enrolled to earn (fleet-browser-computer.js).
    browserComputerId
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
    // Profile storage for this browser's own computer key, and the port that turns its credited serving on and off.
    storage: null,
    earning: null,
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

const isSupportedClient = nextClient => (
  nextClient?.schema === 'reploid.fleet-self-serve/v1'
  && nextClient.authMode === 'reploid-root-key'
);

function createPairingPoller({ setTimer, clearTimer, isCurrent, getPairing, onTick }) {
  let timer = null;
  const stop = () => { if (timer !== null) clearTimer?.(timer); timer = null; };
  const start = (expectedId, gen) => {
    stop();
    const current = getPairing();
    if (!isCurrent(gen) || !current || current.id !== expectedId || TERMINAL_PAIRING_STATES.has(current.state)) return;
    timer = setTimer?.(async () => {
      timer = null;
      const latest = getPairing();
      if (!isCurrent(gen) || latest?.id !== expectedId || TERMINAL_PAIRING_STATES.has(latest?.state)) return;
      try { await onTick(); } catch { /* The next poll or the person's action retries. */ }
      const after = getPairing();
      if (isCurrent(gen) && after?.id === expectedId && !TERMINAL_PAIRING_STATES.has(after?.state)) start(expectedId, gen);
    }, PAIRING_POLL_MS);
  };
  return { start, stop };
}

async function connectClaimedBridge({ fetchImpl, privateComputers, pairing, activeKeyId, getAllowedParticipantIds, isStillValid, onCleared }) {
  const claimed = await claimLocalBridgeSecret({ fetchImpl, privateComputers, pairing });
  if (!isStillValid()) return;
  const allowedParticipantIds = getAllowedParticipantIds();
  await privateComputers.connect(claimed.url, claimed.token, {
    accountKeyId: activeKeyId,
    source: 'self-serve',
    allowedParticipantIds,
    getAllowedParticipantIds,
    isStillValid
  });
  if (!isStillValid()) {
    if (privateComputers.state?.()?.accountKeyId === activeKeyId) await privateComputers.disconnect?.();
    return;
  }
  onCleared();
}

async function cancelActivePairing({ target, call, poller, setCancelled, onCleared }) {
  poller.stop();
  if (target && !TERMINAL_PAIRING_STATES.has(target.state)) {
    setCancelled();
    await call('POST', `/v1/fleet/pairings/${target.id}/cancel`, {}).catch(() => { /* Local cancel clears UI state even if the remote code already expired. */ });
  }
  onCleared();
}

function createSerializedImportRunner({ act, opts, getIdentity, applyImported, readAccount }) {
  let queue = Promise.resolve();
  return (raw, importOptions = {}) => {
    const run = () => act(async (_opGen, setOpGen) => {
      const previousKeyId = getIdentity()?.keyId ?? null;
      const imported = await opts.importKeyBundle(raw, { now: opts.now(), cryptoApi: opts.cryptoApi, ...importOptions });
      const gen = applyImported(imported);
      setOpGen(gen);
      if (previousKeyId !== imported.keyId) await syncBridgeOwnership(opts.privateComputers, null);
      await readAccount(gen);
      return { keyId: imported.keyId, fingerprint: imported.fingerprint };
    });
    const next = queue.then(run, run);
    queue = next.catch(() => { /* Keep import serialization queue alive after a failed restore. */ });
    return next;
  };
}

function createOperationRunner({ getGen, isCurrent, getPairingSeq, bumpPairingSeq, setError, onChanged }) {
  const activeOps = new Set();
  let opSeq = 0;
  let lastErrorSeq = 0;
  const isBusy = () => [...activeOps].some(op => op.gen === getGen());
  const act = async (operation, { pairingScoped = false, bumpPairing = false } = {}) => {
    const pSeq = bumpPairing ? bumpPairingSeq() : pairingScoped ? getPairingSeq() : null;
    const op = { gen: getGen(), seq: ++opSeq, pairingSeq: pSeq };
    activeOps.add(op);
    if (isCurrent(op.gen)) setError('');
    onChanged();
    try { return await operation(op.gen, nextGen => { op.gen = nextGen; }, pSeq); }
    catch (cause) {
      const pairingStillCurrent = op.pairingSeq === null || op.pairingSeq === getPairingSeq();
      if (isCurrent(op.gen) && pairingStillCurrent && op.seq >= lastErrorSeq) { setError(cause.message); lastErrorSeq = op.seq; }
      throw cause;
    } finally { activeOps.delete(op); onChanged(); }
  };
  return { act, isBusy };
}

function createAccountReader({ ensureIdentity, call, isCurrent, nextAccountSeq, isLatestAccountSeq, privateComputers, onAccount, onUnauthenticated }) {
  return async gen => {
    const reqSeq = nextAccountSeq();
    try {
      const currentIdentity = await ensureIdentity(gen);
      if (!isCurrent(gen) || !isLatestAccountSeq(reqSeq)) return;
      const next = await call('GET', '/v1/fleet/account');
      if (!isCurrent(gen) || !isLatestAccountSeq(reqSeq)) return;
      const activeIds = (next.computers || []).filter(item => item.revokedAt === undefined).map(item => item.participantId);
      await syncBridgeOwnership(privateComputers, currentIdentity?.keyId, activeIds);
      if (!isCurrent(gen) || !isLatestAccountSeq(reqSeq)) return;
      onAccount(next);
    } catch (cause) {
      if (!isCurrent(gen) || !isLatestAccountSeq(reqSeq)) return;
      if (cause.code === 'account_required' || cause.code === 'sign_in_required') {
        onUnauthenticated(cause.code === 'account_required');
        await syncBridgeOwnership(privateComputers, null);
        return;
      }
      throw cause;
    }
  };
}

/** Whether this browser's saved enrollment is a computer the signed-in account still lists. */
function browserIsEnrolled(enrollment, accountIdentity, activeParticipantIds) {
  return !!enrollment && enrollment.accountKeyId === accountIdentity.keyId && activeParticipantIds.includes(enrollment.participantId);
}

/** Enroll this browser under the account. A key the ledger would refuse is retired first, never reused. */
async function enrollFreshBrowserComputer({ call, accountIdentity, storage, now, cryptoApi }) {
  if (readBrowserEnrollment(storage)) resetBrowserComputer(storage);
  let computerIdentity = await ensureBrowserComputerIdentity({ storage, cryptoApi });
  try { return await enrollBrowserComputer({ call, accountIdentity, computerIdentity, storage, now, cryptoApi }); }
  catch (cause) {
    // A key left by an enrollment whose record was lost is already on an account; a new key takes its place.
    if (cause.code !== 'key_enrolled') throw cause;
    resetBrowserComputer(storage);
    computerIdentity = await ensureBrowserComputerIdentity({ storage, cryptoApi });
    return enrollBrowserComputer({ call, accountIdentity, computerIdentity, storage, now, cryptoApi });
  }
}

/** Removing this browser from the account stops its credited serving and retires its key. */
async function retireRemovedBrowser({ participantId, storage, earning }) {
  if (!storage || readBrowserEnrollment(storage)?.participantId !== participantId) return;
  await earning?.allow(false);
  resetBrowserComputer(storage);
}

export function createFleetAccount(options) {
  const opts = resolveFleetOptions(options);
  let client = null, identity = null, signedIn = false, account = null, pairing = null, error = '', loaded = false, closed = false, generation = 0, pairingSeq = 0, accountSeq = 0;
  const changed = () => { if (!closed) opts.onChange(); };
  const isCurrent = gen => !closed && gen === generation;
  const activeParticipantIds = () => (account?.computers || []).filter(item => item.revokedAt === undefined).map(item => item.participantId);
  const { act, isBusy } = createOperationRunner({
    getGen: () => generation, isCurrent, getPairingSeq: () => pairingSeq, bumpPairingSeq: () => ++pairingSeq,
    setError: value => { error = value; }, onChanged: changed
  });
  const ensureIdentity = async (gen = generation) => {
    if (identity) return identity;
    const loadedIdentity = await opts.getAccountIdentity({ cryptoApi: opts.cryptoApi });
    if (isCurrent(gen) && !identity) identity = loadedIdentity;
    return isCurrent(gen) ? (identity ?? loadedIdentity) : loadedIdentity;
  };
  const call = createServiceCaller({ fetchImpl: opts.fetchImpl, origin: opts.origin, getIdentity: () => ensureIdentity(generation), now: opts.now, cryptoApi: opts.cryptoApi });
  const readAccount = createAccountReader({
    ensureIdentity, call, isCurrent, nextAccountSeq: () => ++accountSeq, isLatestAccountSeq: seq => seq === accountSeq, privateComputers: opts.privateComputers,
    onAccount: next => { account = next; signedIn = true; },
    onUnauthenticated: isAccountRequired => { account = null; signedIn = isAccountRequired; pairing = null; pairingSeq += 1; poller.stop(); }
  });
  const refreshPairing = async () => {
    if (!pairing || TERMINAL_PAIRING_STATES.has(pairing.state)) return pairing;
    const expectedId = pairing.id, gen = generation;
    const next = await call('GET', `/v1/fleet/pairings/${expectedId}`);
    if (!isCurrent(gen) || pairing?.id !== expectedId || TERMINAL_PAIRING_STATES.has(pairing.state)) return pairing;
    pairing = { ...pairing, ...next };
    if (next.state === 'confirmed') { poller.stop(); await readAccount(gen); }
    if (isCurrent(gen)) changed();
    return pairing;
  };
  const poller = createPairingPoller({ setTimer: opts.setTimer, clearTimer: opts.clearTimer, isCurrent, getPairing: () => pairing, onTick: refreshPairing });
  const runSerializedImport = createSerializedImportRunner({
    act, opts, getIdentity: () => identity, readAccount,
    applyImported: imported => { identity = imported; account = null; pairing = null; pairingSeq += 1; poller.stop(); return ++generation; }
  });

  return {
    state: () => projectFleetState({ client, loaded, signedIn, busy: isBusy(), error, identity, account, pairing,
      browserComputerId: readBrowserEnrollment(opts.storage)?.participantId ?? '' }),
    async load() {
      const gen = generation;
      try {
        const nextClient = await call('GET', '/v1/fleet/client', undefined, { session: false });
        client = isSupportedClient(nextClient) ? nextClient : null;
        if (client) await readAccount(gen);
      } catch (cause) { if (!client) client = null; else if (isCurrent(gen)) error = cause.message; }
      loaded = true; changed();
    },
    createAccount: invite => act(async gen => { const next = await call('POST', '/v1/fleet/account', invite ? { invite } : {}); if (isCurrent(gen)) { accountSeq += 1; account = next; signedIn = true; } }),
    previewKey: raw => opts.previewKeyBundle(raw, { cryptoApi: opts.cryptoApi }),
    exportKey: () => opts.exportKeyBundle({ getAccountIdentity: () => ensureIdentity(generation), now: opts.now(), cryptoApi: opts.cryptoApi }),
    importKey: runSerializedImport,
    refresh: () => act(gen => readAccount(gen)),
    async reread() {
      if (!client?.available || !signedIn || isBusy()) return;
      const gen = generation;
      try { await readAccount(gen); if (isCurrent(gen)) changed(); } catch { /* The next read retries. */ }
    },
    startPairing: () => act(async (gen, _setGen, seq) => {
      const next = await call('POST', '/v1/fleet/pairings', {});
      if (!isCurrent(gen) || seq !== pairingSeq) return null;
      pairing = next; poller.start(pairing.id, gen); return pairing;
    }, { pairingScoped: true, bumpPairing: true }),
    refreshPairing: () => act(refreshPairing, { pairingScoped: true }),
    confirmPairing: () => act(async gen => {
      const expectedId = pairing?.id;
      const confirmed = await confirmClaimedPairing({ pairing, ensureIdentity: () => ensureIdentity(gen), call, now: opts.now, cryptoApi: opts.cryptoApi });
      if (!isCurrent(gen) || pairing?.id !== expectedId) return;
      pairing = { ...pairing, ...confirmed }; poller.stop(); await readAccount(gen);
    }, { pairingScoped: true }),
    cancelPairing: () => act(gen => {
      const target = pairing, expectedId = target?.id;
      pairingSeq += 1;
      return cancelActivePairing({
        target, call, poller,
        setCancelled: () => { pairing = { ...target, state: 'cancelled' }; changed(); },
        onCleared: () => { if (isCurrent(gen) && pairing?.id === expectedId) pairing = null; }
      });
    }),
    closePairing() { poller.stop(); if (TERMINAL_PAIRING_STATES.has(pairing?.state)) { pairingSeq += 1; pairing = null; } changed(); },
    useThisComputer: () => act((gen, _setGen, seq) => {
      const expectedId = pairing?.id, activeKeyId = identity?.keyId ?? null, expectedAccountId = account?.account?.id ?? null;
      const expectedParticipantId = pairing?.computer?.participantId ?? null;
      return connectClaimedBridge({
        fetchImpl: opts.fetchImpl, privateComputers: opts.privateComputers, pairing, activeKeyId,
        getAllowedParticipantIds: activeParticipantIds,
        isStillValid: () => isCurrent(gen) && seq === pairingSeq && identity?.keyId === activeKeyId
          && (!expectedAccountId || account?.account?.id === expectedAccountId)
          && (!expectedParticipantId || activeParticipantIds().includes(expectedParticipantId))
          && pairing?.id === expectedId && pairing?.state === 'confirmed',
        onCleared: () => { if (pairing?.id === expectedId && seq === pairingSeq) { pairingSeq += 1; pairing = null; } }
      });
    }, { pairingScoped: true }),
    /**
     * Turn earning service credits with this browser on or off. On enrolls the browser's own computer key on the
     * account the first time, with no code to type; off keeps the key, so on again adds no second computer.
     */
    earnWithThisBrowser: enabled => act(async gen => {
      if (!opts.earning || !opts.storage) throw Object.assign(Error('This browser cannot earn service credits.'), { code: 'earning_unavailable' });
      if (enabled) {
        const accountIdentity = await ensureIdentity(gen);
        await readAccount(gen);
        if (!isCurrent(gen)) return;
        if (!browserIsEnrolled(readBrowserEnrollment(opts.storage), accountIdentity, activeParticipantIds())) {
          await enrollFreshBrowserComputer({ call, accountIdentity, storage: opts.storage, now: opts.now, cryptoApi: opts.cryptoApi });
          if (!isCurrent(gen)) return;
          await readAccount(gen);
        }
      }
      await opts.earning.allow(enabled === true);
    }),
    statement: () => call('GET', '/v1/fleet/statement'),
    revoke: participantId => act(async gen => {
      const next = await call('POST', '/v1/fleet/computers/revoke', { participantId });
      await retireRemovedBrowser({ participantId, storage: opts.storage, earning: opts.earning });
      if (isCurrent(gen)) { accountSeq += 1; account = next; await syncBridgeOwnership(opts.privateComputers, identity?.keyId, activeParticipantIds()); }
    }),
    close() { closed = true; generation++; pairingSeq += 1; poller.stop(); }
  };
}
