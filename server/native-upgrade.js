import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { createConnection } from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const exec = promisify(execFile);
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));

export const upgradeHelp = `reploid upgrade VERSION --archive FILE --sha256 DIGEST --root DIRECTORY [--stage-only]
  [--unit USER.service] [--drain-seconds 120] [--ready-seconds 600]
The managed service launches from DIRECTORY/current and uses
--upgrade-socket DIRECTORY/control.sock. Keep identity, weights and
configuration at stable absolute paths outside each release.`;

async function stageRelease({ root, archive, sha256, version }) {
  const releases = path.join(root, 'releases');
  await fs.mkdir(releases, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(releases, version + '-'));
  try {
    // Verify a private copy, so replacing the input archive cannot change extraction.
    const copy = path.join(dir, 'delivery.tgz');
    await fs.copyFile(archive, copy);
    if (await digest(copy) !== sha256) throw Error('Native release archive checksum mismatch');
    await exec('tar', ['-xzf', copy, '-C', dir], { timeout: 120_000 });
    const release = path.join(dir, 'reploid');
    const manifest = await json(path.join(release, 'native-delivery.json'));
    const pkg = await json(path.join(release, 'package.json'));
    const lock = await json(path.join(release, 'package-lock.json'));
    if (manifest.schema !== 'reploid.native-delivery/v1' || manifest.version !== version || pkg.name !== 'reploid' || pkg.version !== version) {
      throw Error('Native delivery does not match the requested Reploid version');
    }
    const pin = lock.packages?.['node_modules/dopplerx'];
    if (manifest.runtime?.name !== 'dopplerx' || !pin?.integrity || pin.integrity !== manifest.runtime.integrity || pin.version !== manifest.runtime.version) {
      throw Error('Native delivery has an inconsistent Doppler pin');
    }
    await exec('npm', ['ci', '--no-audit', '--no-fund'], { cwd: release, timeout: 300_000 });
    const doppler = await json(path.join(release, 'node_modules/dopplerx/package.json'));
    if (doppler.name !== 'dopplerx' || doppler.version !== pin.version) throw Error('Installed Doppler differs from the verified pin');
    const { stdout } = await exec(process.execPath, [path.join(release, 'server/native-node.js'), '--version'], { timeout: 10_000 });
    if (stdout.trim() !== version) throw Error('The staged CLI reported a different version');
    await fs.unlink(copy);
    return release;
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
}

async function control(socketPath, command) {
  const socket = createConnection(socketPath);
  try {
    return await new Promise((resolve, reject) => {
      let input = '';
      socket.once('error', reject);
      socket.once('close', () => reject(Error('Upgrade control closed before responding')));
      socket.setTimeout(3000, () => socket.destroy(Error('Upgrade control timed out')));
      socket.once('connect', () => socket.write(command + '\n'));
      socket.on('data', bytes => {
        input += bytes;
        if (input.length > 16384) return socket.destroy(Error('Upgrade control response exceeded limit'));
        if (!input.endsWith('\n')) return;
        socket.setTimeout(0);
        try { resolve(command === 'drain' && input === 'draining\n' ? socket : JSON.parse(input)); }
        catch (error) { reject(error); }
        finally { if (command !== 'drain') socket.destroy(); }
      });
    });
  } catch (error) { socket.destroy(); throw error; }
}

async function waitStatus(socket, seconds, check, { retryUnavailable = false } = {}) {
  const until = Date.now() + seconds * 1000;
  do {
    let state;
    try { state = await control(socket, 'status'); }
    catch (error) { if (!retryUnavailable) throw error; }
    if (state && check(state)) return state;
    await delay(250);
  } while (Date.now() < until);
  throw Error('Managed service did not reach the required state before the deadline');
}

async function switchLink(root, target) {
  const next = path.join(root, '.current-' + randomUUID());
  await fs.symlink(target, next);
  try { await fs.rename(next, path.join(root, 'current')); }
  finally { await fs.rm(next, { force: true }); }
}

async function activate({ root, unit, release, version, drainSeconds, readySeconds }) {
  const socket = path.join(root, 'control.sock');
  const current = path.join(root, 'current');
  if (!(await fs.lstat(current)).isSymbolicLink()) throw Error('Managed service current must be a symlink');
  const previous = await fs.realpath(current);
  const systemctl = (command, ...args) => exec('systemctl', ['--user', command, unit, ...args], { timeout: readySeconds * 1000 });
  const old = await control(socket, 'status');
  if (!old.ready || old.release !== previous || !old.participantId || !old.modelId
    || !Number.isSafeInteger(old.pid) || old.pid < 2) throw Error('Control socket is not reporting the ready current release');
  const { stdout } = await systemctl('show', '-p', 'ControlGroup', '--value');
  const group = stdout.trim();
  const cgroups = await fs.readFile(`/proc/${old.pid}/cgroup`, 'utf8');
  if (!group || !cgroups.split('\n').some(line => line.endsWith(':' + group))) throw Error('Upgrade socket belongs to a different systemd unit');
  const samePeer = state => state.participantId === old.participantId && state.modelId === old.modelId;
  const drainer = await control(socket, 'drain');
  let switched = false;
  try {
    await waitStatus(socket, drainSeconds, state => state.pid === old.pid && state.draining
      && state.active === 0 && state.activeSupply === 0 && state.settling === 0);
    await systemctl('stop');
    await switchLink(root, release);
    switched = true;
    await systemctl('start');
    return await waitStatus(socket, readySeconds, state => state.pid !== old.pid && state.release === release
      && state.version === version && state.ready && samePeer(state), { retryUnavailable: true });
  } catch (error) {
    // The old service is still running when drain itself times out.
    if (!switched) {
      const status = await systemctl('is-active').catch(() => ({ stdout: '' }));
      if (status.stdout.trim() !== 'active') await systemctl('start');
      throw error;
    }
    try {
      await systemctl('stop');
      await switchLink(root, previous);
      await systemctl('start');
      await waitStatus(socket, readySeconds, state => state.release === previous && state.ready && samePeer(state), { retryUnavailable: true });
    } catch (rollback) { throw new AggregateError([error, rollback], 'Upgrade and rollback failed: ' + rollback.message); }
    throw Error('Upgrade failed and the previous release is ready again: ' + error.message, { cause: error });
  } finally { drainer.destroy(); }
}

export async function runUpgrade(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    archive: { type: 'string' }, sha256: { type: 'string' }, root: { type: 'string' }, unit: { type: 'string' },
    'stage-only': { type: 'boolean' }, 'drain-seconds': { type: 'string', default: '120' }, 'ready-seconds': { type: 'string', default: '600' }
  } });
  const [version] = positionals;
  const drainSeconds = Number(values['drain-seconds']), readySeconds = Number(values['ready-seconds']);
  if (positionals.length !== 1 || !versionPattern.test(version) || !values.archive || !/^[a-f0-9]{64}$/.test(values.sha256)
    || !path.isAbsolute(values.root ?? '') || !values['stage-only'] && !/^[\w.@-]+\.service$/.test(values.unit)
    || ![drainSeconds, readySeconds].every(n => Number.isInteger(n) && n > 0 && n <= 1800)) throw Error(upgradeHelp);
  const root = await fs.realpath(values.root);
  const state = await fs.stat(root);
  if (!state.isDirectory() || state.uid !== process.getuid() || (state.mode & 0o077)) throw Error('Upgrade root must be private and owned by the service user');
  const lock = path.join(root, 'upgrade.lock');
  await fs.mkdir(lock, { mode: 0o700 });
  try {
    const release = await stageRelease({ root, archive: path.resolve(values.archive), sha256: values.sha256, version });
    if (values['stage-only']) return { release, version, staged: true };
    return await activate({ root, unit: values.unit, version, release, drainSeconds, readySeconds });
  } finally { await fs.rmdir(lock); }
}
