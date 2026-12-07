import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { computeHash } from 'dopplerx/tooling/storage';
import { initializeBlake3 } from '../../shared/vendor/blake3-wasm/2.1.5/browser.js';
import { digestChunkBytes, digestFile } from '../../apps/poolday/host/blake3-file-digest.js';
import { verifySnapshotSource } from '../../apps/poolday/host/verified-inkling-cache.js';
import { retainedModelSource } from '../../apps/poolday/host/model-acquisition.js';

const implementation = await initializeBlake3();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture() {
  const tokenizer = '{"vocab":{"hi":2}}';
  const old = Uint8Array.from({ length: digestChunkBytes + 19 }, (_, i) => i % 251);
  const bytes = [old, Uint8Array.of(14, 98, 56, 1)];
  const shards = await Promise.all(bytes.map(async (b, index) => ({
    index, filename: 'shard-' + index, size: b.length, hash: await computeHash(b, 'blake3')
  })));
  const manifest = JSON.stringify({ modelId: 'test', hashAlgorithm: 'blake3', shards, tokenizer: { file: 'tokenizer.json' } });
  const records = new Map([['manifest.json', new Blob([manifest])], ['tokenizer.json', new Blob([tokenizer])],
    ...shards.map((s, i) => [s.filename, new Blob([bytes[i]])])]);
  const model = { id: 'test', identity: 'sha256:' + sha(manifest), source: { files: [
    { role: 'model-manifest', path: 'manifest.json', hashAlgorithm: 'sha256', hash: sha(manifest), sizeBytes: manifest.length },
    ...shards.map(s => ({ role: 'model-shard', path: s.filename, hashAlgorithm: 'blake3', hash: s.hash, sizeBytes: s.size })),
    { role: 'tokenizer', path: 'tokenizer.json', hashAlgorithm: 'sha256', hash: sha(tokenizer), sizeBytes: tokenizer.length }
  ] } };
  const directory = { getFileHandle: async name => ({ getFile: async () => records.get(name) }) };
  const state = { opened: 0, closed: 0 };
  const openWorker = async () => { state.opened++; return { verify: (_, file) => digestFile(file, implementation), close: () => { state.closed++; } }; };
  return { model, records, directory, openWorker, old, state };
}

test('browser WASM verifies full declared shards; subsequent range and tokenizer reads use the very same snapshots', async () => {
  const f = await fixture();
  const source = await verifySnapshotSource(f.model, f.directory, f);
  assert.equal(source.verification.shards, 2);
  assert.equal(source.verification.bytes, f.old.length + 4);
  assert.equal(source.verification.peakLanes, 2);
  assert.equal(f.state.closed, 2);
  f.records.set('shard-0', new Blob([new Uint8Array(f.old.length)]));
  f.records.set('tokenizer.json', new Blob(['changed']));
  assert.deepEqual(new Uint8Array(await source.storageContext.loadShardRange(0, 29, 40)), f.old.slice(29, 69));
  assert.deepEqual(await source.storageContext.loadTokenizerJson(), { vocab: { hi: 2 } });
  assert.equal(source.storageContext.loadShardRangeInto, null);
  await source.storageContext.preflight();
  assert.deepEqual([...new Uint8Array(await source.storageContext.loadShardRange(1, 1, 40))], [98, 56, 1]);
  const segments = [];
  for await (const part of source.storageContext.streamShardRange(1, 1, 3, {chunkBytes: 2})) segments.push([...part]);
  assert.deepEqual(segments, [[98, 56], [1]]);
  assert.equal(await source.storageContext.loadAuxiliaryFile('arbitrary-file'), null);
  source.storageContext.close();
  assert.throws(() => source.storageContext.loadShard(0), /Invalid verified/);
});

test('corruption and manifest/tokenizer drift fail closed; no trusted source is returned', async () => {
  for (const path of ['manifest.json', 'tokenizer.json', 'shard-0', 'shard-1']) {
    const f = await fixture();
    const replacement = new Uint8Array(await f.records.get(path).arrayBuffer());
    replacement[0] ^= 1;
    f.records.set(path, new Blob([replacement]));
    await assert.rejects(verifySnapshotSource(f.model, f.directory, f), /mismatch/);
    assert.equal(f.state.opened, f.state.closed);
  }
});

test('unsupported workers use the existing retained-loader result', async () => {
  const model = { id: 'inkling', identity: 'sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17' };
  let calls = 0;
  const existing = { manifest: { modelId: model.id }, manifestHash: model.identity.slice(7) };
  const load = async () => ({ loadPersistentModelSource: () => { calls++; return existing; } });
  assert.equal(await retainedModelSource(model, load, { verification: 'wasm-workers' }), existing);
  assert.equal(calls, 1);
});


test('cancellation and a failure opening the second worker release every acquired lane', async () => {
  const f = await fixture();
  let closed = 0, count = 0;
  const open = async () => {
    if (++count === 2) throw Error('second worker unavailable');
    return { close: () => closed++ };
  };
  await assert.rejects(verifySnapshotSource(f.model, f.directory, { openWorker: open }), /second worker unavailable/);
  assert.equal(closed, 1);
  const abort = new AbortController();
  const verifying = async () => ({ close: () => closed++, verify: () => { abort.abort(Error('owner cancelled')); throw abort.signal.reason; } });
  await assert.rejects(verifySnapshotSource(f.model, f.directory, { signal: abort.signal, openWorker: verifying }), /owner cancelled/);
  assert.equal(closed, 3);
});

test('the shipped default applies only to the qualified identity; incomplete existing caches cannot fall back', async t => {
  const { openVerifiedInklingCache } = await import('../../apps/poolday/host/verified-inkling-cache.js');
  const { readFile } = await import('node:fs/promises');
  const { resolveServedFile } = await import('../../server/browser-roots.js');
  const policy = JSON.parse(await readFile(resolveServedFile('config/chat-files.json'))).retainedModelVerification;
  assert.equal(policy.method, 'wasm-workers');
  const catalog = JSON.parse(await readFile(resolveServedFile('config/chat-models.json')));
  const model = catalog.find(entry => entry.identity === policy.identity);
  assert.equal(model.id, 'inkling-2-mini-text-bf16-af32');
  assert.equal(catalog.filter(entry => entry.identity === policy.identity).length, 1);
  const manifest = model.source.files.find(entry => entry.role === 'model-manifest');
  const file = new File([await readFile(resolveServedFile(manifest.url))], manifest.path);
  const missing = new DOMException('test: absent', 'NotFoundError');
  const inaccessible = new DOMException('test: denied', 'SecurityError');
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: class {}, configurable: true });
  t.after(() => { if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker); else delete globalThis.Worker; });
  t.mock.getter(globalThis, 'navigator', () => ({ storage: { getDirectory: async () => {} } }));
  const incomplete = { getFileHandle: async path => {
    if (path !== manifest.path) throw missing;
    return { getFile: async () => file };
  } };
  assert.equal(await openVerifiedInklingCache(model, { openDirectory: async () => { throw missing; } }), null);
  assert.equal(await openVerifiedInklingCache(model, { openDirectory: async () => { throw inaccessible; } }), undefined);
  await assert.rejects(openVerifiedInklingCache(model, { openDirectory: async () => incomplete }), error => error === missing);
  const other = catalog.find(entry => entry.identity !== policy.identity);
  const stock = { manifest: { modelId: other.id }, manifestHash: other.identity.slice(7) };
  assert.equal(await retainedModelSource(other, async () => ({ loadPersistentModelSource: () => stock })), stock);
});

test('the served worker bootstraps and hashes a real File through its origin-relative WASM import', { timeout: 5000 }, async t => {
  const { Worker } = await import('node:worker_threads');
  const { once } = await import('node:events');
  const { resolveServedFile } = await import('../../server/browser-roots.js');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const asset = name => pathToFileURL(process.env.REPLOID_TEST_HOSTING_DIRECTORY
    ? join(process.env.REPLOID_TEST_HOSTING_DIRECTORY, name) : resolveServedFile(name)).href;
  // Use Node's module worker and actual packaged bytes; bridge only origin resolution and worker messaging.
  const bootstrap = `
    const { parentPort, workerData } = require('node:worker_threads');
    require('node:module').registerHooks({ resolve(specifier, context, next) {
      return next(specifier === workerData.wasmPath ? workerData.wasm : specifier, context);
    } });
    globalThis.postMessage = data => parentPort.postMessage(data);
    parentPort.on('message', data => globalThis.onmessage({ data }));
    import(workerData.entry).catch(e => { throw e; });
  `;
  const wasmPath = '/vendor/blake3-wasm/2.1.5/browser.js';
  const worker = new Worker(bootstrap, { eval: true, workerData: { entry: asset('host/blake3-file-worker.js'), wasmPath, wasm: asset(wasmPath) } });
  t.after(() => worker.terminate());
  assert.deepEqual(await once(worker, 'message'), [{ ready: true }]);
  const bytes = Uint8Array.of(0, 12, 88, 90, 172);
  const reply = once(worker, 'message');
  worker.postMessage({ index: 4, file: new File([bytes], 'test.bin') });
  assert.deepEqual(await reply, [{ index: 4, digest: await computeHash(bytes, 'blake3') }]);
});
