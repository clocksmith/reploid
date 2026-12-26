import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { computeHash } from 'dopplerx/tooling/storage';
import { initializeBlake3 } from '../../shared/vendor/fuzdev-blake3-wasm/0.2.1/browser.js';
import { digestChunkBytes, digestFile, digestStored } from '../../shared/host/blake3-file-digest.js';
import { verifySnapshotSource } from '../../shared/host/verified-inkling-cache.js';
import { retainedModelSource } from '../../shared/host/model-acquisition.js';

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

test('shards are held before they are hashed, read through the held files, and let go with the source', async () => {
  for (const pipeline of [false, true]) {
    const f = await fixture(), events = [];
    const openReaders = async (directory, paths) => {
      assert.equal(directory, f.directory); events.push('hold ' + paths.join(' '));
      return { read: async (path, at, length) => { events.push(`read ${path} ${at} ${length}`); return f.records.get(path).slice(at, at + length).arrayBuffer(); },
        close: async () => { events.push('close'); } };
    };
    const openWorker = async () => ({ verify: (index, file) => { events.push('hash'); return digestFile(file, implementation); }, close() {} });
    const source = await verifySnapshotSource(f.model, f.directory, { openWorker, openReaders, pipeline });
    await source.verificationReady;
    assert.deepEqual(events, ['hold shard-0 shard-1', 'hash', 'hash']);
    assert.deepEqual(new Uint8Array(await source.storageContext.loadShardRange(0, 29, 40)), f.old.slice(29, 69));
    assert.deepEqual([...new Uint8Array(await source.storageContext.loadShard(1))], [14, 98, 56, 1]);
    await source.storageContext.close();
    assert.deepEqual(events.slice(3), ['read shard-0 29 40', 'read shard-1 0 4', 'close']);

    const bad = await fixture(), replacement = new Uint8Array(await bad.records.get('shard-1').arrayBuffer());
    replacement[0] ^= 1; bad.records.set('shard-1', new Blob([replacement]));
    let closed = 0;
    const failing = verifySnapshotSource(bad.model, bad.directory, { openWorker, pipeline,
      openReaders: async () => ({ read: async () => { throw Error('unverified bytes were read'); }, close: async () => { closed++; } }) });
    if (pipeline) await assert.rejects((await failing).storageContext.loadShardRange(1, 0, 4), /mismatch|closed/); else await assert.rejects(failing, /mismatch/);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(closed, 1);
  }
});

test('a SHA-256 model whose catalog entry leaves the shards to its pinned manifest is checked the same way', async () => {
  const f = await fixture(), manifest = JSON.parse(await f.records.get('manifest.json').text());
  manifest.hashAlgorithm = 'sha256';
  for (const shard of manifest.shards) shard.hash = sha(new Uint8Array(await f.records.get(shard.filename).arrayBuffer()));
  const text = JSON.stringify(manifest), [entry] = f.model.source.files;
  const model = { ...f.model, identity: 'sha256:' + sha(text), source: { files: [{ ...entry, hash: sha(text), sizeBytes: text.length }, f.model.source.files.at(-1)] } };
  f.records.set('manifest.json', new Blob([text]));
  const source = await verifySnapshotSource(model, f.directory);
  assert.deepEqual([source.verification.method, source.verification.shards, source.totalBytes], ['sha256-browser', 2, f.old.length + 4]);
  assert.deepEqual([...new Uint8Array(await source.storageContext.loadShardRange(1, 1, 3))], [98, 56, 1]);
  await source.storageContext.close();
  f.records.set('shard-1', new Blob([Uint8Array.of(14, 98, 56, 2)]));
  await assert.rejects(verifySnapshotSource(model, f.directory), /checksum mismatch: shard-1/);
  // Readers that can hash check the files they hold, and the page reads none of them for it.
  const asked = [], openReaders = async () => ({ close: async () => {}, sha256: async path => { asked.push(path); return sha(new Uint8Array(await f.records.get(path).arrayBuffer())); } });
  const openWorker = async () => ({ close() {}, verify() { throw Error('the page hashed a file'); } });
  await assert.rejects(verifySnapshotSource(model, f.directory, { openReaders, openWorker }), /checksum mismatch: shard-1/);
  f.records.set('shard-1', new Blob([Uint8Array.of(14, 98, 56, 1)]));
  await (await verifySnapshotSource(model, f.directory, { openReaders, openWorker })).storageContext.close();
  assert.deepEqual([...new Set(asked)], ['shard-0', 'shard-1']);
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
  const { openVerifiedInklingCache } = await import('../../shared/host/verified-inkling-cache.js');
  const { readFile } = await import('node:fs/promises');
  const { resolveServedFile } = await import('../../server/browser-roots.js');
  const policy = JSON.parse(await readFile(resolveServedFile('config/chat-files.json'))).retainedModelVerification;
  assert.equal(policy.method, 'wasm-workers');
  const catalog = JSON.parse(await readFile(resolveServedFile('config/chat-models.json')));
  const model = catalog.find(entry => entry.id === 'inkling-2-mini-text-bf16-af32');
  assert.ok(policy.identities.includes(model.identity));
  for (const identity of policy.identities) assert.equal(catalog.filter(entry => entry.identity === identity).length, 1);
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
  const wasmPath = '/vendor/fuzdev-blake3-wasm/0.2.1/browser.js';
  const worker = new Worker(bootstrap, { eval: true, workerData: { entry: asset('host/blake3-file-worker.js'), wasmPath, wasm: asset(wasmPath) } });
  t.after(() => worker.terminate());
  assert.deepEqual(await once(worker, 'message'), [{ ready: true }]);
  const bytes = Uint8Array.of(0, 12, 88, 90, 172);
  const reply = once(worker, 'message');
  worker.postMessage({ index: 4, file: new File([bytes], 'test.bin') });
  assert.deepEqual(await reply, [{ index: 4, digest: await computeHash(bytes, 'blake3') }]);
});

test('pipelined verification gates shard reads, prioritizes requested shards, and rejects unread corruption', async () => {
  const { createReploidDopplerRuntimeService } = await import('../../shared/infrastructure/doppler-runtime-service.js');
  const { DOPPLER_BROWSER_RUNTIME_VERSION } = await import('../../shared/config/doppler-local-models.js');
  const f = await fixture();
  const order = [];
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const gatedOpenWorker = async () => ({
    verify: async (index, file) => {
      order.push(index);
      await gates[index].promise;
      return digestFile(file, implementation);
    },
    close: () => { f.state.closed++; }
  });
  const source = await verifySnapshotSource(f.model, f.directory, { openWorker: gatedOpenWorker, concurrency: 1, pipeline: true });
  assert.equal(source.verification.pipelined, true);
  assert.equal(source.verification.elapsedMs, null);
  const readShard1 = source.storageContext.loadShardRange(1, 1, 2);
  let resolvedEarly = false;
  readShard1.then(() => { resolvedEarly = true; });
  await Promise.resolve();
  assert.equal(resolvedEarly, false);
  gates[0].resolve();
  gates[1].resolve();
  assert.deepEqual([...new Uint8Array(await readShard1)], [98, 56]);
  const summary = await source.verificationReady;
  assert.equal(summary.shards, 2);
  assert.equal(summary.pipelined, true);
  assert.equal(source.verification.shards, 2);
  assert.equal(typeof source.verification.elapsedMs, 'number');
  source.storageContext.close();

  // A session opens on checked files alone; a corrupt shard found later ends it, and no read returns that shard.
  const bad = await fixture();
  const corruptBytes = new Uint8Array(await bad.records.get('shard-1').arrayBuffer());
  corruptBytes[0] ^= 1;
  bad.records.set('shard-1', new Blob([corruptBytes]));
  const badGates = [Promise.withResolvers(), Promise.withResolvers()];
  const badSource = await verifySnapshotSource(bad.model, bad.directory, {
    openWorker: async () => ({
      verify: async (index, file) => {
        await badGates[index].promise;
        return digestFile(file, implementation);
      },
      close: () => {}
    }),
    concurrency: 1,
    pipeline: true
  });
  let sessionClosed = false;
  const service = createReploidDopplerRuntimeService({
    expectedVersion: DOPPLER_BROWSER_RUNTIME_VERSION,
    loadModule: async () => ({
      DOPPLER_VERSION: DOPPLER_BROWSER_RUNTIME_VERSION,
      dr: {
        open: async src => {
          await src.storageContext.loadShardRange(0, 0, 4);
          return { schema: 'doppler.scoped-session/v1', loaded: true, close: async () => { sessionClosed = true; } };
        }
      }
    })
  });
  const openPromise = service.open({ scope: 'test-pipe', source: badSource });
  badGates[0].resolve();
  const session = await openPromise;
  assert.equal(service.get('test-pipe'), session);
  assert.equal(sessionClosed, false);
  const waiting = badSource.storageContext.loadShardRange(1, 0, 4);
  badGates[1].resolve();
  await assert.rejects(waiting, /Cached shard checksum mismatch: shard-1/);
  await assert.rejects(badSource.verificationReady, /Cached shard checksum mismatch: shard-1/);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(sessionClosed, true);
  assert.equal(service.get('test-pipe'), null);
  await assert.rejects(badSource.storageContext.loadShardRange(0, 0, 4), /Cached shard checksum mismatch: shard-1/);
});

test('cancelling after a session opened leaves the remaining checks running; before that it stops them', async () => {
  for (const opened of [true, false]) {
    const f = await fixture(), gate = Promise.withResolvers(), caller = new AbortController();
    const openWorker = async () => ({ close() {}, verify: async (index, file) => { if (index) await gate.promise; return digestFile(file, implementation); } });
    const source = await verifySnapshotSource(f.model, f.directory, { openWorker, concurrency: 1, pipeline: true, signal: caller.signal });
    await source.storageContext.loadShardRange(0, 0, 4);
    if (opened) source.detach();
    caller.abort(Error('owner cancelled'));
    gate.resolve();
    if (opened) assert.equal((await source.verificationReady).shards, 2); else await assert.rejects(source.verificationReady, /owner cancelled/);
    await source.storageContext.close();
  }
});

test('a held file is hashed through its access handle, which is closed again; an unheld one through its snapshot', async () => {
  const f = await fixture(), asked = [];
  const openWorker = async () => ({ close() {}, verify: (index, file, held) => { asked.push(held && held.path); return digestFile(file, implementation); } });
  const openReaders = async () => ({ read: async () => new ArrayBuffer(0), close: async () => {} });
  await (await verifySnapshotSource(f.model, f.directory, { openWorker, openReaders })).storageContext.close();
  await (await verifySnapshotSource(f.model, f.directory, { openWorker, openReaders: async () => null })).storageContext.close();
  assert.deepEqual(asked, ['shard-0', 'shard-1', false, false]);
  const handle = bytes => ({ getSize: () => bytes.length, read(into, { at }) { const part = bytes.subarray(at, at + into.length); into.set(part); return part.length; } });
  assert.equal(await digestStored(handle(f.old), implementation), await computeHash(f.old, 'blake3'));
  await assert.rejects(async () => digestStored({ ...handle(f.old), getSize: () => f.old.length + 1 }, implementation), /ended early/);
});

/** The fixture with files that carry a time, a store for the saved check, and a verifier that waits for `gate`. */
async function savedFixture() {
  const f = await fixture(), saved = new Map(), hashed = [];
  for (const [name, blob] of f.records) f.records.set(name, new File([blob], name, { lastModified: 1000 }));
  const savedChecks = { take: id => { const times = saved.get(id) ?? null; saved.delete(id); return times; }, save: (id, times) => { saved.set(id, times); } };
  const open = (options = {}) => verifySnapshotSource(f.model, f.directory, { pipeline: true, trustChecked: true, savedChecks, quietMs: 0,
    openReaders: async () => null, openWorker: async () => ({ close() {}, verify: async (index, file) => { hashed.push(index); await options.gate; return digestFile(file, implementation); } }), ...options });
  const replace = (name, change, lastModified = 1000) => f.records.get(name).arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer); change(bytes); f.records.set(name, new File([bytes], name, { lastModified })); });
  return { ...f, saved, hashed, open, replace };
}

test('after a complete check, the next opening reads unchanged files at once and checks them once the model stops reading', async () => {
  const f = await savedFixture(), first = await f.open();
  assert.equal(first.verification.trusted, undefined);
  await first.verificationReady; await first.storageContext.close();
  assert.deepEqual([...f.saved.values()], [[1000, 1000]]);
  f.hashed.length = 0;
  const next = await f.open({ quietMs: 40 });
  assert.equal(next.verification.trusted, true);
  for (let turn = 0; turn < 4; turn++) {
    assert.deepEqual([...new Uint8Array(await next.storageContext.loadShardRange(1, 1, 3))], [98, 56, 1]);
    assert.deepEqual(f.hashed, []);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.equal(f.saved.size, 0, 'the saved check is used once');
  assert.deepEqual([(await next.verificationReady).shards, f.hashed.toSorted()], [2, [0, 1]]);
  assert.deepEqual([...f.saved.values()], [[1000, 1000]]);
  await next.storageContext.close();
});

test('a visit that ends before its files were checked again leaves the next one to check first', async () => {
  const f = await savedFixture();
  await (await f.open()).verificationReady;
  const early = await f.open({ quietMs: 60000 });
  await early.storageContext.loadShardRange(0, 0, 4);
  await early.storageContext.close();
  await assert.rejects(early.verificationReady, /closed/);
  assert.equal(f.saved.size, 0);
  const gate = Promise.withResolvers(), next = await f.open({ gate: gate.promise });
  assert.equal(next.verification.trusted, undefined);
  let answered = false;
  const waiting = next.storageContext.loadShardRange(1, 0, 4).then(() => { answered = true; });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(answered, false);
  gate.resolve(); await waiting; await next.verificationReady; await next.storageContext.close();
});

test('a file that changed, or a list of another length, is checked before it is read; so is every file of a source opened for others', async () => {
  const f = await savedFixture(), [identity] = [f.model.identity];
  for (const prepare of [() => f.replace('shard-1', () => {}, 1001), () => { f.saved.set(identity, [1000]); }, () => { f.saved.set(identity, 'damaged'); }]) {
    f.saved.set(identity, [1000, 1000]); await prepare();
    const source = await f.open();
    assert.equal(source.verification.trusted, undefined);
    await source.verificationReady; await source.storageContext.close();
  }
  f.saved.set(identity, [1000, 1001]);
  for (const options of [{ trustChecked: false }, { pipeline: false }]) {
    const source = await f.open(options);
    assert.equal(source.verification.trusted, undefined);
    await source.verificationReady; await source.storageContext.close();
    assert.deepEqual(f.saved.get(identity), [1000, 1001]);
  }
  // Browser storage refuses a file that is gone; the ordinary check then reports it.
  const gone = new DOMException('test: absent', 'NotFoundError'), present = f.directory.getFileHandle;
  f.directory.getFileHandle = async name => { if (name === 'shard-1') throw gone; return present(name); };
  const missing = await f.open();
  assert.equal(missing.verification.trusted, undefined);
  await assert.rejects(missing.verificationReady, error => error === gone);
});

test('damage that kept a file\'s size and time is found by the later check, which ends the source and the trust', async () => {
  const f = await savedFixture();
  await (await f.open()).verificationReady;
  await f.replace('shard-1', bytes => { bytes[0] ^= 1; });
  const source = await f.open({ quietMs: 20 });
  assert.equal(source.verification.trusted, true);
  await source.storageContext.loadShardRange(1, 0, 4);
  await assert.rejects(source.verificationReady, /Cached shard checksum mismatch: shard-1/);
  await assert.rejects(async () => source.storageContext.loadShardRange(0, 0, 4), /Cached shard checksum mismatch: shard-1/);
  assert.equal(f.saved.size, 0);
  const next = await f.open();
  assert.equal(next.verification.trusted, undefined);
  await assert.rejects(next.storageContext.loadShardRange(1, 0, 4), /mismatch/);
});
