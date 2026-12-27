/** Linux Chrome needs room for a profile and a Unix socket name even under a long provider state path. */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Derive this from the provider's private, freshly created workspace. A restart can find
// the same link without trusting a pathname supplied by a test or scanning /tmp.
const shortRoot = folder => '/tmp/reploid-' + createHash('sha256').update(path.resolve(folder)).digest('hex').slice(0, 16);
const missing = error => { if (error.code !== 'ENOENT') throw error; return null; };
const marker = folder => path.join(folder, '.temporary-root');
const identity = stat => stat.dev + '/' + stat.ino;

export async function shortenTemporaryPath(folder, env) {
  const root = shortRoot(folder), link = path.join(root, 't');
  await fs.mkdir(root, { mode: 0o700 });
  try { await fs.writeFile(marker(folder), identity(await fs.lstat(root)), { flag: 'wx', mode: 0o600 }); }
  catch (error) { await fs.rmdir(root); throw error; }
  await fs.symlink(path.resolve(folder, 'tmp'), link, 'dir');
  env.TMPDIR = env.TMP = env.TEMP = link;
}

async function removeLink(folder) {
  const owner = await fs.readFile(marker(folder), 'utf8').catch(missing);
  if (!owner) return;
  const root = shortRoot(folder), link = path.join(root, 't');
  const stat = await fs.lstat(root).catch(missing);
  if (!stat) return;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) || identity(stat) !== owner) throw Error('Unexpected temporary directory');
  const target = await fs.readlink(link).catch(missing);
  if (target !== null) {
    if (target !== path.resolve(folder, 'tmp')) throw Error('Unexpected temporary link');
    await fs.unlink(link);
  }
  // Never recurse through an external path, even if some other file was left in it.
  await fs.rmdir(root);
  if (await fs.lstat(root).catch(missing)) throw Error('The temporary directory is still present');
}

export async function removeWorkspace(folder) {
  if (process.platform === 'linux') await removeLink(folder);
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
