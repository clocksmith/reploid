/**
 * The key a Node server signs durable jobs with. It lives in one private file of its own, never in a job row, so a
 * restarted server signs as the same requester and can withdraw what it sent before. The file is created once, readable
 * by its owner only; a file others can read is refused rather than used.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createSigningKeyPair, exportPublicKey, exportPrivateKey, importPrivateKey, sha256Hex }
  from '../../shared/pool/inference-receipt.js';

const SCHEMA = 'reploid.durable-job-key/v1';

async function created(file) {
  const pair = await createSigningKeyPair();
  const saved = { schema: SCHEMA, publicKey: await exportPublicKey(pair.publicKey), privateKey: await exportPrivateKey(pair.privateKey) };
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(file, JSON.stringify(saved), { flag: 'wx', mode: 0o600 });
    return saved;
  } catch (error) {
    // Another process made it first: use theirs.
    if (error.code !== 'EEXIST') throw error;
    return null;
  }
}

export async function openJobKey(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError('The durable job key needs an absolute file path');
  let saved = null;
  try { saved = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  saved ??= await created(file) ?? JSON.parse(await fs.readFile(file, 'utf8'));
  if ((await fs.stat(file)).mode & 0o077) throw new Error('The durable job key file must be readable by its owner only');
  if (saved?.schema !== SCHEMA || typeof saved.publicKey !== 'string' || typeof saved.privateKey !== 'string') {
    throw new Error('The durable job key file is not a durable job key');
  }
  const privateKey = await importPrivateKey(saved.privateKey);
  const keyId = await sha256Hex(Uint8Array.from(Buffer.from(saved.publicKey, 'base64')));
  return Object.freeze({ publicKey: saved.publicKey, privateKey, keyId });
}
