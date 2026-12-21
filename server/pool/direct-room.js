/**
 * A peer-room relay this computer serves itself, so computers it was paired with reach it at a saved address with no
 * coordinator running (docs/deco-only-cutover.md, gate 2). It holds rendezvous metadata only, in memory, like any room
 * relay; every message in it is still signed and checked by the peers. Serve it on an address the paired computers
 * can reach, such as the LAN or an owned overlay network.
 */
import express from 'express';
import { createPeerRoomRouter } from './routes.js';
import { createPoolStore } from './store.js';

/**
 * Starts the relay on `host`:`port` (0 picks a free port) and resolves with its /pool base URL, the bound port and a
 * close. Each relay keeps its own messages, which end with it.
 */
export async function openDirectRoom({ host = '127.0.0.1', port = 0, store = createPoolStore() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));
  app.use('/pool', createPeerRoomRouter({ store }));
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(port, host, () => resolve(listening)).once('error', reject);
  });
  const { port: bound } = server.address();
  const shown = host.includes(':') ? `[${host}]` : host;
  return {
    baseUrl: `http://${shown}:${bound}/pool`, port: bound,
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); })
  };
}
