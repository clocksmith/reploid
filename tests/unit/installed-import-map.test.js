import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installedImportMap } from '../helpers/installed-import-map.js';

describe('installed import map', () => {
  let directory;
  const write = async (file, text) => {
    const target = path.join(directory, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  };
  const map = () => installedImportMap({ consumer: path.join(directory, 'consumer'), fixture: path.join(directory, 'fixture.js') });
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'installed-import-map-'));
    await write('consumer/package.json', '{"private":true,"type":"module"}');
    await write('consumer/node_modules/@reploid/core/package.json', JSON.stringify({ name: '@reploid/core', type: 'module',
      exports: { '.': './index.js', './cancellation': './cancellation.js', './artifacts': './artifacts.js', './unused': './unused.js' } }));
    await write('consumer/node_modules/@reploid/core/index.js', "export const text = \"import '@reploid/core/unused'\";");
    await write('consumer/node_modules/@reploid/core/cancellation.js', "import '@reploid/adapter';");
    await write('consumer/node_modules/@reploid/core/artifacts.js', 'export const artifacts = 1;');
    await write('consumer/node_modules/@reploid/core/unused.js', '');
    await write('consumer/node_modules/@reploid/adapter/package.json', JSON.stringify({ name: '@reploid/adapter', type: 'module', exports: './index.js' }));
    await write('consumer/node_modules/@reploid/adapter/index.js', "import '@reploid/core/cancellation';\nexport * from './stream.js';");
    await write('consumer/node_modules/@reploid/adapter/stream.js', "export {\n  artifacts\n} from '@reploid/core/artifacts';");
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it('adds the entries that installed packages import from each other, and only those', async () => {
    await write('fixture.js', "import { text } from '@reploid/core';\nimport * as adapter from '@reploid/adapter';\nimport './local.js';");
    await expect(map()).resolves.toEqual({
      '@reploid/adapter': '/installed/node_modules/@reploid/adapter/index.js',
      '@reploid/core': '/installed/node_modules/@reploid/core/index.js',
      '@reploid/core/artifacts': '/installed/node_modules/@reploid/core/artifacts.js',
      '@reploid/core/cancellation': '/installed/node_modules/@reploid/core/cancellation.js'
    });
  });

  it('refuses an entry that is not an installed file', async () => {
    await write('node_modules/elsewhere/package.json', '{"name":"elsewhere","type":"module","exports":"./index.js"}');
    await write('node_modules/elsewhere/index.js', '');
    await write('fixture.js', "import 'elsewhere';");
    await expect(map()).rejects.toThrow('Public imports must resolve to installed files: elsewhere');
  });
});
