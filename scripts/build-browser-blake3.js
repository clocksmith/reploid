// Bundle the package's public async browser entry and its own WebAssembly module into one distributable ES module.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const version = JSON.parse(await readFile(new URL('package.json', root))).dependencies['blake3-wasm'];
const installed = JSON.parse(await readFile(new URL('node_modules/blake3-wasm/package.json', root)));
assert.equal(installed.version, version);
const license = await readFile(new URL('node_modules/blake3-wasm/LICENSE', root), 'utf8');
const { outputFiles: [bundle] } = await build({
  stdin: { resolveDir: fileURLToPath(root), contents: `
    import load from 'blake3-wasm/browser-async.js';
    import bytes from 'blake3-wasm/dist/wasm/web/blake3_js_bg.wasm';
    export const initializeBlake3 = () => load(bytes);
  ` },
  bundle: true, target: 'es2022', format: 'esm', platform: 'browser', loader: { '.wasm': 'binary' }, write: false, minify: true,
  footer: { js: '/*\n' + license + '*/' }
});
const dir = new URL('shared/vendor/blake3-wasm/' + version + '/', root), file = new URL('browser.js', dir);
if (process.argv.includes('--check')) assert((await readFile(file)).equals(bundle.contents), 'Pinned BLAKE3 browser asset differs from installed package');
else { await mkdir(dir, { recursive: true }); await writeFile(file, bundle.contents); }
