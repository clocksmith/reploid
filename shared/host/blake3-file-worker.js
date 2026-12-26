import { digestFile, digestStored } from './blake3-file-digest.js';
import { initializeBlake3 } from '/vendor/fuzdev-blake3-wasm/0.2.1/browser.js';

// A worker receives immutable File snapshots, or the path of a file its caller holds open against writes.
// WASM sees one bounded chunk at a time.
let implementation;
try {
  implementation = await initializeBlake3();
  globalThis.postMessage({ ready: true });
} catch (error) { globalThis.postMessage({ unsupported: String(error) }); }

async function digestHeld({ directory, path }) {
  const handle = await (await directory.getFileHandle(path)).createSyncAccessHandle({ mode: 'read-only' });
  try { return await digestStored(handle, implementation); } finally { handle.close(); }
}

globalThis.onmessage = async ({ data }) => {
  try {
    const digest = await (data.held ? digestHeld(data.held) : digestFile(data.file, implementation));
    globalThis.postMessage({ index: data.index, digest });
  } catch (error) { globalThis.postMessage({ index: data.index, error: String(error) }); }
};
