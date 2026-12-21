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
 */
import express from 'express';
import { WebSocketServer } from 'ws';
import { peerRoomOf, relaySequenceFloor } from './peer-room-route.js';
import { createPeerRoomRouter } from './routes.js';
import { createPoolStore } from './store.js';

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

/**
 * Starts the relay on `host`:`port` (0 picks a free port) and resolves with its /pool base URL, the bound port and a
 * close. Each relay keeps its own messages, which end with it.
 */
export async function openDirectRoom({ host = '127.0.0.1', port = 0, store = createPoolStore({ relaySequenceFloor: relaySequenceFloor() }) } = {}) {
  const hints = createRoomHints(store);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));
  app.use('/pool', createPeerRoomRouter({ store: hints.store }));
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(port, host, () => resolve(listening)).once('error', reject);
  });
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
