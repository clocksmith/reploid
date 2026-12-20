// Catalog SHA-256 and RDRR BLAKE3 are distinct content addresses even when both are printed as 64 hex digits.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { engine } from './engine/index.js';

export async function digestChunks(chunks, algorithm) {
  let state, finish;
  if (algorithm === 'sha256') {
    state = createHash('sha256');
    finish = () => state.digest('hex');
  } else if (algorithm === 'blake3') {
    const { createBlake3Hasher } = await engine.load('storage', ['createBlake3Hasher']);
    state = createBlake3Hasher();
    finish = () => Buffer.from(state.finalize()).toString('hex');
  } else {
    throw new Error('Unsupported file digest algorithm: ' + algorithm);
  }
  for await (const chunk of chunks) state.update(chunk);
  return finish();
}

export async function fileDigest(filename, algorithm, signal) {
  const chunks = createReadStream(filename, { signal });
  try { return await digestChunks(chunks, algorithm); }
  finally { chunks.destroy(); }
}
