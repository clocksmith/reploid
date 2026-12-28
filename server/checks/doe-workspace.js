/** Approved binaries stay on the provider. A request contains only the agreed policy hash, never a file path. */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function stageDoeBinaries(source, directory, prebuilt) {
  const target = process.platform + '-' + process.arch;
  const pin = prebuilt[target];
  if (!pin) throw Error('No approved Doe library for ' + target);
  const destination = path.join(source, 'runtime/js/build', target);
  await fs.mkdir(destination, { recursive: true });
  async function place(name, sha256) {
    const bytes = await fs.readFile(path.join(directory, 'doe', name));
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw Error('Unexpected Doe binary digest for ' + name);
    await fs.writeFile(path.join(destination, name), bytes, { flag: 'wx', mode: 0o600 });
  }
  await place(pin.file, pin.sha256);
  if (pin.dxcompiler) await place('dxcompiler.dll', pin.dxcompiler);
}
