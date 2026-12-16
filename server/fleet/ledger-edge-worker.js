/**
 * Public HTTPS front for one separately run fleet ledger, reached over a Workers VPC binding to a Cloudflare Tunnel
 * that has no public hostname. Callers hold no tunnel credential and no service token: the link lives only in this
 * Worker's `LEDGER` binding. The ledger behind it is either the operator ledger (service.js) or the self-serve one
 * (self-serve-http.js); a route the ledger does not serve is the ledger's own 404.
 *
 * Off unless the `LEDGER_ROUTE` var is "enabled": disabled, every request is a JSON 404 and nothing reaches the
 * binding. Enabled, only LEDGER_ROUTES and the pairing routes pass, matched on the exact path with no query:
 *   signed     POST /v1/fleet                  signed fleet operations (checked by the ledger: schema, clock, enrollment, signature)
 *   public     GET  /v1/fleet/coordinator      the coordinator's public key
 *   computer   POST /v1/fleet/join, /join/status   a computer claiming a pairing code, signed by its key
 *   page       GET  /v1/fleet/client           published self-serve settings
 *   session    /v1/fleet/account, /statement, /pairings[/:id[/confirm|/cancel]], /computers/revoke
 * Everything else is answered here. POST bodies must be JSON objects within the route's size bound and are forwarded
 * byte for byte. Nothing from the caller's headers is passed on except, on session routes, the `Authorization:
 * Reploid <proof>` root-key session proof (or legacy `Bearer` token), which the ledger verifies; this Worker checks
 * only its shape and forwards the Worker's own origin in `x-reploid-forwarded-origin`. The caller's address goes to
 * the ledger as X-Forwarded-For, set here from the edge-reported address, never from what the caller sent, so the
 * ledger's per-network limits see real networks. Requests are rate limited per edge-reported client address, per
 * participant (signed and computer routes) and in total, by three Workers rate limiting bindings whose limits are
 * set in the deploy config and must equal RATE_LIMITS. Those bindings count per Cloudflare location and are not
 * exact; they make no Durable Object or Worker request, so limiting spends none of the account's request quota
 * and no single object stands in front of every ledger request. The ledger keeps its own exact limits. A missing
 * or failing limiter refuses. A ledger that is stopped, locked or unreachable is a plain 503 naming no upstream.
 *
 * CORS is sent only on page and session routes, and only to the exact origins in the `LEDGER_PAGE_ORIGINS` var
 * (comma separated). A request on those routes that names any other Origin is refused. CORS is not access
 * control: the sign-in token is. The signed, public and computer routes never send CORS headers.
 */
const SIGNED = 'signed', PUBLIC = 'public', COMPUTER = 'computer', PAGE = 'page', SESSION = 'session';
export const LEDGER_ROUTES = Object.freeze({
  '/v1/fleet': { POST: SIGNED },
  '/v1/fleet/coordinator': { GET: PUBLIC },
  '/v1/fleet/join': { POST: COMPUTER },
  '/v1/fleet/join/status': { POST: COMPUTER },
  '/v1/fleet/client': { GET: PAGE },
  '/v1/fleet/account': { GET: SESSION, POST: SESSION },
  '/v1/fleet/statement': { GET: SESSION },
  '/v1/fleet/pairings': { POST: SESSION },
  '/v1/fleet/computers/revoke': { POST: SESSION }
});
const PAIRING_ROUTE = /^\/v1\/fleet\/pairings\/pair-[0-9a-f-]{36}(\/confirm|\/cancel)?$/;
export const FLEET_REQUEST_SCHEMA = 'reploid.fleet-service-request/v1';
export const MAX_BODY_BYTES = 262144;
/** Session and computer bodies are small: an invite code, a fingerprint, a signed claim. */
export const MAX_SESSION_BODY_BYTES = 65536;
export const MAX_RESPONSE_BYTES = 1048576;
export const UPSTREAM_TIMEOUT_MS = 30000;
/** Seconds per window and requests allowed in it, per bucket; the deploy config's `ratelimits` carry the same numbers. */
export const RATE_PERIOD_SECONDS = 60;
export const RATE_LIMITS = Object.freeze({ address: 240, participant: 240, total: 1200 });
/** The rate limiting binding that counts each kind of bucket. */
export const RATE_BINDINGS = Object.freeze({ address: 'LIMIT_ADDRESS', participant: 'LIMIT_PARTICIPANT', total: 'LIMIT_TOTAL' });
// The binding's VPC service decides where this lands; the origin only has to be a valid URL for the request.
const UPSTREAM_ORIGIN = 'http://127.0.0.1:18443';
const UNAVAILABLE = 'The ledger is not reachable right now (it may be stopped or locked). Try again later.';
// The ledger's own answers, passed with their JSON so the page and `join` can act on the code they carry.
const PASSED_STATUSES = new Set([200, 400, 401, 403, 404, 405, 409, 410, 413, 429, 503]);
const BEARER = /^Bearer [\x21-\x7e]{1,8192}$/;
const REPLOID_PROOF = /^Reploid [A-Za-z0-9_-]{1,2048}$/;
const validSessionAuth = value => BEARER.test(value) || REPLOID_PROOF.test(value);
const UNKNOWN = { error: 'Unknown fleet endpoint' };

function json(status, value, extra = {}) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra }
  });
}
const unavailable = cors => json(503, { error: UNAVAILABLE }, { 'retry-after': '30', ...cors });
const limited = cors => json(429, { error: 'Too many ledger requests. Slow down and retry.', code: 'rate_limited' }, { 'retry-after': String(RATE_PERIOD_SECONDS), ...cors });

/** The methods a path takes and the kind of caller each serves, or null. */
function routeFor(pathname) {
  if (Object.hasOwn(LEDGER_ROUTES, pathname)) return LEDGER_ROUTES[pathname];
  const pairing = PAIRING_ROUTE.exec(pathname);
  if (!pairing) return null;
  return pairing[1] ? { POST: SESSION } : { GET: SESSION };
}

/** CORS headers for a page or session route: none without an Origin, null for an Origin that is not allowed. */
function corsFor(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const origins = String(env.LEDGER_PAGE_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  return origins.includes(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : null;
}

/**
 * The bounded JSON body of a POST and the participant it names, or the Response that refuses it. Signed bodies are
 * fleet request envelopes; computer bodies name the claiming key; session bodies are any JSON object.
 */
async function readPost(request, kind) {
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return json(415, { error: 'Fleet requests must be application/json' });
  }
  const limit = kind === SIGNED ? MAX_BODY_BYTES : MAX_SESSION_BODY_BYTES;
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return json(413, { error: 'Fleet request too large' });
  const body = await readBounded(request.body, limit);
  if (!body) return json(413, { error: 'Fleet request too large' });
  let value = null;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { value = null; }
  const invalid = () => json(400, { error: 'Invalid fleet request' });
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  if (kind === SESSION) return { body, participantId: null };
  if (kind === SIGNED && value.schema !== FLEET_REQUEST_SCHEMA) return invalid();
  if (typeof value.participantId !== 'string' || !value.participantId || value.participantId.length > 256) return invalid();
  return { body, participantId: value.participantId };
}

async function readBounded(stream, limit) {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader(), chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** True when the bucket's limiter allows one more request. A missing or failing limiter refuses (fails closed). */
async function allowed(env, kind, key) {
  const limiter = env[RATE_BINDINGS[kind]];
  if (typeof limiter?.limit !== 'function') return false;
  try { return (await limiter.limit({ key })).success === true; } catch { return false; }
}

export default {
  async fetch(request, env) {
    if (env?.LEDGER_ROUTE !== 'enabled') return json(404, UNKNOWN);
    let url;
    try { url = new URL(request.url); } catch { return json(404, UNKNOWN); }
    const methods = url.search === '' ? routeFor(url.pathname) : null;
    if (!methods) return json(404, UNKNOWN);
    const allow = Object.keys(methods).join(', ');
    const browser = Object.values(methods).some(kind => kind === PAGE || kind === SESSION);
    const cors = browser ? corsFor(request, env) : {};
    if (!cors) return json(403, { error: 'This page may not use the account service.', code: 'origin_not_allowed' });
    if (request.method === 'OPTIONS' && cors.vary) {
      return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': allow,
        'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '600' } });
    }
    const kind = methods[request.method];
    if (!kind) return json(405, { error: `Use ${allow} for this fleet endpoint` }, { allow, ...cors });
    if (typeof env.LEDGER?.fetch !== 'function') return unavailable(cors);
    const address = request.headers.get('cf-connecting-ip') || '';
    if (!await allowed(env, 'address', address || 'unknown')) return limited(cors);

    const headers = { accept: 'application/json', ...(address ? { 'x-forwarded-for': address } : {}) };
    if (kind === SESSION) {
      const authorization = request.headers.get('authorization') || '';
      if (!validSessionAuth(authorization)) return json(401, { error: 'Sign in first.', code: 'sign_in_required' }, cors);
      headers.authorization = authorization;
      headers['x-reploid-forwarded-origin'] = url.origin;
    }
    let body = null;
    if (request.method === 'POST') {
      const post = await readPost(request, kind);
      if (post instanceof Response) return new Response(post.body, { status: post.status, headers: { ...Object.fromEntries(post.headers), ...cors } });
      if (post.participantId && !await allowed(env, 'participant', post.participantId)) return limited(cors);
      body = post.body;
      headers['content-type'] = 'application/json';
    }
    if (!await allowed(env, 'total', 'total')) return limited(cors);

    try {
      const upstream = await env.LEDGER.fetch(new Request(UPSTREAM_ORIGIN + url.pathname, {
        method: request.method,
        headers,
        ...(body ? { body } : {}),
        redirect: 'manual',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
      }));
      if (!PASSED_STATUSES.has(upstream.status) || !(upstream.headers.get('content-type') || '').includes('application/json')) {
        await upstream.body?.cancel().catch(() => {});
        return unavailable(cors);
      }
      const bytes = await readBounded(upstream.body, MAX_RESPONSE_BYTES);
      if (!bytes) return unavailable(cors);
      const text = new TextDecoder().decode(bytes);
      JSON.parse(text);
      return json(upstream.status, text, cors);
    } catch {
      return unavailable(cors);
    }
  }
};
