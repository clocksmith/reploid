// SSH carries measurement orchestration. Model bytes, prompts and responses use the native mesh.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import fs from 'node:fs/promises';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const frame = 'reploid-inkling-control/v1 ';
const script = 'tests/fixtures/inkling-mesh-swaps.mjs';
const sources = ['inkling-mesh-swaps.mjs', 'inkling-mesh-hosts.mjs'];
export async function hostRecord() {
  const hash = createHash('sha256');
  for (const source of sources) hash.update(await fs.readFile(new URL(source, import.meta.url)));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  return { host: os.hostname(), revision: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    harnessHash: 'sha256:' + hash.digest('hex') };
}
export function sshArguments({ providerHost, providerRoot, providerNode = 'node' }) {
  assert(/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(providerHost), 'Use a known SSH host alias');
  assert(typeof providerRoot === 'string' && path.posix.isAbsolute(providerRoot) && !/[\r\n\x00]/.test(providerRoot), 'Absolute remote checkout path required');
  assert(providerNode === 'node' || path.posix.isAbsolute(providerNode) && !/[\r\n\x00]/.test(providerNode), 'Use node or an absolute remote Node path');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  return ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=12',
    providerHost, 'cd ' + quote(providerRoot) + ' && exec ' + quote(providerNode) + ' ' + script + ' --provider-stdio'];
}
export function privateAddress(address) {
  const family = isIP(address);
  if (family === 6) return /^(fc|fd)/i.test(address);
  if (family !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31 || a === 100 && b >= 64 && b <= 127;
}
export async function privateSignaling(value, resolve = lookup) {
  const url = new URL(value);
  assert(['ws:', 'wss:'].includes(url.protocol) && !url.username && !url.password && !url.hash && !url.search
    && url.pathname === '/swarm', 'Expected a private ws(s) signaling URL ending in /swarm');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await resolve(host, { all: true });
  assert(addresses.length && addresses.every(row => privateAddress(row.address)), 'Signaling must use a private LAN or tailnet address reachable from both machines');
  return url.href;
}
export function remoteProvider(config, onMessage) {
  const child = spawn('ssh', sshArguments(config), { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', error => child.emit('error', error));
  lines.on('line', line => {
    if (!line.startsWith(frame)) return;
    try { onMessage(JSON.parse(line.slice(frame.length))); }
    catch (error) { child.emit('error', error); }
  });
  return { child, send: value => child.stdin.write(JSON.stringify(value) + '\n'),
    stop: () => { if (child.stdin.writable) child.stdin.end(JSON.stringify({ op: 'stop' }) + '\n'); } };
}
export async function remoteMain(serve, validateProvider) {
  const lines = createInterface({ input: process.stdin });
  const send = value => process.stdout.write(frame + JSON.stringify(value) + '\n');
  const controller = new AbortController();
  lines.on('close', () => controller.abort());
  const iterator = lines[Symbol.asyncIterator]();
  try {
    const first = await iterator.next();
    assert(!first.done, 'Missing private start instruction');
    const { op, config } = JSON.parse(first.value);
    assert.equal(op, 'start', 'Expected private start instruction');
    await privateSignaling(config.network.signalingUrl);
    await validateProvider(config.modelDirectory, config.selection);
    const here = await hostRecord();
    assert.equal(here.revision, config.requesterHost.revision, 'Checkouts are at different revisions');
    assert.equal(here.harnessHash, config.requesterHost.harnessHash, 'Measurement harness contents differ');
    assert.notEqual(here.host, config.requesterHost.host, 'Two-host mode requires distinct hostnames');
    const cacheDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-inkling-peer-'));
    const run = serve({ ...config, cacheDirectory }, { send, signal: controller.signal, host: here })
      .finally(() => lines.close());
    try {
      const stop = iterator.next().then(next => {
        if (!next.done) assert.equal(JSON.parse(next.value).op, 'stop', 'Expected a stop instruction');
      });
      await Promise.race([run, stop]);
    } finally {
      controller.abort();
      try { await run; } finally { await fs.rm(cacheDirectory, { recursive: true, force: true }); }
    }
  } finally { lines.close(); }
}
export function writeFailure(error) {
  process.stdout.write(frame + JSON.stringify({ op: 'failed', error: error.stack || String(error) }) + '\n');
  process.exitCode = 1;
}
