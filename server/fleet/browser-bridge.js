import http from 'node:http';
import https from 'node:https';
import { bindExecutionRoute, requestExecutionPolicy, assertAvailableExecutionPolicy, sameExecutionBinding } from '../../shared/vendor/reploid/chat/execution-policy.js';
import { createHash, timingSafeEqual } from 'node:crypto';

const assert = (ok, message) => { if (!ok) throw Error(message); };

function normalizeBasePath(basePath = '') {
  const clean = String(basePath || '').replace(/\/+$/, '');
  assert(clean === '' || (/^\/[A-Za-z0-9/_-]+$/.test(clean) && !clean.includes('//')
    && !clean.split('/').some(part => part === '.' || part === '..')), 'Clean browser bridge path prefix required');
  return clean;
}

/** Explicitly paired access to an owner-operated native requester over loopback or TLS/bound-tunnel HTTPS.
 * The pairing secret authorizes delegation to this host's enrolled private pool;
 * it never exposes the signing identity, room credential, file paths or raw config. */
/** `claim` (optional) hands the pairing secret once to an allowed origin that presents the account pairing code this
 * host joined with (`join.js`): `{ codeDigest: sha256 hex of the code, expiresAt }`. Five wrong codes close it. */
export function createFleetBrowserBridgeHandler({ host, token, origins, basePath = '', maxBodyBytes = 262144, maxConcurrent = 8, maxSeenAttempts = 10000,
  claim = null, now = Date.now, stopGraceMs = 250 }) {
  assert(claim === null || /^[a-f0-9]{64}$/.test(claim.codeDigest) && Number.isSafeInteger(claim.expiresAt), 'Pairing claim needs a code digest and expiry');
  let claimOpen = claim !== null, claimFailures = 0;
  assert(typeof token === 'string' && token.length >= 32, 'Strong pairing secret required');
  assert(Array.isArray(origins) && origins.length && origins.every(origin => new URL(origin).origin === origin), 'Exact allowed browser origins required');
  assert(Number.isSafeInteger(maxSeenAttempts) && maxSeenAttempts >= maxConcurrent, 'Positive replay window required');
  const prefix = normalizeBasePath(basePath);
  const pending = new Map(), seen = new Set();
  const authenticate = request => {
    const received = Buffer.from(request.headers.authorization || ''), expected = Buffer.from(`Bearer ${token}`);
    return received.length === expected.length && timingSafeEqual(received, expected);
  };
  const handle = async (request, response) => {
    let attemptId = null;
    try {
      assert(origins.includes(request.headers.origin), 'Browser origin is not paired');
      response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
      if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
      const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
      if (request.method === 'POST' && pathname === `${prefix}/claim`) {
        let length = 0; const chunks = [];
        for await (const chunk of request) { length += chunk.length; assert(length <= 1024, 'Request exceeds browser bridge limit'); chunks.push(chunk); }
        const code = String(JSON.parse(Buffer.concat(chunks) || '{}').code || '').toUpperCase();
        assert(claimOpen && now() <= claim.expiresAt, 'This host is no longer waiting for a browser; enter its pairing secret instead');
        const received = Buffer.from(createHash('sha256').update(code).digest('hex')), expected = Buffer.from(claim.codeDigest);
        if (!timingSafeEqual(received, expected)) {
          if (++claimFailures >= 5) claimOpen = false;
          throw Error('That pairing code is not the one this host joined with');
        }
        claimOpen = false;
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ token })); return;
      }
      assert(request.method === 'POST' && authenticate(request), 'Pair this browser with the native host first');
      assert(!prefix || pathname.startsWith(prefix + '/'), 'Unknown browser bridge operation');
      const routePath = prefix ? pathname.slice(prefix.length) : pathname;
      let length = 0; const chunks = [];
      for await (const chunk of request) { length += chunk.length; assert(length <= maxBodyBytes, 'Request exceeds browser bridge limit'); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks));
      const receivedAt = Date.now();
      if (routePath === '/state') {
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await host.browserState())); return;
      }
      if (routePath === '/receipt') {
        assert(typeof body.id === 'string' && body.id.length < 512, 'Receipt identity required');
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await host.receipt(body.id))); return;
      }
      if (routePath === '/trade') {
        // One request's signed settlement records and the ledger's record of it, for the person to save and check.
        // `format: "records"` is the records-only file for an outsider, with the coordinator's statement.
        assert(typeof body.id === 'string' && body.id.length < 512 && typeof host.tradeRecords === 'function', 'Receipt identity required');
        assert(body.format === undefined || ['receipt', 'records'].includes(body.format), 'Trade format must be receipt or records');
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(body.format === undefined ? await host.tradeRecords(body.id) : await host.tradeRecords(body.id, { format: body.format }))); return;
      }
      if (routePath === '/trades') {
        // The reservations this host holds signed records for on its disk, most recently saved first.
        assert(typeof host.trades === 'function', 'Trade records are not available on this host');
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ trades: await host.trades() })); return;
      }
      if (routePath === '/accounts') {
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await host.balances())); return;
      }
      if (routePath === '/statement') {
        // This requester's own account journal with each entry's terms, outcome and signed evidence (credit-statement.js).
        assert(typeof host.statement === 'function', 'Statements are not available on this host');
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await host.statement())); return;
      }
      if (routePath === '/cancel') {
        assert(pending.has(body.attemptId), 'No active bridge request');
        // The person's Stop: signed by the requester, so the hold settles now rather than at its release window.
        host.cancel(body.attemptId, { stop: true }); response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ status: 'stopping' })); return;
      }
      if (routePath === '/recover') {
        assert(typeof host.recover === 'function', 'Recovery is not configured on this host');
        assert(typeof body.reservationId === 'string' && body.reservationId.length > 0 && body.reservationId.length < 512
          && Array.isArray(body.messages) && body.messages.length > 0
          && body.messages.every(row => ['user', 'assistant', 'system'].includes(row.role) && typeof row.content === 'string'),
        'Bound reservation and original messages required');
        const state = await host.browserState();
        assert(state.privacyProtocol === 'reploid.paired-route/v3' && body.poolIdentity === state.poolIdentity,
          'Current paired route required for recovery');
        assert(body.privacyBinding, 'Original execution binding required for recovery');
        const { binding: reservation } = await host.receipt(body.reservationId) ?? {};
        assert(reservation?.consumer === state.requester.participantId, 'Recovery reservation belongs to another coordinator');
        const model = { id: reservation.model.id, identity: reservation.model.identity,
          adapters: (reservation.model.adapterIdentities || []).map(identity => ({ identity })),
          ...(reservation.mode === 'partition' ? { partition: true } : {}) };
        const route = body.privacyBinding.route;
        const workers = reservation.providers.map(provider => provider.participantId);
        const expected = new Set([reservation.consumer, ...workers]);
        assert(route?.hops?.length === expected.size && new Set(route.hops.map(hop => hop.recipient)).size === expected.size
          && route.hops.every(hop => hop.placement === 'remote' && expected.has(hop.recipient)),
        'Recovery binding does not cover the original coordinator and workers');
        const executionRoute = reservation.mode === 'partition' ? reservation.route?.route
          : { schema: 'reploid.paired-whole-route/v1', requester: reservation.consumer, providerIdentity: workers[0] };
        assert(executionRoute && sameExecutionBinding(executionRoute, route.route), 'Recovery attempted to substitute the original route');
        const checked = await bindExecutionRoute({ model, privacy: body.privacyBinding.policy }, route);
        assert(sameExecutionBinding(checked, body.privacyBinding), 'Original recovery binding is not current');
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(await host.recover({
          reservationId: body.reservationId,
          messages: body.messages,
          ...(typeof body.providerId === 'string' && body.providerId.length <= 256 ? { providerId: body.providerId } : {})
        })));
        return;
      }
      assert(routePath === '/generate', 'Unknown browser bridge operation');
      assert(typeof body.attemptId === 'string' && body.attemptId.length <= 128 && typeof body.threadId === 'string'
        && body.threadId.length <= 128 && Array.isArray(body.messages) && body.messages.length > 0
        && body.messages.every(row => ['user', 'assistant', 'system'].includes(row.role) && typeof row.content === 'string'), 'Invalid conversation request');
      // Optional, per request: send only to a contributor that signs the settlement records, and refuse before any
      // hold or disclosure otherwise (requester.js). The host's own `requireVerifiableCharge` setting applies either way.
      assert(body.verifiableCharge === undefined || body.verifiableCharge === 'required', 'verifiableCharge may only be "required"');
      const privacy = assertAvailableExecutionPolicy(requestExecutionPolicy(body));
      assert(body.privacyBinding, 'Paired execution binding required');
      const state = await host.browserState();
      const requestedAdapters = JSON.stringify(body.model?.adapterIdentities ?? body.model?.adapters?.map(a => a.identity) ?? []);
      const model = state.models.find(row => row.id === body.model?.id && row.identity === body.model?.identity
        && JSON.stringify((row.adapters || []).map(a => a.identity)) === requestedAdapters);
      assert(model && ['ready', 'busy'].includes(model.availability), 'No private computer is ready for this model');
      assert(body.poolIdentity === state.poolIdentity, 'Private computer enrollment changed; reconnect before sending');
      assert(state.privacyProtocol === 'reploid.paired-route/v3', 'Paired execution requires current exact-route preflight');
      const selected = model.executionRoutes?.find(item => sameExecutionBinding(item.route, body.privacyBinding.route));
      assert(selected, 'Paired route changed; refresh before sending');
      const selectedModel = structuredClone(selected.selection);
      const expected = new Set([state.requester.participantId, ...(selectedModel.partition?.schema === 'reploid.partition-selection/v2'
        ? selectedModel.partition.route.stages.map(stage => stage.participantId)
        : [selected.route.route?.providerIdentity])]);
      const enrolled = new Set(state.computers.flatMap(row => row.participantIds));
      enrolled.add(state.requester.participantId);
      assert([...expected].every(id => typeof id === 'string' && enrolled.has(id))
        && selected.route.hops.length === expected.size
        && new Set(selected.route.hops.map(hop => hop.recipient)).size === expected.size
        && selected.route.hops.every(hop => hop.placement === 'remote' && expected.has(hop.recipient)),
      'Paired route recipient set is incomplete or changed');
      const privacyBinding = await bindExecutionRoute({ model: selectedModel, privacy }, selected.route);
      assert(sameExecutionBinding(privacyBinding, body.privacyBinding), 'Paired execution binding mismatch');
      assert(pending.size < maxConcurrent && !seen.has(body.attemptId), 'Request already used or bridge limit reached');
      while (seen.size >= maxSeenAttempts) {
        const oldest = [...seen].find(id => !pending.has(id));
        assert(oldest !== undefined, 'Request already used or bridge limit reached');
        seen.delete(oldest);
      }
      attemptId = body.attemptId; seen.add(attemptId); pending.set(attemptId, Promise.resolve());
      // Sources, adapters and generation settings remain native-owner decisions.
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      const emit = event => { if (!response.destroyed) response.write(JSON.stringify(event) + '\n'); };
      // This host's clock at each step, so the browser can say where the time before the first character went.
      const step = (name, at = Date.now()) => emit({ timing: { step: name, at } });
      step('host-received', receivedAt); step('route-checked');
      // A person's Stop reaches this host twice: the page posts /cancel and also aborts this stream, and the stream's
      // close usually lands first. Ending the request on the close would end it as a lost page, with no stop signed
      // by the requester. So a close waits briefly for the /cancel that names it; a closed page has none and ends here.
      response.on('close', () => {
        const lost = setTimeout(() => { if (pending.has(attemptId)) host.cancel(attemptId); }, stopGraceMs);
        lost.unref?.();
      });
      let lastAdmission = null, firstDelta = true;
      const operation = host.generate(
        { threadId: body.threadId, attemptId, model: selectedModel, messages: body.messages,
          ...(body.acceptedAdapterFee !== undefined ? { acceptedAdapterFee: body.acceptedAdapterFee } : {}),
          privacy, privacyBinding, ...(body.verifiableCharge === 'required' ? { verifiableCharge: 'required' } : {}) },
        delta => { if (firstDelta) { firstDelta = false; step('first-delta'); } emit({ delta }); },
        disclosure => {
          const route = disclosure.route;
          emit({ status: 'executing', execution: { provider: 'peer', placement: route ? 'ordered-layer-partition' : 'peer-whole-request',
            ...(route ? { identity: { schema: 'reploid.partition-attempt/v2', route, requesterId: state.requester.participantId, threadId: body.threadId, attemptId } }
              : { peerId: disclosure.recipientIdentity }),
            ...(lastAdmission ? { admission: lastAdmission } : {}),
            serviceCredit: { status: 'pending', id: `service:${state.requester.participantId}:${route ? attemptId : disclosure.requestId}` } } });
        },
        admission => {
          lastAdmission = admission;
          if (admission?.status === 'queued') emit({ status: 'queued', execution: { admission } });
        },
        { onReservation: () => step('credit-reserved') }
      );
      pending.set(attemptId, operation);
      try { emit({ result: await operation }); }
      catch (error) { emit({ error: error.message, ...(typeof error.code === 'string' ? { code: error.code } : {}), serviceCredit: error.serviceCredit || null,
        ...(error.disconnect ? { disconnect: error.disconnect } : {}) }); }
      finally { pending.delete(attemptId); response.end(); }
    } catch (error) {
      if (attemptId) pending.delete(attemptId);
      if (!response.headersSent) response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    }
  };
  return {
    prefix,
    handle,
    async close() {
      for (const id of pending.keys()) host.cancel(id);
      await Promise.allSettled([...pending.values()]);
    }
  };
}

export async function startFleetBrowserBridge({ host, token, origins, listenHost = '127.0.0.1', port = 0, tls = null, basePath = '', maxBodyBytes = 262144, maxConcurrent = 8, maxSeenAttempts = 10000, claim = null, stopGraceMs = undefined }) {
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(listenHost);
  assert(loopback || Boolean(tls?.key && tls?.cert), 'Non-loopback browser bridge requires TLS');
  const bridge = createFleetBrowserBridgeHandler({ host, token, origins, basePath, maxBodyBytes, maxConcurrent, maxSeenAttempts, claim,
    ...(stopGraceMs === undefined ? {} : { stopGraceMs }) });
  const server = tls ? https.createServer(tls, bridge.handle) : http.createServer(bridge.handle);
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, listenHost, resolve); });
  const hostText = listenHost.includes(':') ? `[${listenHost}]` : listenHost;
  return {
    url: `${tls ? 'https' : 'http'}://${hostText}:${server.address().port}${bridge.prefix}`,
    async close() {
      await bridge.close();
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
  };
}
