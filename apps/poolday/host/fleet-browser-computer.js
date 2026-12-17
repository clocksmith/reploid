/**
 * This browser as a computer on its own service-credit account, so a tab earns credits by answering.
 *
 * Enrollment reuses the account service's pairing routes (docs/self-serve-credits.md): the browser makes a code with
 * its account key, claims it with its own computer key, checks the fingerprint the service reports against that key,
 * and confirms with a signed ownership grant. No route is added and no key leaves the browser. The ledger then treats
 * this key like any paired computer: it earns on answers to other accounts and never on its own account's requests.
 *
 * Serving uses the same signed client, admission and presence a native host uses (shared/pool/fleet-*.js).
 */
import { createComputerGrant } from '../../../shared/pool/account-root-proof.js';
import { keyFingerprint, pairingClaimBody, pairingPollBody } from '../../../shared/pool/fleet-pairing-records.js';
import { createFleetServiceClient } from '../../../shared/pool/fleet-service-client.js';
import { createFleetExecutionAdmission } from '../../../shared/pool/fleet-execution-admission.js';
import { startFleetPresence } from '../../../shared/pool/fleet-presence.js';
import { signAsParticipant } from '../../../shared/vendor/reploid/artifacts/participant-proofs.js';
import { getIdentityStorageKey, readStoredIdentityBundle, rotateIdentityBundle } from '../../../shared/identity.js';

export const FLEET_BROWSER_COMPUTER_SCHEMA = 'reploid.fleet-browser-computer/v1';
/** One computer key per browser profile, separate from the requester and public contributor identities. */
export const FLEET_BROWSER_COMPUTER_INSTANCE = 'fleet-browser-computer:v1';
export const FLEET_BROWSER_ENROLLMENT_KEY = 'REPLOID_FLEET_BROWSER_COMPUTER_V1';
const OUTBOX_KEY = 'REPLOID_FLEET_BROWSER_OUTBOX_V1';
const MAX_NAME_LENGTH = 64;

const COMPUTER_LOCK = 'reploid:fleet-browser-computer:v1';

const text = value => typeof value === 'string' && value.length > 0;
// Poolday supplies scoped storage whose raw port is the profile store. The computer key and its enrollment belong
// to the browser profile, like the contributor signing slots (contributor-identity.js), not to one page namespace.
const profileStore = storage => (storage && Object.hasOwn(storage, 'raw') ? storage.raw : storage);
const refuse = (message, code) => Object.assign(Error(message), { code });

function validEnrollment(value) {
  const network = value?.network;
  return value?.schema === FLEET_BROWSER_COMPUTER_SCHEMA && text(value.participantId) && text(value.accountKeyId)
    && text(value.computerId) && text(network?.serviceUrl) && text(network?.signalingUrl) && text(network?.roomId)
    && typeof network?.roomToken === 'string' && Array.isArray(value.models) && Number.isSafeInteger(value.maxOutputTokens);
}

/** The saved enrollment of this browser profile, or null. An unreadable record reads as not enrolled. */
export function readBrowserEnrollment(storage) {
  try {
    const value = JSON.parse(profileStore(storage)?.getItem(FLEET_BROWSER_ENROLLMENT_KEY) ?? 'null');
    return validEnrollment(value) ? value : null;
  } catch { return null; }
}

/** Forget the saved enrollment. The ledger still lists the key until the account removes that computer. */
export function forgetBrowserEnrollment(storage) {
  profileStore(storage)?.removeItem(FLEET_BROWSER_ENROLLMENT_KEY);
}

/**
 * Retire this profile's computer key with its enrollment, so the next enrollment makes a new key. The ledger refuses
 * a key that was removed from its account or belongs to another account, and never accepts it again.
 */
export function resetBrowserComputer(storage) {
  const store = profileStore(storage);
  store?.removeItem(FLEET_BROWSER_ENROLLMENT_KEY);
  store?.removeItem(getIdentityStorageKey(FLEET_BROWSER_COMPUTER_INSTANCE));
}

/** This profile's computer key, made on first use. A stored key that cannot be read is never replaced silently. */
export async function ensureBrowserComputerIdentity({ storage, cryptoApi = globalThis.crypto } = {}) {
  const store = profileStore(storage), options = { instanceId: FLEET_BROWSER_COMPUTER_INSTANCE };
  if (!store?.getItem || !store?.setItem) throw refuse('This browser cannot keep a computer key.', 'storage_unavailable');
  const existing = readStoredIdentityBundle(store, options);
  if (existing) return existing;
  if (store.getItem(getIdentityStorageKey(FLEET_BROWSER_COMPUTER_INSTANCE)) !== null) {
    throw refuse('The stored computer key is unreadable; refusing to replace it.', 'computer_key_unreadable');
  }
  return rotateIdentityBundle({ storage: store, cryptoApi, ...options, retireLegacy: false });
}

/**
 * Exclusive use of this profile's computer key by one tab, held until the returned function is called. Resolves null
 * when another tab already serves as this computer: two connections under one key would split one ledger identity.
 */
export function claimBrowserComputer({ locks = globalThis.navigator?.locks } = {}) {
  if (!locks?.request) return Promise.reject(refuse('Earning service credits requires Web Locks.', 'locks_unavailable'));
  return new Promise((resolve, reject) => {
    locks.request(COMPUTER_LOCK, { ifAvailable: true }, async lock => {
      if (!lock) { resolve(null); return; }
      await new Promise(release => resolve(release));
    }).catch(reject);
  });
}

/** A name the account's other computers can tell apart: "This browser" would be wrong on every screen but this one. */
export function browserComputerName(nav = globalThis.navigator) {
  const platform = String(nav?.userAgentData?.platform || '').trim();
  return platform ? `${platform} browser` : 'Browser';
}

/**
 * Enroll this browser's computer key under the signed-in account and save what it needs to serve.
 *
 * @param {object} input
 * @param {(method: string, route: string, body?: object, options?: { session?: boolean }) => Promise<object>} input.call
 *   the account service caller (fleet-account.js); session calls carry the account key's proof
 * @param {object} input.accountIdentity the account root identity that signs the ownership grant
 * @param {object} input.computerIdentity this browser's computer key bundle (ensureBrowserComputerIdentity)
 */
export async function enrollBrowserComputer({ call, accountIdentity, computerIdentity, name = browserComputerName(), storage,
  now = Date.now, cryptoApi = globalThis.crypto, randomId = () => globalThis.crypto.randomUUID() }) {
  if (!accountIdentity?.keyId) throw refuse('Create an account before this browser can earn.', 'account_required');
  const participantId = computerIdentity.peerId, fingerprint = keyFingerprint(participantId);
  const computerName = String(name).trim().slice(0, MAX_NAME_LENGTH) || 'Browser';
  const signed = async body => ({ ...body, signature: await signAsParticipant(computerIdentity, body.schema, body) });
  const pairing = await call('POST', '/v1/fleet/pairings', {});
  try {
    const claimed = await call('POST', '/v1/fleet/join', await signed(pairingClaimBody({ code: pairing.code, participantId,
      publicJwk: computerIdentity.publicJwk, name: computerName, at: now(), nonce: randomId() })), { session: false });
    // The person is not asked to compare fingerprints here: the browser holds the key and checks it itself.
    if (claimed.fingerprint !== fingerprint) throw refuse('The account service reported another computer’s key.', 'fingerprint_mismatch');
    const grant = await createComputerGrant({ accountIdentity, computerParticipantId: participantId, computerName,
      role: 'worker', epoch: 1, issuedAt: now(), cryptoApi });
    await call('POST', `/v1/fleet/pairings/${pairing.id}/confirm`, { fingerprint, grant });
    const settings = await call('POST', '/v1/fleet/join/status', await signed(pairingPollBody({ pairingId: pairing.id, participantId,
      at: now(), nonce: randomId() })), { session: false });
    if (settings.state !== 'confirmed') throw refuse('The account service did not confirm this browser.', 'pairing_unconfirmed');
    const enrollment = { schema: FLEET_BROWSER_COMPUTER_SCHEMA, participantId, accountKeyId: accountIdentity.keyId,
      computerId: settings.computerId, name: computerName, enrolledAt: now(), network: { serviceUrl: settings.network.serviceUrl,
        signalingUrl: settings.network.signalingUrl, roomId: settings.network.roomId, roomToken: settings.network.roomToken },
      models: (settings.models || []).map(model => ({ id: model.id, identity: model.identity })),
      maxOutputTokens: settings.policy?.maxOutputTokens };
    if (!validEnrollment(enrollment)) throw refuse('The account service sent incomplete serving settings.', 'settings_incomplete');
    profileStore(storage).setItem(FLEET_BROWSER_ENROLLMENT_KEY, JSON.stringify(enrollment));
    return enrollment;
  } catch (cause) {
    // A code this browser made and could not finish must not stay open for another computer to claim.
    await call('POST', `/v1/fleet/pairings/${pairing.id}/cancel`, {}).catch(() => { /* It expires on its own. */ });
    throw cause;
  }
}

/** Settlements this tab could not deliver yet, kept in profile storage so a reload sends them again. */
function createOutboxStorage(storage) {
  const read = () => { try { return JSON.parse(storage.getItem(OUTBOX_KEY) ?? '{}') || {}; } catch { return {}; } };
  return {
    async get(key) { const state = read(); return Object.hasOwn(state, key) ? structuredClone(state[key]) : null; },
    async set(key, value) { storage.setItem(OUTBOX_KEY, JSON.stringify({ ...read(), [key]: value })); }
  };
}

/** Whether the ledger credits this exact model build for this enrollment. */
export function isCreditedModel(enrollment, model) {
  return !!enrollment && enrollment.models.some(row => row.id === model?.id && row.identity === model?.identity);
}

/**
 * The serving side of an enrolled browser: its signed ledger client, the credit admission for one model and its
 * presence report. The caller owns the mesh and the model runtime; `stop()` ends presence only. `onRefusal` is told
 * when the ledger refuses a presence report, which is how a browser learns its key was removed from the account.
 */
export function openBrowserFleetProvider({ enrollment, identity, storage, send = (...args) => globalThis.fetch(...args), now = Date.now,
  onWarning = () => {}, onRefusal = () => {} }) {
  if (!validEnrollment(enrollment)) throw Error('This browser is not enrolled to earn service credits');
  if (identity?.peerId !== enrollment.participantId) throw Error('The enrolled computer key is not the key in this browser');
  const credits = createFleetServiceClient({ url: enrollment.network.serviceUrl, identity, send, now,
    storage: storage ? createOutboxStorage(profileStore(storage)) : null });
  let presence = null;
  return {
    credits,
    /** Admission for `model`, bounded by the smaller of the model's own output limit and the ledger's policy. */
    admission(model) {
      if (!isCreditedModel(enrollment, model)) throw Error('The ledger does not credit this model');
      const own = model.generation?.maxTokens;
      const maxTokens = Number.isSafeInteger(own) && own > 0 ? Math.min(own, enrollment.maxOutputTokens) : enrollment.maxOutputTokens;
      return createFleetExecutionAdmission({ credits, model: { ...model, generation: { ...model.generation, maxTokens } } });
    },
    /** Report this computer as serving, so other accounts' requesters are shown it. Returns the first report. */
    present() {
      presence ??= startFleetPresence({ credits, computerId: enrollment.computerId, participantId: enrollment.participantId, onWarning, onRefusal });
      return presence.first;
    },
    /** Send settlements a previous tab could not deliver. */
    reconcile: () => credits.reconcile(),
    stop() { presence?.stop(); presence = null; }
  };
}
