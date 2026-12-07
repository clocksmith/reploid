import { digestFile } from './blake3-file-digest.js';
import { initializeBlake3 } from '/vendor/blake3-wasm/2.1.5/browser.js';

// A worker receives immutable File snapshots. WASM sees one bounded chunk at a time.
let implementation;
try {
  implementation = await initializeBlake3();
  globalThis.postMessage({ ready: true });
} catch (error) { globalThis.postMessage({ unsupported: String(error) }); }

globalThis.onmessage = async ({ data }) => {
  try {
    const digest = await digestFile(data.file, implementation);
    globalThis.postMessage({ index: data.index, digest });
  } catch (error) { globalThis.postMessage({ index: data.index, error: String(error) }); }
};
