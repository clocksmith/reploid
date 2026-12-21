/* global WebSocketPair */
/**
 * @fileoverview reploid-api: the hosted backend on Cloudflare at its own hostname. Firebase Hosting keeps serving the page.
 *
 * The Worker owns CORS for exactly the hosted origins in shared/config/hosted-api.json; CORS lets the
 * page read responses and is not access control, so every route keeps its own checks. Requests go to
 * one coordinator Durable Object, which runs the same Express routes over one SQLite store (single
 * writer, like Cloud Run's one instance), so the store's transactions and the in-process rate limits
 * keep the meaning they have on Cloud Run. Each peer room's relay (`/pool/peer/rooms/<room>/messages|summary`) goes
 * instead to a Durable Object of its own (PeerRoom), so rooms do not share one object's reads and load; without that
 * binding they stay on the coordinator. Relay sequences in both start at the time (peer-room-routing.js), so a client
 * keeps its cursor when its room moves between them.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { DurableObject } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import hostedApi from '../../../shared/config/hosted-api.json';
import { allowsSwarmOrigin as allowsHostedOrigin } from '../../swarm-protocol.js';
import { createSqliteFirestore } from './sqlite-firestore.js';
import { createCoordinatorApp, installJsonErrors } from './app.js';
import { createPruneSchedule, peerRoomOf, relaySequenceFloor, targetOf } from './peer-room-routing.js';
import express from 'express';
import { createPeerRoomRouter } from '../../pool/routes.js';
import { createFirestorePoolStore } from '../../pool/firebase-store.js';
import { ADAPTER_DOWNLOAD_PATH, downloadR2Adapter } from './adapter-delivery.js';
import { handleMigration } from './migration.js';

const ROUTE_PREFIXES = ['/pool/', '/api/', '/change-control/'];
const ALLOW_HEADERS = 'Authorization, Content-Type, Cache-Control, Idempotency-Key, X-Firebase-AppCheck, X-Reploid-Client-Id';
// Ephemeral collections the coordinator expires itself; Firestore kept them forever.
const PRUNE = [['rate_limits', 'expiresAt'], ['peer_room_messages', 'expiresAt']];
// Room messages live two minutes; pruning often keeps each room's reads to its own recent messages.
const PRUNE_EVERY_MS = 10 * 60 * 1000;
// A room's object waits this long for the coordinator's copy of the room, well inside the relay clients' 5 s
// request timeout (shared/pool/peer-rendezvous.js), then goes on without it.
const TAKEOVER_TIMEOUT_MS = 1500;
// Push-hint sockets one room accepts, and one address may hold there; each hibernates while idle. Beyond them,
// clients poll.
const MAX_ROOM_SOCKETS = 64;
const MAX_ROOM_SOCKETS_PER_ADDRESS = 8;
// Polled by room many times a second: read each poll's new messages from an index, not the whole collection.
const INDEXES = { peer_room_messages: [['roomId', 'relaySequence'], ['roomId', 'createdAt']] };

const routed = (pathname) => ROUTE_PREFIXES.some((prefix) => pathname === prefix.replace(/\/$/, '') || pathname.startsWith(prefix));

function corsHeaders(origin) {
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': ALLOW_HEADERS, 'Access-Control-Expose-Headers': 'Retry-After', 'Access-Control-Max-Age': '600' };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json({ service: 'reploid-api', release: env.REPLOID_RELEASE_SOURCE_REVISION || null }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const origin = request.headers.get('Origin');
    // Browsers send Origin on cross-origin requests; scripts, native hosts and webhooks usually do not.
    if (origin && !allowsHostedOrigin(origin, hostedApi)) return new Response('Origin not allowed', { status: 403 });
    const cors = origin ? corsHeaders(origin) : {};
    if (url.pathname.startsWith('/admin/')) return handleMigration(request, env);
    if (!routed(url.pathname)) return Response.json({ error: 'Not found' }, { status: 404, headers: cors });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === ADAPTER_DOWNLOAD_PATH) return downloadR2Adapter(request, env, cors);
    const headers = new Headers(request.headers);
    headers.set('X-Forwarded-For', request.headers.get('CF-Connecting-IP') || '0.0.0.0');
    const forwarded = new Request(request, { headers });
    const target = targetOf(url.pathname, env);
    if (target.error) return Response.json({ error: target.error }, { status: 400, headers: cors });
    try {
      const response = await target.stub.fetch(forwarded);
      // An accepted room socket passes through as it is; the page origin was checked above.
      if (response.webSocket) return response;
      const out = new Response(response.body, response);
      // The Worker owns CORS for responses from the coordinator.
      for (const name of ['Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'Access-Control-Allow-Methods', 'Access-Control-Allow-Headers']) out.headers.delete(name);
      for (const [name, value] of Object.entries(cors)) out.headers.set(name, value);
      return out;
    } catch {
      console.error(JSON.stringify({ event: 'coordinator-unavailable', path: url.pathname }));
      return Response.json({ error: 'Service unavailable' }, { status: 503, headers: { ...cors, 'Retry-After': '5' } });
    }
  }
};

// The Node HTTP listener is shared by the isolate; each request uses its own live
// Durable Object's app and SQLite bindings, including after the object is evicted.
const currentApp = new AsyncLocalStorage();
const listener = httpServerHandler(createServer((req, res) => currentApp.getStore()(req, res)));

/** The single coordinator: Express routes over one SQLite document store. */
export class ReploidCoordinator extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.firestore = createSqliteFirestore({ sql: ctx.storage.sql, atomically: (fn) => ctx.storage.transactionSync(fn),
      indexes: INDEXES });
    this.app = createCoordinatorApp({
      firestore: this.firestore, env, relaySequenceFloor: relaySequenceFloor(),
      runtimeBundleIdentity: { schema: 'poolday.coordinator_runtime_bundle/v1', runtimeBundleHash: env.REPLOID_RUNTIME_BUNDLE_HASH || null, files: [] },
      rtcConfig: (req, res) => this.rtcConfig(req, res)
    });
    ctx.blockConcurrencyWhile(async () => {
      if (!await ctx.storage.getAlarm()) await ctx.storage.setAlarm(Date.now() + PRUNE_EVERY_MS);
    });
  }

  // One TURN issuer: /pool/rtc-config answers from reploid-swarm's /rtc-config, with the caller's token.
  async rtcConfig(req, res) {
    if (!this.env.SWARM?.fetch) return res.status(503).json({ error: 'TURN relay is not configured', code: 'turn_not_configured' });
    const headers = { Origin: hostedApi.allowedOrigins[0] };
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    if (req.headers['x-reploid-client-id']) headers['X-Reploid-Client-Id'] = req.headers['x-reploid-client-id'];
    const upstream = await this.env.SWARM.fetch('https://reploid-swarm/rtc-config', { headers, redirect: 'manual' });
    const retryAfter = upstream.headers.get('Retry-After');
    if (retryAfter) res.set('Retry-After', retryAfter);
    res.set('Cache-Control', 'no-store');
    return res.status(upstream.status).type('application/json').send(await upstream.text());
  }

  /** A room's unexpired messages and last sequence, for the room's own object to take over (PeerRoom). */
  exportPeerRoom(roomId) {
    return createFirestorePoolStore({ firestore: this.firestore, collectionPrefix: this.env.POOL_FIRESTORE_PREFIX || '', kind: 'durable-object-sqlite' })
      .exportPeerRoom(roomId);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/admin/')) return handleMigration(request, this.env, this.firestore);
    return currentApp.run(this.app, () => listener.fetch(request, this.env, this.ctx));
  }

  async alarm() {
    const now = new Date().toISOString();
    const pruned = {};
    for (const [collection, field] of PRUNE) pruned[collection] = await this.firestore.pruneBefore(collection, field, now);
    console.log(JSON.stringify({ event: 'coordinator-pruned', ...pruned }));
    await this.ctx.storage.setAlarm(Date.now() + PRUNE_EVERY_MS);
  }
}

/**
 * One peer room's relay: the peer-room routes alone (server/pool/routes.js createPeerRoomRouter), behind the pool's
 * rate limit and admission, over this room's own SQLite store. Room messages expire as on the coordinator; the alarm
 * runs only while records remain. Rate limits count per room here, not across rooms.
 *
 * Until PEER_ROOMS_DRAIN_UNTIL (an ISO time each API deploy sets), a room's object first merges in the room's
 * unexpired messages from the coordinator, once for each deploy's window, so clients polling through a switch, or
 * back after a rollback, miss none. If the coordinator cannot answer, the room goes on with what it has rather than
 * waiting (it waits at most TAKEOVER_TIMEOUT_MS), and tries again only from a fresh instance inside the same window: sequences still rise past old cursors.
 */
export class PeerRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.firestore = createSqliteFirestore({ sql: ctx.storage.sql, atomically: (fn) => ctx.storage.transactionSync(fn), indexes: INDEXES });
    this.store = createFirestorePoolStore({ firestore: this.firestore, collectionPrefix: env.POOL_FIRESTORE_PREFIX || '',
      kind: 'durable-object-sqlite', relaySequenceFloor: relaySequenceFloor() });
    this.app = express();
    this.app.set('trust proxy', 1);
    this.app.disable('x-powered-by');
    this.app.use(express.json({ limit: env.POOL_JSON_LIMIT || '512kb' }));
    this.app.use('/pool', createPeerRoomRouter({ store: this.store }));
    installJsonErrors(this.app, 'peer-room-route-failed');
    this.schedule = createPruneSchedule({ storage: ctx.storage, everyMs: PRUNE_EVERY_MS,
      remaining: async () => { for (const [collection] of PRUNE) if (!(await this.firestore.collection(collection).limit(1).get()).empty) return true; return false; } });
  }

  // Once for each deploy's drain window (recorded under its deadline), and once for each instance at most.
  takeOver(roomId) {
    this.handover ??= (async () => {
      const window = this.env.PEER_ROOMS_DRAIN_UNTIL || '';
      if (!(Date.now() < Date.parse(window)) || await this.ctx.storage.get('handover') === window) return;
      try {
        let timer;
        const exported = await Promise.race([this.env.COORDINATOR.getByName('coordinator').exportPeerRoom(roomId),
          new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('coordinator export timed out')), TAKEOVER_TIMEOUT_MS); })])
          .finally(() => clearTimeout(timer));
        // A late answer is dropped: only an export that came in time is merged and recorded.
        const imported = await this.store.importPeerRoom(roomId, exported);
        await this.ctx.storage.put('handover', window);
        console.log(JSON.stringify({ event: 'peer-room-taken-over', imported }));
      } catch (error) {
        console.error(JSON.stringify({ event: 'peer-room-takeover-failed', error: String(error?.message || error) }));
      }
    })();
    return this.handover;
  }

  async fetch(request) {
    const room = peerRoomOf(new URL(request.url).pathname);
    if (!room) return Response.json({ error: 'Not found' }, { status: 404 });
    if (room.error) return Response.json({ error: room.error }, { status: 400 });
    if (room.route === 'socket') return this.openSocket(request);
    await this.takeOver(room.roomId);
    try {
      const response = await currentApp.run(this.app, () => listener.fetch(request, this.env, this.ctx));
      if (request.method === 'POST' && response.status === 201) this.wake((await response.clone().json().catch(() => null))?.message);
      return response;
    } finally {
      // Every request may write: a message, or a rate-limit count.
      await this.schedule.touch();
    }
  }

  // The room's push hints: a socket that only receives "something new", with hibernation, so an idle socket costs
  // nothing. The message list stays the source of what was said; clients read it on a hint.
  openSocket(request) {
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return Response.json({ error: 'WebSocket required' }, { status: 426 });
    }
    // The Worker sets X-Forwarded-For to the connecting address; the tag keeps the count through hibernation.
    const address = `address:${request.headers.get('X-Forwarded-For') || '0.0.0.0'}`;
    if (this.ctx.getWebSockets().length >= MAX_ROOM_SOCKETS || this.ctx.getWebSockets(address).length >= MAX_ROOM_SOCKETS_PER_ADDRESS) {
      return Response.json({ error: 'Room socket capacity reached' }, { status: 429 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [address]);
    return new Response(null, { status: 101, webSocket: client });
  }

  // A hint names the new message's sequence and sender, so a client skips what it sent or has read.
  wake(record) {
    const hint = JSON.stringify({ type: 'relay-wake', sequence: record?.relaySequence ?? null, from: record?.fromPeerId ?? null });
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(hint); } catch { /* closing; it is dropped by the runtime */ }
    }
  }

  // Clients send nothing: anything they send closes their socket, so a socket never runs the room on demand.
  webSocketMessage(socket) { socket.close(1003, 'This socket only sends'); }
  // Answer a close with a code a server may send, and release an errored socket's place.
  webSocketClose(socket, code) { try { socket.close(code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000); } catch { /* already closed */ } }
  webSocketError(socket) { try { socket.close(1011); } catch { /* already closed */ } }

  async alarm() {
    await this.schedule.fired(async () => {
      const now = new Date().toISOString();
      for (const [collection, field] of PRUNE) await this.firestore.pruneBefore(collection, field, now);
    });
  }
}
