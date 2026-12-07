/** Bound both the worker's JS buffer and the module's input copy per update. */
export const digestChunkBytes = 2 ** 20;
export async function digestFile(file, implementation) {
  const hash = implementation.createHash();
  try {
    for (let start = 0; start < file.size; start += digestChunkBytes)
      hash.update(new Uint8Array(await file.slice(start, start + digestChunkBytes).arrayBuffer()));
    return hash.digest('hex');
  } finally { hash.dispose(); }
}
