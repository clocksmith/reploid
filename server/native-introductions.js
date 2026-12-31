/**
 * How the owner's own computers find each other while the signaling server cannot be reached (docs/native-participant.json).
 * One file names who may enter the room through this computer, and through which computers this one may enter:
 *
 *   { "listen": { "host": "127.0.0.1", "port": 8790, "participants": ["peer:..."] },
 *     "routes": [{ "id": "desk", "url": "wss://...", "participantId": "peer:..." }] }
 *
 * The endpoint listens on this computer alone; another computer reaches it through a TLS proxy or a forwarded port.
 * Only signed contacts and sealed negotiation records cross an endpoint (packages/reploid/src/transport/introduction-bootstrap.js).
 * Being introduced opens a connection; it grants no compute, files or prompts.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createIntroductionEndpointSession, createWebSocketIntroductionRoute,
  introductionPolicy as limits } from '../packages/reploid/src/transport/index.js';
import { isParticipantId } from '../packages/reploid/src/contracts/computer-records.js';
import { requireValue } from './native-host-utils.js';

const MAX_SESSIONS = 8;
const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];
const only = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));

export async function readNativeIntroductions(file, { WebSocket } = {}) {
  let input;
  try { input = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { throw new Error(`Introductions file could not be read: ${error.message}`); }
  requireValue(only(input, ['listen', 'routes']) && (input.listen || input.routes), 'Introductions file needs "listen", "routes" or both');
  const { listen = null, routes = [] } = input;
  requireValue(listen === null || only(listen, ['host', 'port', 'participants']) && LOOPBACK.includes(listen.host)
    && Number.isSafeInteger(listen.port) && listen.port >= 0 && listen.port < 65536
    && Array.isArray(listen.participants) && listen.participants.length > 0 && listen.participants.every(isParticipantId),
  'Introductions "listen" needs a loopback host, a port and the participant IDs it answers');
  requireValue(Array.isArray(routes) && routes.length <= limits.maxBootstrapRoutes && new Set(routes.map(route => route?.id)).size === routes.length
    && routes.every(route => only(route, ['id', 'url', 'participantId']) && typeof route.id === 'string' && route.id && isParticipantId(route.participantId)),
  `Introductions "routes" needs at most ${limits.maxBootstrapRoutes} entries, each with its own id, a url and a participantId`);
  return { listen, routes: routes.map(({ id, url, participantId }) =>
    createWebSocketIntroductionRoute({ id, url, expectedParticipantId: participantId, ...(WebSocket ? { WebSocket } : {}) })) };
}

/** The verified public contacts of the last connections. A missing or damaged file only loses the order of the routes. */
export function createIntroductionContactStore(file) {
  return {
    async load() { try { const saved = JSON.parse(await readFile(file, 'utf8')); return Array.isArray(saved) ? saved.slice(0, limits.maxBootstrapRoutes) : []; } catch { return []; } },
    async save(records) {
      await writeFile(file + '.new', JSON.stringify(records), { mode: 0o600 });
      await rename(file + '.new', file);
    }
  };
}

/** Answers the named participants only. `getIntroductions` returns the live transport's, or null while it is closed. */
export async function openIntroductionEndpoint({ listen, getIntroductions, onError = () => {} }) {
  const { WebSocketServer } = await import('ws');
  const server = new WebSocketServer({ host: listen.host, port: listen.port, maxPayload: limits.maxMessageBytes, perMessageDeflate: false });
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  server.on('error', onError);
  server.on('connection', socket => {
    if (server.clients.size > MAX_SESSIONS) return socket.close(1013, 'busy');
    const timer = setTimeout(() => socket.close(1008, 'expired'), limits.messageTtlMs);
    const session = createIntroductionEndpointSession({ getIntroductions, participants: listen.participants,
      send: value => { if (socket.readyState !== socket.OPEN) return false; socket.send(JSON.stringify(value)); return true; } });
    socket.on('message', (data, binary) => {
      session.receive(binary ? null : data.toString('utf8')).catch(error => {
        if (socket.readyState === socket.OPEN) onError(error);
        socket.close(1008, 'refused');
      });
    });
    socket.on('close', () => clearTimeout(timer));
    socket.on('error', onError);
  });
  return Object.freeze({
    port: server.address().port,
    close: () => new Promise(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); })
  });
}
