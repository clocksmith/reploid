/** Bound both the worker's JS buffer and the module's input copy per update. */
export const digestChunkBytes = 2 ** 20;

async function digest(implementation, size, read) {
  const hash = implementation.createHash();
  try {
    for (let start = 0; start < size; start += digestChunkBytes) hash.update(await read(start, Math.min(size, start + digestChunkBytes)));
    return hash.digest();
  } finally { hash.dispose(); }
}

export const digestFile = (file, implementation) =>
  digest(implementation, file.size, async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()));

/** Hash a file through its open access handle, which skips the browser's Blob copies. */
export function digestStored(handle, implementation) {
  const size = handle.getSize(), buffer = new Uint8Array(Math.min(size, digestChunkBytes));
  return digest(implementation, size, (start, end) => {
    const bytes = buffer.subarray(0, end - start);
    if (handle.read(bytes, { at: start }) !== bytes.length) throw Error('Stored file ended early');
    return bytes;
  });
}
