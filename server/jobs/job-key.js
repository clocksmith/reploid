/**
 * The key a Node server signs durable jobs with. It lives in one private file of its own, never in a job row, so a
 * restarted server signs as the same requester and can withdraw what it sent before. The file is created once, readable
 * by its owner only; a file others can read is refused rather than used.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createSigningKeyPair, exportPublicKey, exportPrivateKey, importPrivateKey, sha256Hex, signCanonical,
  verifyCanonicalSignature } from '../../shared/pool/inference-receipt.js';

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

/** Reads the key file itself, never through a link, and only when this user owns it and no one else can read it. */
async function readPrivate(file) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    // Windows reports no owner and no owner-only mode; the user's own folder keeps others out there.
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      throw new Error('The durable job key file must be a regular file readable by its owner only');
    }
    return JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}

export async function openJobKey(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError('The durable job key needs an absolute file path');
  let saved;
  try { saved = await readPrivate(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    saved = await created(file) ?? await readPrivate(file);
  }
  if (saved?.schema !== SCHEMA || typeof saved.publicKey !== 'string' || typeof saved.privateKey !== 'string') {
    throw new Error('The durable job key file is not a durable job key');
  }
  const privateKey = await importPrivateKey(saved.privateKey);
  // The two halves must belong together: a key file whose public half is another key's is refused at startup.
  const probe = { schema: SCHEMA, probe: saved.publicKey };
  if (!await verifyCanonicalSignature(probe, saved.publicKey, await signCanonical(probe, privateKey)).catch(() => false)) {
    throw new Error('The durable job key file holds a public key that is not its private key\'s');
  }
  const keyId = await sha256Hex(Uint8Array.from(Buffer.from(saved.publicKey, 'base64')));
  return Object.freeze({ publicKey: saved.publicKey, privateKey, keyId });
}
