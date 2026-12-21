/**
 * @fileoverview A Node Pack provider's durable state in one owner-only folder: its signing identity
 * (identity.json) and its job journal (the same journal a browser keeps in IndexedDB, here in SQLite through
 * sqlite-indexeddb.js). A provider that restarts with the same folder signs as the same peer and answers from
 * the attempts it recorded.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { openPackJobJournal } from '../../packages/reploid/src/mesh/jobs/index.js';
import { PACK_JOB_POLICY } from '../../shared/pool/peer-pack-job-policy.js';
import { createSigningKeyPair, exportPrivateKey, exportPublicKey, importPrivateKey, importPublicKey, sha256Hex } from '../../shared/pool/inference-receipt.js';
import { readOwnFile } from '../fleet/computer-identity.js';
import { createSqliteIndexedDB } from './sqlite-indexeddb.js';

const IDENTITY_SCHEMA = 'reploid.pack-provider-identity/v1';
const keyIdOf = async publicKey => sha256Hex(Uint8Array.from(atob(publicKey), character => character.charCodeAt(0)));

/** Reads the provider's identity from `file`, or creates it (owner-only, never overwritten). */
export async function openPackProviderIdentity(file) {
  if (!path.isAbsolute(file)) throw new TypeError('An absolute identity file is required');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  let stored;
  try { stored = JSON.parse(await readOwnFile(file)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const keys = await createSigningKeyPair();
    stored = { schema: IDENTITY_SCHEMA, publicKey: await exportPublicKey(keys.publicKey), privateKey: await exportPrivateKey(keys.privateKey) };
    stored.keyId = await keyIdOf(stored.publicKey);
    // Written whole beside it, then linked into place: a reader never sees half a file, and of two first
    // openers one creates it and the other uses that one.
    const draft = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(draft, JSON.stringify(stored), { flag: 'wx', mode: 0o600 });
    try { await fs.link(draft, file); }
    catch (linkError) {
      if (linkError.code !== 'EEXIST') throw linkError;
      stored = JSON.parse(await readOwnFile(file));
    } finally { await fs.rm(draft, { force: true }); }
  }
  if (!stored || typeof stored !== 'object' || stored.schema !== IDENTITY_SCHEMA || typeof stored.publicKey !== 'string' || typeof stored.privateKey !== 'string'
    || stored.keyId !== await keyIdOf(stored.publicKey)) throw new Error('Invalid Pack provider identity file');
  const privateKey = await importPrivateKey(stored.privateKey);
  // The two halves must be one key pair: a provider that signs with another key would not be the peer it names.
  const probe = new TextEncoder().encode(`${IDENTITY_SCHEMA}:${stored.keyId}`);
  const algorithm = { name: 'ECDSA', hash: 'SHA-256' };
  const signature = await crypto.subtle.sign(algorithm, privateKey, probe);
  if (!await crypto.subtle.verify(algorithm, await importPublicKey(stored.publicKey), signature, probe)) {
    throw new Error('Invalid Pack provider identity file: the private key does not match the public key');
  }
  return { keyId: stored.keyId, publicKey: stored.publicKey, privateKey };
}

/**
 * Opens `directory`'s identity and journal. `policy` is the resolved Pack job policy; its persistence
 * bounds apply as they do in a browser. The caller closes the journal.
 */
export async function openPackProviderState({ directory, policy = PACK_JOB_POLICY } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new TypeError('An absolute state directory is required');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const identity = await openPackProviderIdentity(path.join(directory, 'identity.json'));
  const journal = await openPackJobJournal({ providerId: identity.keyId, policy: policy.persistence,
    indexedDB: createSqliteIndexedDB(path.join(directory, 'journal')), storage: { storage: 'sqlite', persistence: 'node-file' } });
  return { identity, journal };
}
