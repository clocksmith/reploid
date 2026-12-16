/**
 * HTTP for the hosted self-serve fleet at one stable prefix, `/v1/fleet`:
 *
 *   POST /v1/fleet                         signed fleet operations (service.js), authenticated by enrolled keys
 *   GET  /v1/fleet/client                  public settings
 *   GET  /v1/fleet/coordinator             the coordinator's public key, for checking settlement statements
 *   POST /v1/fleet/account                 create (or return) the session's account; `{ invite }` when invites are required [session]
 *   GET  /v1/fleet/account                 balance, held, debt limit, computers, open codes [session]
 *   POST /v1/fleet/pairings                a single-use pairing code                        [session]
 *   GET  /v1/fleet/pairings/:id            its state, and the claiming computer's fingerprint [session]
 *   POST /v1/fleet/pairings/:id/confirm    enroll the claiming computer's key + signed grant [session]
 *   POST /v1/fleet/pairings/:id/cancel                                                      [session]
 *   POST /v1/fleet/join                    a native host claims a code, signed by its key
 *   POST /v1/fleet/join/status             the host waits for confirmation, signed by its key
 *   GET  /v1/fleet/statement               the account's signed statement for offline checking [session]
 *   POST /v1/fleet/computers/revoke        remove one computer key from the account         [session]
 *
 * A session is a short-lived signed account root proof (`Authorization: Reploid <token>`) bound to audience,
 * HTTP method, normalized path, and SHA-256 of the raw request body, verified by `authenticate`.
 * Bodies are parsed here with a byte bound, so this handler mounts before any general body parser.
 */
import { createHash } from 'node:crypto';
import { SelfServeError } from './self-serve.js';
import { answerCoordinatorKey } from './service.js';
import { bearerToken } from '../pool/http-admission.js';
import { verifyAccountSessionProof } from '../../shared/pool/account-root-proof.js';

const REPLOID_AUTH = /^Reploid\s+([A-Za-z0-9_-]{1,2048})$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const json = (response, status, value) => {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(JSON.stringify(value));
};

function parseSessionAuth(request) {
  const header = String(request.headers.authorization || '').trim();
  const reploid = REPLOID_AUTH.exec(header);
  if (reploid) return { scheme: 'Reploid', token: reploid[1] };
  const bearer = bearerToken(request);
  return bearer ? { scheme: 'Bearer', token: bearer } : null;
}

function tryOrigin(value) {
  try { return value ? new URL(String(value)).origin : null; } catch { return null; }
}

function loopbackOriginForHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return null;
  try {
    const url = new URL(`http://${hostHeader.trim()}`);
    return LOOPBACK_HOSTS.has(url.hostname) ? url.origin : null;
  } catch { return null; }
}

function resolveAllowedAudiences(configured, request, allowLoopbackHost) {
  const allowed = new Set(configured);
  if (allowed.size === 0 && allowLoopbackHost) {
    const hostOrigin = loopbackOriginForHost(request?.headers?.host);
    if (hostOrigin) allowed.add(hostOrigin);
  }
  if (allowed.size === 0) throw Error('No allowed proof audiences configured');
  const forwardedHeader = request?.headers?.['x-reploid-forwarded-origin'];
  if (forwardedHeader !== undefined) {
    const forwarded = tryOrigin(forwardedHeader);
    if (!forwarded || !allowed.has(forwarded)) throw Error('Forwarded origin is not an allowed audience');
    return new Set([forwarded]);
  }
  return allowed;
}

/** Verify per-request ECDSA P-256 `Authorization: Reploid <proof>` sessions without Google/Firebase. */
export function rootKeySessionAuthenticator({
  audiences = [],
  now = Date.now,
  replayCache = new Map(),
  replayStore = null,
  allowLoopbackHost = false
} = {}) {
  const configured = new Set((Array.isArray(audiences) || audiences instanceof Set ? [...audiences] : [audiences])
    .map(tryOrigin).filter(Boolean));
  return Object.assign(async (token, context = {}) => {
    if (context.scheme && context.scheme !== 'Reploid') throw Error('Root-key session proof required');
    const allowed = resolveAllowedAudiences(configured, context.request, allowLoopbackHost);
    const activeReplayStore = context.replayStore ?? replayStore;
    const verified = await verifyAccountSessionProof(token, {
      audience: allowed,
      method: context.method,
      path: context.route,
      bodySha256: context.bodySha256,
      now,
      replayCache: activeReplayStore ? null : replayCache,
      replayStore: activeReplayStore
    });
    return {
      issuer: 'reploid-root-key',
      subject: verified.keyId,
      provider: 'reploid-root-key',
      verified: false,
      keyId: verified.keyId,
      fingerprint: verified.fingerprint,
      publicJwk: verified.publicJwk
    };
  }, { authMode: 'reploid-root-key' });
}

/** Firebase ID-token claims to a session. Anonymous sign-ins are accounts too, without starter debt. */
export function firebaseSessionAuthenticator(verifyIdToken) {
  return Object.assign(async token => {
    const claims = await verifyIdToken(token);
    const provider = claims?.firebase?.sign_in_provider ?? 'unknown';
    const verified = provider !== 'anonymous' && provider !== 'unknown' && (provider !== 'password' || claims.email_verified === true);
    return { issuer: claims.iss || 'firebase', subject: claims.uid || claims.sub, provider, verified };
  }, { authMode: 'firebase' });
}

/**
 * Loopback development and tests only: `test:<subject>:verified|anonymous`. The mount refuses it in production.
 */
export const testSessionAuthenticator = Object.assign(async token => {
  const match = /^test:([a-z0-9-]{1,64}):(verified|anonymous)$/.exec(token);
  if (!match) throw Error('Unrecognized test session');
  return { issuer: 'test', subject: match[1], provider: match[2] === 'verified' ? 'test-verified' : 'anonymous', verified: match[2] === 'verified' };
}, { testOnly: true, authMode: 'test' });

const sha256Buffer = buffer => createHash('sha256').update(buffer).digest('hex');

async function readBoundedPayload(request, limit) {
  if (request.body !== undefined) throw new SelfServeError('body_parsed', 'Request body was already parsed upstream', 500);
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new SelfServeError('body_too_large', 'Request too large', 413);
    chunks.push(chunk);
  }
  const raw = length ? Buffer.concat(chunks) : Buffer.alloc(0);
  if (!length) return { raw, body: {}, bodySha256: sha256Buffer(raw) };
  try {
    return { raw, body: JSON.parse(raw), bodySha256: sha256Buffer(raw) };
  } catch {
    throw new SelfServeError('body_invalid', 'Request body must be JSON');
  }
}

function createSessionResolver({ selfServe, authenticate, maxBodyBytes }) {
  const session = async (request, route, bodySha256 = sha256Buffer(Buffer.alloc(0))) => {
    const auth = parseSessionAuth(request);
    if (!auth) throw new SelfServeError('sign_in_required', 'Sign in first.', 401);
    try {
      const value = await authenticate(auth.token, {
        scheme: auth.scheme, method: request.method, route, bodySha256, request,
        replayStore: selfServe?.replayStore ?? null
      });
      if (!value?.subject) throw Error('No subject');
      return value;
    } catch (error) {
      if (error instanceof SelfServeError && error.status >= 500) throw error;
      throw new SelfServeError('sign_in_required', 'Your sign-in expired. Sign in again.', 401);
    }
  };
  const sessionWithBody = async (request, route) => {
    const payload = await readBoundedPayload(request, maxBodyBytes);
    const who = await session(request, route, payload.bodySha256);
    return { who, body: payload.body };
  };
  return { session, sessionWithBody };
}

export function createSelfServeHttpHandler({ selfServe, fleet, authenticate, coordinator = null, clientKey = request => request.socket?.remoteAddress || 'unknown',
  maxBodyBytes = 65536, fleetMaxBodyBytes = 1048576, fleetRequestsPerMinute = 600 }) {
  const fleetCounts = new Map();
  const readJson = async (request, limit = maxBodyBytes) => (await readBoundedPayload(request, limit)).body;
  const { session, sessionWithBody } = createSessionResolver({ selfServe, authenticate, maxBodyBytes });

  return async function handle(request, response) {
    const url = new URL(request.originalUrl || request.url || '/', 'http://local');
    const route = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method;
    try {
      if (route === '/v1/fleet') {
        if (method !== 'POST') throw new SelfServeError('method', 'Use POST for fleet operations', 405);
        const key = clientKey(request), minute = Math.floor(Date.now() / 60000);
        const count = fleetCounts.get(key);
        const next = count?.minute === minute ? count.count + 1 : 1;
        if (fleetCounts.size > 10000) fleetCounts.clear();
        fleetCounts.set(key, { minute, count: next });
        if (next > fleetRequestsPerMinute) throw new SelfServeError('rate_limited', 'Too many fleet requests from this network.', 429);
        return fleet.handle(request, response);
      }
      const client = clientKey(request);
      if (route === '/v1/fleet/client' && method === 'GET') return json(response, 200, selfServe.client());
      if (route === '/v1/fleet/coordinator' && method === 'GET') return answerCoordinatorKey(response, coordinator);
      if (route === '/v1/fleet/join' && method === 'POST') return json(response, 200, await selfServe.claim(await readJson(request), { client }));
      if (route === '/v1/fleet/join/status' && method === 'POST') return json(response, 200, await selfServe.poll(await readJson(request), { client }));
      if (route === '/v1/fleet/account' && method === 'POST') {
        const { who, body } = await sessionWithBody(request, route);
        return json(response, 200, await selfServe.createAccount(who, { client, invite: body?.invite }));
      }
      if (route === '/v1/fleet/account' && method === 'GET') return json(response, 200, await selfServe.account(await session(request, route)));
      if (route === '/v1/fleet/statement' && method === 'GET') return json(response, 200, selfServe.statement(await session(request, route)));
      if (route === '/v1/fleet/pairings' && method === 'POST') {
        const { who } = await sessionWithBody(request, route);
        return json(response, 200, selfServe.createPairing(who));
      }
      if (route === '/v1/fleet/computers/revoke' && method === 'POST') {
        const { who, body } = await sessionWithBody(request, route);
        return json(response, 200, await selfServe.revoke(who, body.participantId));
      }
      const pairing = /^\/v1\/fleet\/pairings\/(pair-[0-9a-f-]{36})(?:\/(confirm|cancel))?$/.exec(route);
      if (pairing) {
        const [, id, action] = pairing;
        if (!action && method === 'GET') return json(response, 200, selfServe.pairing(await session(request, route), id));
        if (action === 'confirm' && method === 'POST') {
          const { who, body } = await sessionWithBody(request, route);
          return json(response, 200, await selfServe.confirm(who, id, body));
        }
        if (action === 'cancel' && method === 'POST') {
          const { who } = await sessionWithBody(request, route);
          return json(response, 200, await selfServe.cancelPairing(who, id));
        }
      }
      throw new SelfServeError('not_found', 'Unknown fleet endpoint', 404);
    } catch (error) {
      if (response.headersSent) { response.destroy(error); return; }
      const known = error instanceof SelfServeError;
      json(response, known ? error.status : 400, { error: error.message, code: known ? error.code : 'invalid_request' });
    }
  };
}
