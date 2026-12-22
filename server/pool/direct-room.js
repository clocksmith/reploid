/**
 * A peer-room relay this computer serves itself, so computers it was paired with reach it at a saved address with no
 * coordinator running (docs/deco-only-cutover.md, gate 2). It holds rendezvous metadata only, in memory, like any room
 * relay; every message in it is still signed and checked by the peers. Serve it on an address the paired computers
 * can reach, such as the LAN or an owned overlay network.
 *
 * It serves the same push hints as the hosted relay's room objects (server/cloudflare/api/index.js PeerRoom): a
 * WebSocket at /pool/peer/rooms/<room>/socket that sends `{ type: 'relay-wake', sequence, from }` for each message the
 * room accepts, so paired computers read on a hint instead of polling every second (shared/pool/peer-room-wake.js).
 * Its relay sequences start at the time, as the hosted relay's do, so a paired computer polling through a restart of
 * this relay keeps its cursor.
 *
 * It answers a room's own routes and nothing else, over plain node:http: this relay ships in the npm package, which
 * carries neither Express nor the coordinator.
 */
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { resolvePoolRateLimits } from '../../shared/pool/config-contract.js';
import { POOL_CONFIG } from './config.js';
import { createPoolRateLimiter } from './http-admission.js';
import { registerPeerRoomRelay } from './peer-room-relay.js';
import { peerRoomOf, relaySequenceFloor } from './peer-room-route.js';
import { createPeerRoomStore, createRateLimitCounter } from './peer-room-store.js';

const MAX_REQUEST_BYTES = 512 * 1024;

// The hosted relay's limits for one room's sockets, and for one address there.
const MAX_ROOM_SOCKETS = 64;
const MAX_ROOM_SOCKETS_PER_ADDRESS = 8;

/** The room's sockets, and a store whose accepted messages send a hint to that room's sockets. */
function createRoomHints(store) {
  const rooms = new Map();
  // Defined, not assigned, so a frozen store works too.
  const hinting = Object.create(store, { appendPeerRoomMessage: { value: async (roomId, message) => {
    const record = await store.appendPeerRoomMessage(roomId, message);
    const hint = JSON.stringify({ type: 'relay-wake', sequence: record?.relaySequence ?? null, from: record?.fromPeerId ?? null });
    for (const socket of rooms.get(String(roomId).trim()) || []) {
      if (socket.readyState === 1) socket.send(hint, () => {});
    }
    return record;
  } } });
  return { rooms, store: hinting };
}

const roomMemory = () => ({ ...createRateLimitCounter(), ...createPeerRoomStore({ relaySequenceFloor: relaySequenceFloor() }) });
const refusal = (status, message) => Object.assign(new Error(message), { status });

/** The JSON a request carries, as Express's reader takes it: another content type, or no body, reads as an empty object. */
async function readJson(request) {
  if (!/^application\/json\s*(;|$)/i.test(request.headers['content-type'] || '')) return {};
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST_BYTES) throw refusal(413, 'request entity too large');
    chunks.push(chunk);
  }
  if (!bytes) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw refusal(400, 'invalid JSON'); }
}

/** Answers one room's routes, behind the pool's per-address rate limit. */
function createRoomHandler(store) {
  const routes = new Map();
  const keep = method => (route, handler) => routes.set(`${method} ${route.split('/').at(-1)}`, handler);
  registerPeerRoomRelay({ get: keep('GET'), post: keep('POST') }, { store });
  const limited = createPoolRateLimiter({ store, scope: 'address', limits: resolvePoolRateLimits(POOL_CONFIG.admission?.rateLimits).address });
  const answer = async (request, response) => {
    let url;
    try { url = new URL(request.url, 'http://relay'); } catch { throw refusal(400, 'invalid request address'); }
    const room = peerRoomOf(url.pathname);
    if (room?.error) throw refusal(400, room.error);
    const handler = room && routes.get(`${request.method} ${room.route}`);
    if (!handler) throw refusal(404, 'not found');
    Object.assign(request, { path: url.pathname, ip: request.socket.remoteAddress, params: { roomId: room.roomId }, query: Object.fromEntries(url.searchParams) });
    let admitted = false;
    await limited(request, response, () => { admitted = true; });
    if (!admitted) return;
    request.body = request.method === 'POST' ? await readJson(request) : {};
    await new Promise((resolve, reject) => { response.once('close', resolve); handler(request, response, reject); });
  };
  return (request, response) => {
    response.status = code => { response.statusCode = code; return response; };
    response.json = body => { response.setHeader('Content-Type', 'application/json; charset=utf-8'); response.end(JSON.stringify(body)); return response; };
    answer(request, response).catch(error => {
      if (response.headersSent) { response.destroy(); return; }
      // What is left of a refused request is not read: the connection closes after the answer.
      response.setHeader('Connection', 'close');
      response.status(error.status || 500).json({ error: error.status ? error.message : 'room relay failed' });
    });
  };
}

/**
 * Starts the relay on `host`:`port` (0 picks a free port) and resolves with its /pool base URL, the bound port and a
 * close. Each relay keeps its own messages, which end with it.
 */
export async function openDirectRoom({ host = '127.0.0.1', port = 0, store = roomMemory() } = {}) {
  const hints = createRoomHints(store);
  const server = http.createServer(createRoomHandler(hints.store));
  await new Promise((resolve, reject) => { server.once('error', reject).listen(port, host, resolve); });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const roomSockets = (roomId) => hints.rooms.get(roomId) || new Set();
  server.on('upgrade', (request, socket, head) => {
    // Past this point the HTTP server no longer handles this socket's errors.
    socket.on('error', () => socket.destroy());
    const refuse = (status, reason) => {
      if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    let pathname;
    try { pathname = new URL(request.url, 'http://relay').pathname; } catch { return refuse(400, 'Bad Request'); }
    const room = peerRoomOf(pathname);
    if (room?.route !== 'socket') return refuse(room?.error ? 400 : 404, room?.error ? 'Bad Request' : 'Not Found');
    if (request.method !== 'GET' || request.headers.upgrade?.toLowerCase() !== 'websocket') return refuse(426, 'Upgrade Required');
    const address = request.socket.remoteAddress || 'unknown';
    const full = () => {
      const members = roomSockets(room.roomId);
      return members.size >= MAX_ROOM_SOCKETS || [...members].filter(member => member.address === address).length >= MAX_ROOM_SOCKETS_PER_ADDRESS;
    };
    if (full()) return refuse(429, 'Too Many Requests');
    sockets.handleUpgrade(request, socket, head, (ws) => {
      if (full()) return ws.close(1013, 'Room socket capacity reached');
      const members = roomSockets(room.roomId);
      ws.address = address;
      members.add(ws);
      hints.rooms.set(room.roomId, members);
      // Clients send nothing; anything they send closes their socket.
      ws.on('message', () => ws.close(1003, 'This socket only sends'));
      ws.on('close', () => {
        members.delete(ws);
        if (!members.size) hints.rooms.delete(room.roomId);
      });
      ws.on('error', () => ws.terminate());
    });
  });
  const { port: bound } = server.address();
  const shown = host.includes(':') ? `[${host}]` : host;
  return {
    baseUrl: `http://${shown}:${bound}/pool`, port: bound,
    close: () => new Promise(resolve => {
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      server.closeAllConnections?.();
      server.close(() => resolve());
    })
  };
}
