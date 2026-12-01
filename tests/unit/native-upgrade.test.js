// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { createUpgradeGate, openUpgradeControl } from '../../server/native-upgrade-control.js';
import { runUpgrade } from '../../server/native-upgrade.js';

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function privateDirectory() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-upgrade-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
it('blocks new admissions until the private drain client disconnects', async () => {
  const dir = await privateDirectory();
  const socketPath = path.join(dir, 'c.sock');
  const gate = createUpgradeGate();
  cleanups.push(await openUpgradeControl(socketPath, { gate, status: gate.state }));
  const socket = createConnection(socketPath);
  cleanups.push(() => socket.destroy());
  socket.write('drain\n');
  expect(String((await once(socket, 'data'))[0])).toBe('draining\n');
  expect(gate.state()).toEqual({ draining: true });
  expect(gate.open()).toBe(false);
  socket.end();
  await once(socket, 'close');
  await expect.poll(gate.open).toBe(true);
});

it('rejects an unverified archive before installation and removes its staging lock', async () => {
  const dir = await privateDirectory(), archive = path.join(dir, 'invalid.tgz');
  await fs.writeFile(archive, 'unexpected archive');
  await expect(runUpgrade(['0.2.4', '--archive', archive, '--sha256', 'f'.repeat(64),
    '--root', dir, '--stage-only'])).rejects.toThrow('checksum mismatch');
  expect(await fs.readdir(path.join(dir, 'releases'))).toEqual([]);
  expect(await fs.readdir(dir)).not.toContain('upgrade.lock');
});
