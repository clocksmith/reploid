/**
 * @fileoverview reploid-web's site (its entry is index.js): the public site from Cloudflare alone, one origin for the page and its API, so replo.id
 * can be served without Firebase Hosting (docs/deco-only-cutover.json, owner goals of 2026-12-21). It serves the same
 * packaged folder Firebase Hosting serves (`npm run package:hosting`, .firebase-hosting/reploid) with firebase.json's
 * redirects, rewrites and headers (hosting-routes.js) and its folder index pages, and passes the API's routes to
 * reploid-api and the fleet account service through service bindings. A page on an origin not listed in shared/config/hosted-api.json calls its API
 * on its own origin, so this origin needs no CORS. Firebase sign-in is unchanged.
 */
import firebase from '../../../firebase.json';
import hostedApi from '../../../shared/config/hosted-api.json';
import { createHostingRoutes } from './hosting-routes.js';

const routes = createHostingRoutes([].concat(firebase.hosting).find((site) => site.target === 'reploid'));
// The services behind this origin, by route: reploid-api (server/cloudflare/api/index.js ROUTE_PREFIXES, the room
// sockets included) and the fleet account service, reploid-ledger (server/fleet/ledger-edge-worker.js).
const SERVICES = [
  { binding: 'API', prefixes: ['/pool/', '/api/', '/change-control/'] },
  { binding: 'FLEET', prefixes: ['/v1/fleet/'] }
];
const serviceFor = (pathname) => SERVICES.find(({ prefixes }) => prefixes
  .some((prefix) => pathname === prefix.slice(0, -1) || pathname.startsWith(prefix)))?.binding ?? null;

/**
 * A service's routes, on this origin. A browser sends Origin on every WebSocket and on cross-site POSTs, with no
 * preflight for either: a request from another site is refused here, before the service. One from this site keeps its
 * Origin when the services know this origin (hosted-api.json's allowedOrigins, such as replo.id, whose own checks
 * read it) and goes on without it otherwise, as a same-origin request needs no CORS. A request with no Origin (a
 * script) goes on as it is.
 */
function toService(request, service, url) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return new Response('Origin not allowed', { status: 403 });
  if (!service) return Response.json({ error: 'Service unavailable' }, { status: 503, headers: { 'Retry-After': '5' } });
  if (!origin || hostedApi.allowedOrigins.includes(origin)) return service.fetch(request);
  const headers = new Headers(request.headers);
  headers.delete('Origin');
  return service.fetch(new Request(request, { headers }));
}

const fetchAsset = (env, url, pathname, method = 'GET') => {
  const target = new URL(url);
  target.pathname = pathname;
  target.search = '';
  return env.ASSETS.fetch(new Request(target, { method }));
};
// A response read only for its status: its body is let go at once.
const exists = async (env, url, pathname) => {
  const response = await fetchAsset(env, url, pathname, 'HEAD');
  await response.body?.cancel();
  return response.ok;
};
const discard = async (response) => { await response.body?.cancel(); };
const isRead = (request) => (request.method === 'GET' || request.method === 'HEAD') && !request.headers.has('Upgrade');

/** The file Firebase would serve for a path, and the path it resolved to, or a redirect to the folder's slash path. */
async function resolveFile(env, url, pathname) {
  let response = await fetchAsset(env, url, pathname);
  if (response.ok) return { response, resolved: pathname };
  await discard(response);
  if (pathname.endsWith('/')) {
    response = await fetchAsset(env, url, `${pathname}index.html`);
    if (response.ok) return { response, resolved: `${pathname}index.html` };
    await discard(response);
  } else if (await exists(env, url, `${pathname}/index.html`)) {
    // Moved within this origin only: the path is set on a copy of the URL, never parsed as a URL itself.
    const folder = new URL(url);
    folder.pathname = `${pathname}/`;
    return { redirect: { location: folder.href, status: 301 } };
  }
  const rewrite = routes.rewrite(pathname);
  if (rewrite) {
    response = await fetchAsset(env, url, rewrite);
    if (response.ok) return { response, resolved: rewrite };
    await discard(response);
  }
  response = await fetchAsset(env, url, '/404.html');
  if (response.ok) return { response: new Response(response.body, { status: 404, headers: response.headers }), resolved: '/404.html' };
  await discard(response);
  return { response: new Response('Not found', { status: 404 }), resolved: null };
}

/** Header blocks for the requested path and for the file it resolved to, as Firebase applies both. */
function withHeaders(response, pathnames) {
  const extra = [...new Set(pathnames.filter(Boolean))].flatMap((pathname) => routes.headersFor(pathname));
  if (!extra.length) return response;
  const out = new Response(response.body, response);
  for (const { key, value } of extra) out.headers.set(key, value);
  return out;
}

function redirectTo(location, status, url) {
  const response = new Response(null, { status, headers: { Location: new URL(location, url).href } });
  return withHeaders(response, [url.pathname]);
}

export async function handleSiteRequest(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const binding = serviceFor(pathname);
  // The packaged site also serves files under the services' prefixes (/pool/sdk.js, /pool/pool-config.json): a read
  // of a file the package holds is the file, as on Firebase; anything else there, and every write or socket, is the
  // service's. The check is the asset itself, so it always matches what this deploy serves.
  if (binding && !(isRead(request) && await exists(env, url, pathname))) return toService(request, env[binding], url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  const configured = routes.redirect(pathname);
  if (configured) return redirectTo(configured.location, configured.status, url);
  const { response, resolved, redirect } = await resolveFile(env, url, pathname);
  if (redirect) return redirectTo(redirect.location, redirect.status, url);
  if (request.method === 'HEAD') {
    await discard(response);
    return withHeaders(new Response(null, response), [pathname, resolved]);
  }
  return withHeaders(response, [pathname, resolved]);
}
