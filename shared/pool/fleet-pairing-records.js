/**
 * The signed records a computer sends to pair with a service-credit account, for a native host (server/fleet/join.js)
 * or a browser that enrolls its own key (shared/host/fleet-browser-computer.js). The account service
 * (server/fleet/self-serve.js) verifies them.
 */
export const PAIRING_CLAIM_SCHEMA = 'reploid.fleet-pairing-claim/v1';
export const PAIRING_POLL_SCHEMA = 'reploid.fleet-pairing-poll/v1';
export const PAIRING_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
export const ACCOUNT_KEY_ID_PATTERN = /^key:[0-9a-f]{24}$/;
/** The page and service a computer assumes when `join` is given no `--service`. */
export const DEFAULT_SERVICE_ORIGIN = 'https://replo.id';

/** Normalize what a person types: case, spaces and a missing dash do not matter. */
export function normalizePairingCode(value) {
  const compact = String(value ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  const code = compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
  return PAIRING_CODE_PATTERN.test(code) ? code : null;
}

/** What the computer prints and the browser shows before the person confirms: eight characters of the key's ID. */
export function keyFingerprint(participantId) {
  const hex = String(participantId).replace(/^peer:/, '').toUpperCase();
  if (!/^[0-9A-F]{8,}$/.test(hex)) throw Error('Participant identity required');
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
}

/** The signed body a computer sends to claim a code. */
export const pairingClaimBody = ({ code, participantId, publicJwk, name, bridgePort = null, at, nonce }) => ({
  schema: PAIRING_CLAIM_SCHEMA, code, participantId, publicJwk, name, bridgePort, at, nonce
});

/** The signed body a computer sends while it waits for the person to confirm. */
export const pairingPollBody = ({ pairingId, participantId, at, nonce }) => ({ schema: PAIRING_POLL_SCHEMA, pairingId, participantId, at, nonce });
