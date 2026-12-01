import { createConnection, createServer } from 'node:net';
import { lstat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';

export function createUpgradeGate(onChange = () => {}) {
  let draining = false;
  return {
    open: () => !draining,
    setDraining(value) { draining = value; onChange(); },
    state: () => ({ draining })
  };
}

export async function openUpgradeControl(socketPath, { gate, status }) {
  if (!path.isAbsolute(socketPath)) throw new Error('Upgrade socket requires an absolute path');
  const directory = await lstat(path.dirname(socketPath));
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077)) {
    throw new Error('Upgrade socket requires a private directory owned by the service user');
  }
  const clients = new Set();
  let drainer = null;
  const server = createServer(socket => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clients.delete(socket);
      if (drainer === socket) { drainer = null; gate.setDraining(false); }
    });
    socket.setTimeout(5000, () => socket.destroy());
    let request = '';
    socket.on('data', bytes => {
      request += bytes;
      if (request.length > 16) return socket.destroy();
      if (!request.endsWith('\n')) return;
      if (request === 'status\n') return socket.end(JSON.stringify(status()) + '\n');
      if (request !== 'drain\n' || drainer) return socket.destroy();
      socket.removeAllListeners('data');
      socket.setTimeout(0);
      drainer = socket;
      gate.setDraining(true);
      socket.write('draining\n');
    });
  });

  try {
    server.listen(socketPath);
    await once(server, 'listening');
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const current = await lstat(socketPath);
    if (!current.isSocket() || current.uid !== process.getuid()) throw error;
    const probe = createConnection(socketPath);
    try { await once(probe, 'connect'); throw error; }
    catch (cause) { if (cause.code !== 'ECONNREFUSED') throw cause; }
    finally { probe.destroy(); }
    await unlink(socketPath);
    server.listen(socketPath);
    await once(server, 'listening');
  }
  return async () => {
    for (const socket of clients) socket.destroy();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}
