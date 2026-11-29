import { allowsSwarmOrigin, discoveryNamespace } from '../swarm-protocol.js';
import bootstrap from '../../shared/config/swarm-bootstrap.json';
import { handleTurn } from './turn.js';
export { SwarmRoom } from './room.js';
export { SwarmAdmission } from './admission.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json({ service: 'reploid-swarm', release: env.RELEASE_ID, discoveryOnly: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const origin = request.headers.get('Origin');
    const enrolled = url.pathname === '/rtc-config/enrolled';
    const privateSignal = url.pathname === bootstrap.path && discoveryNamespace(url.searchParams, bootstrap)?.scope === 'private';
    const enrollmentOrigin = (enrolled || privateSignal) && !!origin && origin === env.REPLOID_ENROLLED_BROWSER_ORIGIN
      && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(origin);
    if (!enrollmentOrigin && !allowsSwarmOrigin(origin, bootstrap)) return new Response('Origin not allowed', { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store',
      'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, X-Reploid-Client-Id',
      'Access-Control-Expose-Headers': 'Retry-After' };
    if ((url.pathname === '/rtc-config' || enrolled) && request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers });
    try {
      if (url.pathname === bootstrap.path) {
        const join = discoveryNamespace(url.searchParams, bootstrap);
        if (!join) return new Response('Invalid discovery namespace', { status: 400 });
        // WebSocket upgrade uses fetch; actor admission uses RPC. Tokens never enter URLs.
        return await env.ROOMS.getByName(`${join.scope}:${join.roomId}`).fetch(request);
      }
      if (url.pathname === '/rtc-config' || enrolled) {
        const response = await handleTurn(request, env, { enrolled });
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        return response;
      }
      return new Response('Not found', { status: 404, headers });
    } catch {
      console.error(JSON.stringify({ event: 'swarm-handler-failed', path: url.pathname }));
      return Response.json({ error: 'Service unavailable' }, { status: 503, headers });
    }
  }
};
