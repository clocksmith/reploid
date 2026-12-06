/** Bundle the imperative Poolday product UI and the /design page; Doppler remains a separately pinned, lazily loaded runtime. */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { resolveBrowserTree } from './hosting-file-set.js';
import { buildDesignIndex, OUTPUT as DESIGN_INDEX, renderDesignIndex } from './build-poolday-design-index.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

/** Imperative Poolday entries built from apps/poolday-ui into the served tree. */
export const REACT_ENTRIES = Object.freeze([
  { source: 'apps/poolday-ui/src/main-design.ts', served: 'ui/react/design.js' },
  { source: 'apps/poolday-ui/src/main-docs.ts', served: 'ui/react/docs.js' },
  // The product shell for every route.
  { source: 'apps/poolday-ui/src/main-app.ts', served: 'ui/react/app.js' }
]);
export const REACT_ALIASES = {
  '@reploid/poolday-ui': path.join(root, 'packages/poolday-ui/src/index.ts'),
  '@reploid/poolday-dom': path.join(root, 'packages/poolday-dom/src/index.mjs'),
};

async function emit(output, checkOnly, label) {
  if (checkOnly) {
    const current = await readFile(output.path).catch(() => null);
    if (!current?.equals(Buffer.from(output.contents))) {
      throw new Error(`${label} is stale; run npm run build:browser-bundle`);
    }
  } else {
    await mkdir(path.dirname(output.path), { recursive: true });
    await writeFile(output.path, output.contents);
  }
}

/** The served modules each React entry compiles in (apps/poolday, self and shared files), from esbuild's metafile. */
export async function reactEntryInputs() {
  const inputs = {};
  for (const entry of REACT_ENTRIES) {
    const result = await build({
      absWorkingDir: root, entryPoints: [path.join(root, entry.source)], bundle: true, write: false, metafile: true,
      format: 'esm', platform: 'browser', target: 'es2022', alias: REACT_ALIASES,
      external: ['https://*', 'http://*'], logLevel: 'silent'
    });
    inputs[entry.served] = Object.keys(result.metafile.inputs);
  }
  return inputs;
}

export async function buildProductEntry({ checkOnly = false, tree } = {}) {
  // Resolving the tree checks that every served path has one source before anything is bundled.
  await resolveBrowserTree({ tree });

  // The design index is generated from the design system's sources; a stale one fails the check.
  const index = renderDesignIndex(buildDesignIndex());
  const currentIndex = await readFile(DESIGN_INDEX, 'utf8').catch(() => '');
  if (currentIndex !== index) {
    if (checkOnly) throw new Error('Poolday design index is stale; run npm run build:browser-bundle');
    await writeFile(DESIGN_INDEX, index);
  }
  const reactDir = path.join(root, 'apps/poolday/ui/react');
  const react = await build({
    absWorkingDir: root,
    entryPoints: {
      design: path.join(root, 'apps/poolday-ui/src/main-design.ts'),
      docs: path.join(root, 'apps/poolday-ui/src/main-docs.ts'),
      app: path.join(root, 'apps/poolday-ui/src/main-app.ts'),
    },
    outdir: reactDir,
    chunkNames: 'chunks/[name]-[hash]',
    splitting: true,
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    minify: true, legalComments: 'eof', write: false,
    alias: REACT_ALIASES, external: ['https://*', 'http://*'],
    define: { 'process.env.NODE_ENV': '"production"' }
  });
  const chunksDir = path.join(reactDir, 'chunks');
  const expectedFiles = new Set(react.outputFiles.map((file) => path.resolve(file.path)));
  for (const stale of await readdir(chunksDir).catch(() => [])) {
    const filePath = path.resolve(chunksDir, stale);
    if (expectedFiles.has(filePath)) continue;
    if (checkOnly) throw new Error(`Stale React chunk ui/react/chunks/${stale}; run npm run build:browser-bundle`);
    await rm(filePath, { force: true });
  }
  for (const outputFile of react.outputFiles) {
    const rel = path.relative(path.join(root, 'apps/poolday'), outputFile.path).replaceAll(path.sep, '/');
    await emit(outputFile, checkOnly, `React entry ${rel}`);
  }
  const appOutput = react.outputFiles.find(
    (file) => path.resolve(file.path) === path.resolve(reactDir, 'app.js'),
  );
  if (!appOutput) throw new Error('Missing built React entry ui/react/app.js');
  const digest = createHash('sha256').update(appOutput.contents).digest('hex');
  for (const shell of ['index.html', 'pool-entry.html']) {
    const filename = path.join(root, 'apps/poolday', shell);
    const html = await readFile(filename, 'utf8');
    const entrySpecifier = /const productBundle = '\/ui\/react\/app\.js(?:\?v=[0-9a-f]+)?';/g;
    if ([...html.matchAll(entrySpecifier)].length !== 1) throw new Error(`Missing unique product entry in ${shell}`);
    const stamped = html.replace(entrySpecifier, `const productBundle = '/ui/react/app.js?v=${digest}';`);
    if (stamped !== html) await emit({ path: filename, contents: stamped }, checkOnly, `Product shell ${shell}`);
  }
}
