// Bundle the package's browser entry and its own WebAssembly module (which uses SIMD) into one distributable ES module.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const version = JSON.parse(await readFile(new URL('package.json', root))).dependencies['@fuzdev/blake3-wasm'];
const installed = JSON.parse(await readFile(new URL('node_modules/@fuzdev/blake3-wasm/package.json', root)));
assert.equal(installed.version, version);
const license = await readFile(new URL('node_modules/@fuzdev/blake3-wasm/LICENSE', root), 'utf8');
const { outputFiles: [bundle] } = await build({
  stdin: { resolveDir: fileURLToPath(root), contents: `
    import { init, Blake3Hasher } from './node_modules/@fuzdev/blake3-wasm/browser.js';
    import bytes from './node_modules/@fuzdev/blake3-wasm/blake3_wasm_bg.wasm';
    const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    export async function initializeBlake3() {
      await init({ module_or_path: bytes });
      return { createHash() {
        const hasher = new Blake3Hasher();
        return { update: chunk => hasher.update(chunk), digest: () => hex(hasher.finalize()), dispose: () => hasher.free() };
      } };
    }
  ` },
  bundle: true, target: 'es2022', format: 'esm', platform: 'browser', loader: { '.wasm': 'binary' }, write: false, minify: true,
  footer: { js: '/*\n' + license + '*/' }
});
const dir = new URL('shared/vendor/fuzdev-blake3-wasm/' + version + '/', root), file = new URL('browser.js', dir);
if (process.argv.includes('--check')) assert((await readFile(file)).equals(bundle.contents), 'Pinned BLAKE3 browser asset differs from installed package');
else { await mkdir(dir, { recursive: true }); await writeFile(file, bundle.contents); }
