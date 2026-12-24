import { describe, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { buildHostingFileSet } from '../../scripts/hosting-file-set.js';
import { resolveServedFile } from '../../server/browser-roots.js';

describe('chat model manifest delivery', () => {
  it('preserves content-addressed model files in a Windows-style Git checkout', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'reploid-crlf-checkout-'));
    const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { stdio: 'pipe' });
    try {
      git('init', '-q');
      await copyFile('.gitattributes', join(checkout, '.gitattributes'));
      const control = 'checkout-control.txt';
      await writeFile(join(checkout, control), 'one\ntwo\n');
      const files = [];
      for (const dir of ['shared/config/model-manifests', 'shared/config/model-pieces', 'docs/status/model-manifests']) {
        await mkdir(join(checkout, dir), { recursive: true });
        for (const name of await readdir(dir)) {
          if (!name.endsWith('.json')) continue;
          const file = join(dir, name);
          files.push(file);
          await copyFile(file, join(checkout, file));
        }
      }
      git('-c', 'core.autocrlf=false', 'add', '.');
      for (const file of [control, ...files]) await rm(join(checkout, file));
      git('-c', 'core.autocrlf=true', '-c', 'core.eol=crlf', 'checkout-index', '-a');
      expect(await readFile(join(checkout, control), 'utf8')).toBe('one\r\ntwo\r\n');
      for (const file of files) {
        const checked = await readFile(join(checkout, file));
        const expected = await readFile(file);
        expect(checked.equals(expected), file).toBe(true);
        if (dirname(file).endsWith('model-manifests')) {
          expect(createHash('sha256').update(checked).digest('hex') + '.json', file).toBe(basename(file));
        }
      }
    } finally { await rm(checkout, { recursive: true, force: true }); }
  });

  it('gives adapters kept in this repository an address that outlives its commits, for the exact pinned bytes', async () => {
    const text = await readFile(resolveServedFile('config/chat-models.json'), 'utf8');
    expect(text).not.toMatch(/clocksmith\/reploid\/(?:blob\/|tree\/)?[0-9a-f]{40}/);
    const kept = 'https://raw.githubusercontent.com/clocksmith/reploid/main/';
    const own = JSON.parse(text).flatMap(model => model.availableAdapters || []).filter(adapter => adapter.artifact.url.startsWith(kept));
    expect(own).toHaveLength(2);
    for (const { artifact, manifest } of own) {
      expect(manifest.weightsPath).toBe(artifact.url);
      const bytes = await readFile(artifact.url.slice(kept.length));
      expect([bytes.length, 'sha256:' + createHash('sha256').update(bytes).digest('hex')]).toEqual([artifact.sizeBytes, artifact.hash]);
    }
  });

  it('ships every pinned manifest in the ordinary browser bundle with unchanged bytes', async () => {
    const selfDir = resolve('self');
    const models = JSON.parse(await readFile(resolveServedFile('config/chat-models.json')));
    const hosted = new Set(await buildHostingFileSet({ selfDir }));
    for (const model of models) {
      const file = model.source.files.find(item => item.role === 'model-manifest');
      const relative = `config/model-manifests/${file.hash}.json`;
      expect(file.url).toBe(`/${relative}`);
      expect(hosted.has(relative)).toBe(true);
      const bytes = await readFile(resolveServedFile(relative));
      expect(bytes.length).toBe(file.sizeBytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.hash);
      expect(model.identity).toBe(`sha256:${file.hash}`);
      const manifest = JSON.parse(bytes);
      expect(manifest.modelId).toBe(model.id);
      const pieces = model.source.files.find(item => item.role === 'model-piece-index');
      // An index too large for the bundle is named by an immutable revision of the weight host, with its
      // byte length and digest pinned here. It is fetched only by a machine that reads the weights.
      if (!pieces.url.startsWith('/')) {
        expect(pieces.url).toBe(`https://huggingface.co/clocksmith/rdrr/resolve/${pieces.url.split('/')[6]}/models/${model.id}/indexes/${pieces.hash}/pieces.json`);
        expect(pieces.url.split('/')[6]).toMatch(/^[a-f0-9]{40}$/);
        expect(pieces.hashAlgorithm).toBe('sha256');
        expect(pieces.hash).toMatch(/^[a-f0-9]{64}$/);
        expect(Number.isSafeInteger(pieces.sizeBytes) && pieces.sizeBytes > 0).toBe(true);
        expect([...hosted].some(file => file.includes(pieces.hash))).toBe(false);
        continue;
      }
      const indexBytes = await readFile(resolveServedFile(pieces.url));
      expect(hosted.has(pieces.url.slice(1))).toBe(true);
      expect(indexBytes.length).toBe(pieces.sizeBytes);
      expect(createHash('sha256').update(indexBytes).digest('hex')).toBe(pieces.hash);
      const index = JSON.parse(indexBytes);
      expect(index.manifestIdentity, model.id + ' piece index must bind the admitted manifest').toBe(model.identity);
      for (const shard of manifest.shards) {
        expect(index.files.find(entry => entry.path === shard.filename)?.size).toBe(shard.size);
      }
    }
  });
  it('binds Doppler acquisition URLs to the shipped manifest and immutable weight origin', async () => {
    const models = JSON.parse(await readFile(resolve('shared/config/chat-models.json')));
    const config = JSON.parse(await readFile(resolve('firebase.json')));
    const routes = config.hosting.find(item => item.target === 'reploid').redirects;
    for (const model of models.filter(model => model.source.baseUrl)) {
      const base = new URL(model.source.baseUrl);
      const manifest = model.source.files.find(file => file.role === 'model-manifest');
      const requestPath = new URL('manifest.json', base).pathname;
      const delivery = routes.find(route => route.source === requestPath);
      expect(delivery?.destination).toBe(manifest.url);
      const bytes = await readFile(resolveServedFile(delivery.destination));
      expect('sha256:' + createHash('sha256').update(bytes).digest('hex')).toBe(model.identity);
      const files = routes.find(route => route.source === base.pathname.slice(0, -1) + '/:file');
      expect(files?.destination).toMatch(/^https:\/\/huggingface\.co\/clocksmith\/rdrr\/resolve\/[a-f0-9]{40}\/models\//);
      expect(files.destination.endsWith('//:file')).toBe(false);
    }
  });

});
