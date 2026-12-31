// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createNativeModelFiles } from '../../server/native-model-files.js';
import { createNativeWholeModel } from '../../server/native-whole-model.js';
import { findUnfitStages, openNativePartition } from '../../server/native-partition.js';
import { withNativePartitionCaps } from '../../server/native-partition-limits.js';
import { openNativeModelSource } from '../../server/native-model-source.js';
import * as pieceRuntime from 'dopplerx/partitions';
import { resolveServedFile } from '../../server/browser-roots.js';
import { selectPartitionPlan } from '../../shared/host/work-partition-plan.js';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import { fillStageModelDirectory, stageModelFillPlan } from '../../server/native-stage-model-fill.js';
import { STAGE_DIRECTORY_PARTIAL, STAGE_DIRECTORY_RECORD, admitStageRanges, holdStageDirectory, rangesDigest } from '../../server/native-stage-directory.js';
import { fillWholeModelDirectory, wholeModelDirectoryComplete } from '../../server/native-whole-model-fill.js';
import policy from '../../shared/config/chat-files.json' with { type: 'json' };
import { channels } from '../helpers/memory-peer-network.js';

// Everything is Doppler's own but the GPU buffer limit, which needs a device; no test here opens one.
vi.mock('dopplerx/partitions', async importOriginal => ({ ...await importOriginal(), configureDeviceMemoryBudget: vi.fn(async () => {}) }));
const roots = [], hosts = [];
afterEach(async () => {
  await Promise.allSettled(hosts.splice(0).map(host => host.close()));
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function folder() { const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-stage-fill-'))); roots.push(root); return root; }
const ORIGIN = { schema: 'reploid.native-model-origins/v1' };
const PIECE = 64 * 1024;

/** Three shards of `perShard` pieces that alternate between the stages, so each stage touches every shard. In the
 * second shard one piece of stage 1 is all zeros: exactly what a hole reads as. */
/** Windows gives a file its whole size on disk; elsewhere the bytes it does not hold take none. */
const HOLES = process.platform !== 'win32';
function tinyModel({ size = PIECE, perShard = 4, twin = null } = {}) {
  const shards = [], files = [], tensors = {}, content = new Map(); let serial = 0, zero = null;
  for (let s = 0; s < 3; s++) {
    const filename = `shard_0000${s}.bin`, pieces = [], chunks = [];
    for (let p = 0; p < perShard; p++) {
      const owner = p % 2, bytes = Buffer.alloc(size, 1 + serial % 250); bytes.writeUInt32LE(++serial);
      if (s === 1 && p === 1) bytes.fill(0);
      if (twin && twin.some(place => place.path === filename && place.offset === p * size)) bytes.fill(251); // the same content at both places
      const piece = { offset: p * size, size, identity: 'sha256:' + hash(bytes) };
      if (s === 1 && p === 1) zero = { ...piece, path: filename };
      pieces.push(piece); chunks.push(bytes);
      let group = `layer.${owner}`;
      if (s === 0 && p === 0) group = 'embed'; else if (s === 2 && p === perShard - 1) group = 'head';
      tensors[`t${s}.${p}`] = { group, shard: s, offset: piece.offset, size };
    }
    const whole = Buffer.concat(chunks); content.set(filename, whole);
    shards.push({ index: s, filename, size: whole.length, hash: hash(whole) }); files.push({ path: filename, size: whole.length, pieces });
  }
  const tokenizer = Buffer.from('{"tiny":"tokenizer"}'); content.set('tokenizer.json', tokenizer);
  files.push({ path: 'tokenizer.json', size: tokenizer.length, pieces: [{ offset: 0, size: tokenizer.length, identity: 'sha256:' + hash(tokenizer) }] });
  const manifest = { modelId: 'tiny-split', hashAlgorithm: 'sha256', architecture: { numLayers: 2, hiddenSize: 8, vocabSize: 16 }, inference: { output: { tieWordEmbeddings: false } }, tensors, shards };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const index = { schema: 'doppler.verified-pieces/v1', manifestIdentity: 'sha256:' + hash(manifestBytes), maxPieceBytes: Math.max(size, tokenizer.length), files };
  const indexBytes = Buffer.from(JSON.stringify(index));
  content.set('manifest.json', manifestBytes); content.set('tiny-pieces.json', indexBytes);
  const pinned = (name, role) => ({ path: name, role, sizeBytes: content.get(name).length, hashAlgorithm: 'sha256', hash: hash(content.get(name)) });
  const model = { id: 'tiny-split', identity: 'sha256:' + hash(manifestBytes),
    source: { files: [pinned('manifest.json', 'model-manifest'), pinned('tokenizer.json', 'tokenizer'), pinned('tiny-pieces.json', 'model-piece-index')] } };
  const plan = pieceRuntime.createOrderedLayerPartitionPlanFromManifest(manifest, { splitLayers: [1], activationDtype: 'f32', activationPrecision: 'f32' });
  const weights = files.slice(0, 3).flatMap(file => file.pieces.map((piece, p) => ({ ...piece, path: file.path, stage: p % 2 })));
  return { model, manifest, index, plan, planId: pieceRuntime.hashLayerPartitionPlan(plan), content, zero, weights, size,
    ofStage: stage => weights.filter(piece => piece.stage === stage),
    bytesOf: piece => content.get(piece.path).subarray(piece.offset, piece.offset + piece.size) };
}

async function placeWhole(t, root, names = [...t.content.keys()]) { for (const name of names) await fs.writeFile(path.join(root, name), t.content.get(name)); }
/** The manifest and piece index come with the release for a real split model; here they start in the transfer cache. */
async function seedMetadata(t, cache) {
  for (const file of t.model.source.files.filter(row => row.role !== 'tokenizer')) await fs.writeFile(path.join(cache, 'sha256-' + file.hash), t.content.get(file.path));
}
const names = async root => (await fs.readdir(root)).filter(name => !name.startsWith('.')).sort();
const cacheBytes = async cache => { let sum = 0; for (const name of await fs.readdir(cache)) if (!name.includes('supply')) sum += (await fs.stat(path.join(cache, name))).size; return sum; };
const snapshot = async root => Promise.all((await fs.readdir(root)).sort().map(async name => [name, hash(await fs.readFile(path.join(root, name)))]));

/** Hosts joined by an in-memory network. Every control message is recorded; `served` is what suppliers delivered. */
function network() {
  const stores = [], callbacks = [], messages = [], served = [], ids = [];
  return { messages, served, ids,
    async host(modelDirectory, cacheDirectory, options = {}) {
      const i = stores.length; stores.push(new Map()); ids.push(String(i));
      const transport = { getPeerId: () => String(i), getConnectedPeers: () => ids.filter(id => id !== String(i)).map(id => ({ id })),
        onMessage: (type, fn) => stores[i].set(type, fn), onDataChannel: (_, fn) => { callbacks[i] = fn; return () => {}; },
        sendToPeer(peer, type, payload) { const message = structuredClone(payload); messages.push({ from: i, type, message }); queueMicrotask(() => stores[Number(peer)].get(type)?.(String(i), message)); return true; },
        broadcast(type, payload) { for (const peer of this.getConnectedPeers()) this.sendToPeer(peer.id, type, payload); },
        openDataChannel(peer) { const [left, right] = channels(); callbacks[Number(peer)](String(i), right); return left; } };
      const host = await createNativeModelFiles({ transport, modelDirectory, cacheDirectory, observeServed: row => served.push(row), ...options });
      hosts.push(host); return host;
    } };
}
const stageOptions = (t, stageIndex = 0, extra = {}) => ({ stageIndex, resolvePlan: () => ({ plan: t.plan, planId: t.planId }), ...extra });
/** The fill alone, with its bytes from memory. */
function direct(t, root, extra = {}) {
  const requested = [];
  return { requested, run: (options = {}) => fillStageModelDirectory({ root, model: t.model, manifest: t.manifest, index: t.index, plan: t.plan, planId: t.planId,
    stageIndex: 0, freeBytes: async () => 2 ** 40, readMetadata: async file => new Uint8Array(t.content.get(file.path)),
    acquire: async piece => { requested.push(piece); return { bytes: new Uint8Array(t.bytesOf(piece)), source: 'memory' }; }, ...extra, ...options }) };
}

it('T1: fills one stage from a peer through a cache smaller than the stage and asks for nothing of the other stage', async () => {
  const t = tinyModel(), net = network(), whole = await folder(), root = await folder(), cache = await folder();
  await placeWhole(t, whole);
  const assigned = t.ofStage(0), assignedBytes = assigned.length * t.size, maxCacheBytes = 3 * PIECE;
  expect(maxCacheBytes).toBeLessThan(assignedBytes);
  const requester = await net.host(root, cache, { maxCacheBytes }), supplier = await net.host(whole, await folder());
  await seedMetadata(t, cache); await supplier.share(t.model, true);
  let peak = 0; const measuring = [];
  const result = await requester.fillStageModel(t.model, stageOptions(t, 0, { onProgress: () => measuring.push(cacheBytes(cache).then(size => { peak = Math.max(peak, size); })) }));
  await Promise.all(measuring);
  expect(result).toMatchObject({ complete: true, filled: true, assignedBytes, fetchedPieces: assigned.length + 1, sources: { 'authorized-custody-peers': { pieces: assigned.length + 1 } } });
  // Neither asked for nor delivered: no message from the requester names a piece of stage 1.
  const asked = JSON.stringify(net.messages.filter(row => row.from === 0));
  for (const piece of t.ofStage(1)) expect(asked).not.toContain(piece.identity.slice(7));
  for (const piece of assigned) expect(asked).toContain(piece.identity.slice(7));
  await vi.waitFor(() => expect(net.served.reduce((sum, row) => sum + row.deliveredBytes, 0)).toBe(assignedBytes + t.content.get('tokenizer.json').length));
  expect(peak).toBeLessThanOrEqual(maxCacheBytes);
  expect(await names(root)).toEqual(['manifest.json', 'shard_00000.bin', 'shard_00001.bin', 'shard_00002.bin', STAGE_DIRECTORY_RECORD, 'tiny-pieces.json', 'tokenizer.json']);
  let blocks = 0;
  for (const shard of t.manifest.shards) { const stat = await fs.stat(path.join(root, shard.filename)); expect(stat.size).toBe(shard.size); blocks += stat.blocks * 512; }
  expect(blocks).toBeGreaterThanOrEqual(assignedBytes); if (HOLES) expect(blocks).toBeLessThanOrEqual(assignedBytes + assigned.length * 8192);
  // The stage then opens from disk alone; a range of the other stage is absent, not zeros.
  net.ids.length = 1;
  const source = await requester.preparePartitionSource(t.model, { stage: opening(t) });
  try {
    for (const piece of assigned) expect(hash(new Uint8Array(await source.storage.loadShardRange(Number(piece.path[10]), piece.offset, piece.size)))).toBe(piece.identity.slice(7));
    const other = t.ofStage(1)[0];
    await expect(source.storage.loadShardRange(0, other.offset, other.size)).rejects.toThrow();
  } finally { await source.storage.close(); }
  expect((await names(cache)).filter(name => assigned.some(piece => name.includes(piece.identity.slice(7))))).toEqual([]);
});

it('T1: asks a pinned origin for exact ranges and refuses a whole file or a longer range in their place', async () => {
  const t = tinyModel();
  const modelOrigins = { ...ORIGIN, origins: { [t.model.id]: { kind: 'huggingface', modelIdentity: t.model.identity, repoId: 'a/b', revision: 'c'.repeat(40), path: 'm' } } };
  const attempt = async answer => {
    const root = await folder(), cache = await folder(), ranges = [];
    const host = await network().host(root, cache, { modelOrigins, peerGraceMs: 0, originFetch: async (url, { headers }) => {
      const name = url.split('/').at(-1), [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.range).map(Number); ranges.push({ path: name, offset: from, size: to - from + 1 });
      return answer(t.content.get(name), from, to); } });
    await seedMetadata(t, cache);
    return { root, ranges, outcome: await host.fillStageModel(t.model, stageOptions(t)).catch(error => error) };
  };
  const exact = (body, from, to) => new Response(body.subarray(from, to + 1), { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${body.length}` } });
  const good = await attempt(exact);
  expect(good.outcome).toMatchObject({ complete: true, filled: true });
  const key = row => `${row.path}:${row.offset}:${row.size}`;
  expect(good.ranges.map(key).sort()).toEqual([...t.ofStage(0), { path: 'tokenizer.json', offset: 0, size: t.content.get('tokenizer.json').length }].map(key).sort());
  for (const bad of [body => new Response(body, { status: 200 }),
    (body, from, to) => new Response(body.subarray(from, to + 2), { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${body.length}` } })]) {
    const refused = await attempt(bad);
    expect(refused.outcome.code).toMatch(/^MODEL_ORIGIN_/);
    expect(await names(refused.root)).toContain(STAGE_DIRECTORY_PARTIAL);
    if (HOLES) for (const shard of t.manifest.shards) expect((await fs.stat(path.join(refused.root, shard.filename))).blocks).toBe(0);
  }
});

it('T2: a directory with one stage is never taken for a whole model, during or after its fill', async () => {
  const t = tinyModel(), root = await folder(), fill = direct(t, root); let checked = 0;
  const refuse = async () => {
    const before = await snapshot(root), fetched = vi.fn(), refusal = { code: 'STAGE_DIRECTORY_NOT_WHOLE_MODEL' };
    await expect(wholeModelDirectoryComplete(root, t.model)).rejects.toMatchObject(refusal);
    await expect(fillWholeModelDirectory({ root, model: t.model, manifest: t.manifest, index: t.index, acquire: fetched, readMetadata: fetched, freeBytes: async () => 2 ** 40 })).rejects.toMatchObject(refusal);
    const net = network(), host = await net.host(root, await folder());
    await expect(host.fillWholeModel(t.model)).rejects.toMatchObject(refusal);
    expect(net.messages).toEqual([]);
    const nativeGpu = vi.fn(), runner = createNativeWholeModel({ model: t.model, modelDirectory: root, nativeGpu, service: {} });
    await expect(runner.contribute(true)).rejects.toMatchObject(refusal);
    expect(nativeGpu).not.toHaveBeenCalled(); expect(fetched).not.toHaveBeenCalled();
    expect(await snapshot(root)).toEqual(before); checked++;
  };
  let first = true;
  await fill.run({ acquire: async piece => {
    if (first) {
      first = false;
      // Marked before the first shard existed, and every shard already has its full size: only the record tells.
      for (const shard of t.manifest.shards) expect((await fs.stat(path.join(root, shard.filename))).size).toBe(shard.size);
      await placeWhole(t, root, ['manifest.json', 'tokenizer.json']); await refuse();
    }
    return { bytes: new Uint8Array(t.bytesOf(piece)), source: 'memory' };
  } });
  expect(await names(root)).toContain(STAGE_DIRECTORY_RECORD); await refuse();
  expect(checked).toBe(2);
});

it('T2: the record exists before the first shard file', async () => {
  const t = tinyModel(), root = await folder(), open = fs.open, seen = [];
  const spy = vi.spyOn(fs, 'open').mockImplementation(async (file, ...rest) => {
    if (/shard_\d+\.bin$/.test(String(file)) && !seen.length) seen.push(await fs.readdir(root));
    return open(file, ...rest);
  });
  try { await direct(t, root).run(); } finally { spy.mockRestore(); }
  expect(seen[0].filter(name => !name.startsWith('.'))).toEqual([STAGE_DIRECTORY_PARTIAL]);
});

it('T2b: refuses a directory that is not this exact stage before writing anything', async () => {
  const t = tinyModel(), other = tinyModel({ perShard: 6 });
  const refuse = async (root, options = {}) => {
    const before = await snapshot(root), fill = direct(t, root);
    await expect(fill.run(options)).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_CONFLICT' });
    expect(await snapshot(root)).toEqual(before); expect(fill.requested).toEqual([]);
  };
  const whole = await folder(); await placeWhole(t, whole); await refuse(whole);
  const unmarked = await folder(); await fs.writeFile(path.join(unmarked, 'notes.txt'), 'mine'); await refuse(unmarked);
  const foreignModel = await folder(); await direct(other, foreignModel).run(); await refuse(foreignModel);
  const stage = await folder(); await direct(t, stage).run();
  await refuse(stage, { planId: 'sha256:' + 'b'.repeat(64) }); await refuse(stage, { stageIndex: 1 });
  const edited = async (name, change) => {
    const root = await folder(); await direct(t, root).run();
    const record = JSON.parse(await fs.readFile(path.join(root, STAGE_DIRECTORY_RECORD))); change(record);
    await fs.rm(path.join(root, STAGE_DIRECTORY_RECORD)); await fs.writeFile(path.join(root, name), JSON.stringify(record)); await refuse(root);
  };
  await edited(STAGE_DIRECTORY_PARTIAL, record => { record.rangesDigest = 'sha256:' + 'c'.repeat(64); });
  await edited(STAGE_DIRECTORY_PARTIAL, record => { record.indexSha256 = 'd'.repeat(64); });
  await edited(STAGE_DIRECTORY_RECORD, record => { record.schema = 'reploid.stage1-stage-directory/v1'; });
  const torn = await folder(); await direct(t, torn).run(); await fs.writeFile(path.join(torn, STAGE_DIRECTORY_RECORD), '{"schema":'); await refuse(torn);
  // Through the host an owner's existing copy is no error: it is left alone and read as before.
  const net = network(), host = await net.host(whole, await folder()), before = await snapshot(whole);
  expect(await host.fillStageModel(t.model, stageOptions(t))).toEqual({ complete: false, filled: false, reason: 'existing-directory' });
  expect(await snapshot(whole)).toEqual(before);
});

it('T2b: one of two fills of a directory works on it; a killed one leaves no lock behind', async () => {
  const t = tinyModel(), root = await folder(), gate = Promise.withResolvers(), started = Promise.withResolvers(), first = direct(t, root), second = direct(t, root);
  const running = first.run({ acquire: async piece => { started.resolve(); await gate.promise; return { bytes: new Uint8Array(t.bytesOf(piece)), source: 'memory' }; } });
  await started.promise;
  await expect(second.run()).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_BUSY' });
  expect(second.requested).toEqual([]); gate.resolve();
  expect(await running).toMatchObject({ filled: true });
  expect(await second.run()).toMatchObject({ complete: true, filled: false });
  const held = await folder(), module = new URL('../../server/native-stage-directory.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `const { holdStageDirectory } = await import(${JSON.stringify(module)}); await holdStageDirectory(${JSON.stringify(held)}); console.log('held'); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(child.stdout, 'data');
  await expect(holdStageDirectory(held)).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_BUSY' });
  child.kill('SIGKILL'); await once(child, 'exit');
  (await holdStageDirectory(held))();
});

it('T3: an unfinished stage offers nothing; a finished one offers its own ranges, never a hole or a whole shard', async () => {
  // More pieces than one inventory may list, which makes a whole copy offer whole shards instead of pieces.
  const perShard = 2 * Math.ceil((policy.maxInventoryFiles * policy.maxInventoryPages + 2) / 6), t = tinyModel({ size: 8, perShard });
  expect(t.weights.length).toBeGreaterThan(policy.maxInventoryFiles * policy.maxInventoryPages);
  const root = await folder(), cache = await folder(), net = network(), supplier = await net.host(root, cache);
  const offers = () => net.messages.filter(row => row.type === 'reploid:custody-offer').flatMap(row => row.message.artifacts ?? row.message.files);
  await net.host(await folder(), await folder());
  await expect(direct(t, root).run({ acquire: async piece => { if (piece.path === 'shard_00002.bin') throw new Error('stopped'); return { bytes: new Uint8Array(t.bytesOf(piece)), source: 'memory' }; } })).rejects.toThrow('stopped');
  expect((await supplier.share(t.model, true)).offeredFileCount).toBe(0); expect(offers()).toEqual([]);
  await direct(t, root).run();
  await supplier.share(t.model, true);
  const offered = new Set(offers().filter(file => file.role === 'model-weights').map(file => file.hash)), wanted = t.ofStage(0).map(piece => piece.identity.slice(7));
  for (const id of wanted) expect(offered.has(id)).toBe(true);
  expect(offered.size).toBe(wanted.length + 1); // and the tokenizer's piece
  expect(offered.has(t.zero.identity.slice(7))).toBe(false);
  expect(offers().some(file => file.path.startsWith('shard_'))).toBe(false);
  expect(supplier.getState().cache.quarantined).toEqual([]);
}, 60_000);

it('T3: sharing approved before the stage arrived covers it once it is complete', async () => {
  const t = tinyModel(), net = network(), whole = await folder(), cache = await folder(); await placeWhole(t, whole);
  const host = await net.host(await folder(), cache), supplier = await net.host(whole, await folder()); await seedMetadata(t, cache);
  await supplier.share(t.model, true); await host.share(t.model, true);
  const before = host.getState().offeredFileCount;
  await host.fillStageModel(t.model, stageOptions(t));
  // The tokenizer is one piece here, so its file and its piece are one offer.
  expect(host.getState().offeredFileCount).toBe(before + t.ofStage(0).length + 1);
});

it('T3: sharing approved just as the stage is finished covers it', async () => {
  const t = tinyModel(), net = network(), whole = await folder(), root = await folder(), cache = await folder(); await placeWhole(t, whole);
  const host = await net.host(root, cache), supplier = await net.host(whole, await folder()); await seedMetadata(t, cache); await supplier.share(t.model, true);
  // The owner approves right before the last rename; that sharing sees the unfinished record and goes on only after the rename.
  const readFile = fs.readFile, rename = fs.rename, looked = [], renamed = Promise.withResolvers(); let sharing = null;
  const reads = vi.spyOn(fs, 'readFile').mockImplementation((file, ...rest) => {
    const read = readFile.call(fs, file, ...rest);
    if (!sharing || !String(file).startsWith(path.join(root, 'stage-directory'))) return read;
    looked.push(read.catch(() => { /* only when it settled matters here */ })); return renamed.promise.then(() => read);
  });
  const renames = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to !== path.join(root, STAGE_DIRECTORY_RECORD)) return rename.call(fs, from, to);
    sharing = {}; sharing.done = host.share(t.model, true); await vi.waitFor(() => expect(looked).toHaveLength(2)); await Promise.all(looked);
    await rename.call(fs, from, to); setTimeout(renamed.resolve, 100);
  });
  try { await host.fillStageModel(t.model, stageOptions(t)); await sharing.done; } finally { reads.mockRestore(); renames.mockRestore(); }
  const offered = JSON.stringify(net.messages.filter(row => row.from === 0));
  expect(host.getState().offeredFileCount).toBeGreaterThanOrEqual(t.ofStage(0).length); expect(offered).not.toContain(t.zero.identity.slice(7));
});

it('T4: resumes by hash, refetching only what is missing or damaged, with a cache smaller than the stage', async () => {
  const t = tinyModel(), whole = await folder(), root = await folder(), cache = await folder(); await placeWhole(t, whole);
  const net = network(), supplier = await net.host(whole, await folder()); await supplier.share(t.model, true);
  const options = { maxCacheBytes: 2 * PIECE + 8192 }, first = await net.host(root, cache, options), stop = new AbortController(); let landed = 0; await seedMetadata(t, cache);
  await expect(first.fillStageModel(t.model, stageOptions(t, 0, { signal: stop.signal, onProgress: event => { if (event.phase === 'piece' && ++landed === 3) stop.abort(new Error('killed')); } }))).rejects.toThrow('killed');
  await first.close(); net.ids.shift(); net.ids.unshift('0');
  expect(await names(root)).toContain(STAGE_DIRECTORY_PARTIAL); expect(await names(root)).not.toContain(STAGE_DIRECTORY_RECORD);
  const held = []; for (const piece of t.ofStage(0)) { const handle = await fs.open(path.join(root, piece.path)); const bytes = Buffer.alloc(piece.size); await handle.read(bytes, 0, piece.size, piece.offset); await handle.close(); if ('sha256:' + hash(bytes) === piece.identity) held.push(piece); }
  expect(held.length).toBeGreaterThanOrEqual(3); expect(held.length).toBeLessThan(6);
  const damaged = await fs.open(path.join(root, held[0].path), 'r+'); await damaged.write(Buffer.from([0xff, 0xff, 0xff, 0xff]), 0, 4, held[0].offset); await damaged.close();
  // The crash window after a piece is durable and before its transfer copy is dropped: the spare must not strand the next transfer.
  await fs.writeFile(path.join(cache, 'sha256-' + held[1].identity.slice(7)), t.bytesOf(held[1])); await fs.writeFile(path.join(cache, 'sha256-' + held[2].identity.slice(7)), t.bytesOf(held[2]));
  const again = await net.host(root, cache, options), result = await again.fillStageModel(t.model, stageOptions(t));
  expect(result.reusedPieces).toBeGreaterThanOrEqual(held.length - 1);
  expect(result.reusedPieces + result.fetchedPieces).toBe(7); expect(result.fetchedPieces).toBeGreaterThan(0);
  for (const piece of t.ofStage(0)) expect(hash((await fs.readFile(path.join(root, piece.path))).subarray(piece.offset, piece.offset + piece.size))).toBe(piece.identity.slice(7));
  expect((await fs.readdir(cache)).filter(name => t.weights.some(piece => name.includes(piece.identity.slice(7))))).toEqual([]);
});

it('T4: a crash around the last rename leaves one record, and the next run finishes without fetching', async () => {
  const t = tinyModel(), root = await folder(), fill = direct(t, root), rename = fs.rename;
  const records = async () => (await names(root)).filter(name => name.startsWith('stage-directory'));
  const crash = async after => {
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (!String(to).endsWith(STAGE_DIRECTORY_RECORD)) return rename(from, to);
      if (after) await rename(from, to);
      throw new Error('killed');
    });
    try { await expect(fill.run()).rejects.toThrow('killed'); } finally { spy.mockRestore(); }
  };
  await crash(false); expect(await records()).toEqual([STAGE_DIRECTORY_PARTIAL]); expect(fill.requested).toHaveLength(7);
  await crash(true); expect(await records()).toEqual([STAGE_DIRECTORY_RECORD]);
  expect(await fill.run()).toMatchObject({ complete: true, filled: false });
  expect(fill.requested).toHaveLength(7);
});

it('T4: drops a transfer copy only after the piece is on disk', async () => {
  const t = tinyModel(), root = await folder(), dropped = [];
  await direct(t, root).run({ concurrency: 3, release: async piece => {
    dropped.push(piece.identity);
    expect('sha256:' + hash((await fs.readFile(path.join(root, piece.path))).subarray(piece.offset, piece.offset + piece.size))).toBe(piece.identity);
  } });
  expect(dropped).toHaveLength(7);
});

it('T5: a corrupt piece from a peer is never written, and the piece comes from another source', async () => {
  const t = tinyModel(), root = await folder(), cache = await folder(), whole = await folder(); await placeWhole(t, whole);
  const net = network(), modelOrigins = { ...ORIGIN, origins: { [t.model.id]: { kind: 'huggingface', modelIdentity: t.model.identity, repoId: 'a/b', revision: 'c'.repeat(40), path: 'm' } } }, ranges = [];
  const host = await net.host(root, cache, { modelOrigins, peerGraceMs: 5000, originFetch: async (url, { headers }) => {
    const body = t.content.get(url.split('/').at(-1)), [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.range).map(Number); ranges.push(from);
    return new Response(body.subarray(from, to + 1), { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${body.length}` } }); } });
  await seedMetadata(t, cache); const supplier = await net.host(whole, await folder()); await supplier.share(t.model, true);
  const bad = t.ofStage(0)[2], handle = await fs.open(path.join(whole, bad.path), 'r+'); await handle.write(Buffer.alloc(16, 0xee), 0, 16, bad.offset); await handle.close();
  const events = [], result = await host.fillStageModel(t.model, stageOptions(t, 0, { onProgress: event => events.push(event) }));
  expect(events.filter(event => event.phase === 'source-failed').map(event => event.piece)).toContain(bad.identity);
  expect(result.sources['pinned-origin:huggingface'].pieces).toBeGreaterThanOrEqual(1);
  expect(hash((await fs.readFile(path.join(root, bad.path))).subarray(bad.offset, bad.offset + bad.size))).toBe(bad.identity.slice(7));
  await expect(direct(t, await folder()).run({ acquire: async piece => ({ bytes: new Uint8Array(piece.size), source: 'memory' }) })).rejects.toMatchObject({ code: 'STAGE_MODEL_PIECE_REJECTED' });
});

it('T6: where empty bytes take no disk, needs room for its own stage, not the whole model, and checks before asking for anything', async () => {
  const t = tinyModel({ perShard: 40 }), stageBytes = t.ofStage(0).length * t.size, wholeBytes = t.weights.length * t.size;
  const root = await folder(), short = direct(t, root, { holes: true, freeBytes: async () => stageBytes });
  await expect(short.run()).rejects.toMatchObject({ code: 'STAGE_MODEL_STORAGE' });
  expect(short.requested).toEqual([]); expect(await names(root)).toEqual([]);
  expect(stageBytes + 2 ** 20).toBeLessThan(wholeBytes);
  expect(await direct(t, root, { holes: true, freeBytes: async () => stageBytes + 2 ** 20 }).run()).toMatchObject({ filled: true });
});

it('T8 (files only): two empty computers together hold the whole model, and neither holds all of it', async () => {
  const t = tinyModel(), whole = await folder(); await placeWhole(t, whole);
  const net = network(), directories = [], supplier = await net.host(whole, await folder()); await supplier.share(t.model, true);
  for (const stage of [0, 1]) {
    const root = await folder(), cache = await folder(), host = await net.host(root, cache); await seedMetadata(t, cache); directories.push(root);
    expect(await host.fillStageModel(t.model, stageOptions(t, stage))).toMatchObject({ filled: true });
  }
  for (const shard of t.manifest.shards) {
    const parts = await Promise.all(directories.map(root => fs.readFile(path.join(root, shard.filename)))), joined = Buffer.alloc(shard.size);
    for (const part of parts) { expect(hash(part)).not.toBe(shard.hash); for (let i = 0; i < part.length; i++) joined[i] |= part[i]; }
    expect(hash(joined)).toBe(shard.hash);
  }
});

it.each([
  ['pooled', [{ rangeCount: 3000, assignedBytes: 9410988544 }, { rangeCount: 2512, assignedBytes: 7583363584 }]],
  ['three', [{ rangeCount: 1869, assignedBytes: 5551112000 }, { rangeCount: 1951, assignedBytes: 6651820096 },
    { rangeCount: 1692, assignedBytes: 4791420032 }]],
])('T7: starting a stage of the pinned %s 27B plan fills exactly that stage before the model is opened', async (name, expected) => {
  const id = 'qwen-3-8-27b-text-q4k-ef16-af32', base = selectPartitionPlan(catalog, id, name).find(row => row.id === id);
  const pinned = async role => JSON.parse(await fs.readFile(resolveServedFile(base.source.files.find(file => file.role === role).url)));
  const manifest = await pinned('model-manifest'), index = await pinned('model-piece-index'), stopped = new Error('stop before weights');
  for (const stageIndex of expected.keys()) {
    const model = stageIndex === 2 ? withNativePartitionCaps(base, { contribute: true,
      'prefill-token-chunk-size': '4', 'max-gpu-buffer-bytes': String(6 * 2 ** 30) }) : base;
    const participantId = 'participant', stage = { index: stageIndex, participantId, transportId: 'transport', residentId: 'resident', executionId: 'execution' }, order = [];
    const open = onStageFill => openNativePartition({ model, modelDirectory: '/unused', index: stageIndex, participantId, ordered: { stage }, signal: new AbortController().signal,
      registerCleanup: () => {}, nativeGpu: async () => ({}), onStageFill, files: {
        fillStageModel: async (selected, options) => {
          const { plan, planId } = options.resolvePlan(manifest); order.push('fill');
          expect(planId).toBe(model.partitionPlanId); expect(options.stageIndex).toBe(stageIndex);
          expect(pieceRuntime.configureDeviceMemoryBudget).toHaveBeenLastCalledWith({
            maxBytes: stageIndex === 2 ? 6 * 2 ** 30 : base.partitionRuntime.maxGpuBufferBytes[stageIndex] });
          if (stageIndex === 2) expect(selected.partitionRuntime.runtimeConfig.inference.session.prefillTokenChunkSize).toBe(4);
          expect(stageModelFillPlan({ model: selected, manifest, index, plan, planId, stageIndex }).record).toMatchObject(expected[stageIndex]);
        },
        preparePartitionSource: async (_, { stage: asked }) => {
          order.push('open'); expect(asked.index).toBe(stageIndex); expect(asked.resolvePlan(manifest).planId).toBe(model.partitionPlanId); throw stopped;
        } } });
    await expect(open(() => {})).rejects.toThrow('stop before weights'); expect(order).toEqual(['fill', 'open']);
    // A host that may change stages is given no fill.
    await expect(open(null)).rejects.toThrow('stop before weights'); expect(order).toEqual(['fill', 'open', 'open']);
  }
});

const opening = (t, index = 0, planId = t.planId) => ({ index, resolvePlan: () => ({ plan: t.plan, planId }) });

it('fills and reopens a trusted host range without charging it to GPU tensors or trusting the directory for token needs', async () => {
  const t = tinyModel(), root = await folder(), whole = await folder(), cache = await folder(), net = network();
  const hostRange = t.ofStage(1)[0];
  const tensors = Object.fromEntries(Object.entries(t.manifest.tensors).map(([name, tensor]) => [name,
    name === 't0.1' ? { owners: [0], residency: 'host-range' } : { owners: [tensor.offset / PIECE % 2], residency: 'gpu' }]));
  const resolvePartitionTensorOwnership = vi.fn(() => ({ tensors,
    stages: [{ stageIndex: 0, requiresTokenIds: true }, { stageIndex: 1, requiresTokenIds: false }] }));
  const artifactRuntime = { createVerifiedPieceStorage: pieceRuntime.createVerifiedPieceStorage, resolvePartitionTensorOwnership };
  const host = await net.host(root, cache, { artifactRuntime }), supplier = await net.host(whole, await folder());
  const runtime = { ...artifactRuntime };
  artifactRuntime.resolvePartitionTensorOwnership = () => { throw Error('Mutated host resolver'); };
  await placeWhole(t, whole); await seedMetadata(t, cache); await supplier.share(t.model, true);
  const requirements = { gpuTensorBytes: t.ofStage(0).length * PIECE, requiresTokenIds: true };
  const fill = await host.fillStageModel(t.model, stageOptions(t));
  expect(fill).toMatchObject({ ...requirements, filled: true, assignedBytes: requirements.gpuTensorBytes + PIECE });
  expect(await host.fillStageModel(t.model, stageOptions(t))).toMatchObject({ ...requirements, filled: false });
  const record = JSON.parse(await fs.readFile(path.join(root, STAGE_DIRECTORY_RECORD)));
  expect(record).not.toHaveProperty('requiresTokenIds');
  const stage = opening(t);
  const admitted = admitStageRanges({ record: { ...record, requiresTokenIds: false } }, { ...t, stage, resolvePartitionTensorOwnership });
  expect(admitted).toMatchObject(requirements);
  expect(() => admitted.assertHeld(hostRange)).not.toThrow();
  expect(() => admitted.assertHeld(t.ofStage(1)[1])).toThrow();
  await expect(openNativeModelSource({ model: t.model, modelDirectory: root, runtime: pieceRuntime, stage }))
    .rejects.toMatchObject({ code: 'STAGE_DIRECTORY_CONFLICT' });
  for (const open of [() => host.preparePartitionSource(t.model, { stage }),
    () => openNativeModelSource({ model: t.model, modelDirectory: root, runtime, stage })]) {
    const source = await open();
    try {
      expect(source).toMatchObject(requirements);
      const bytes = await source.storage.loadShardRange(0, hostRange.offset, hostRange.size);
      expect(hash(new Uint8Array(bytes))).toBe(hostRange.identity.slice(7));
    } finally { await source.storage.close(); }
  }
  expect(resolvePartitionTensorOwnership).toHaveBeenCalledTimes(5);
});
const load = (source, piece) => source.storage.loadShardRange(Number(piece.path[10]), piece.offset, piece.size);
/** Both ways a stage is opened: through the file host, and straight from the directory with no host. */
async function openers(t, root, options = {}) {
  const net = network(), cache = await folder(), host = await net.host(root, cache, options); await seedMetadata(t, cache);
  return { net, host, cache, open: { host: stage => host.preparePartitionSource(t.model, { stage }),
    direct: stage => openNativeModelSource({ model: t.model, modelDirectory: root, signal: new AbortController().signal, runtime: pieceRuntime, stage }) } };
}

it('T9: opens a stage directory only when finished, readable and exactly the stage asked for', async () => {
  const t = tinyModel(), done = async () => { const root = await folder(); await direct(t, root).run(); return root; };
  const refused = async (root, stage, message = /stage/) => {
    const { open } = await openers(t, root), before = await snapshot(root);
    for (const way of Object.values(open)) await expect(way(stage)).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_CONFLICT', message: expect.stringMatching(message) });
    expect(await snapshot(root)).toEqual(before);
  };
  const root = await done();
  await refused(root, opening(t, 1)); await refused(root, opening(t, 0, 'sha256:' + 'b'.repeat(64))); await refused(root, null);
  const unfinished = await done(); await fs.rename(path.join(unfinished, STAGE_DIRECTORY_RECORD), path.join(unfinished, STAGE_DIRECTORY_PARTIAL));
  await refused(unfinished, opening(t), /unfinished stage/);
  const both = await done(); await fs.copyFile(path.join(both, STAGE_DIRECTORY_RECORD), path.join(both, STAGE_DIRECTORY_PARTIAL)); await refused(both, opening(t), /or there are two/);
  for (const text of ['{"schema":', 'null', '[]', '7', '{"schema":"someone.else/v1"}']) {
    const torn = await done(); await fs.writeFile(path.join(torn, STAGE_DIRECTORY_RECORD), text); await refused(torn, opening(t), /cannot be read/);
  }
  const edited = await done(), record = JSON.parse(await fs.readFile(path.join(edited, STAGE_DIRECTORY_RECORD)));
  await fs.writeFile(path.join(edited, STAGE_DIRECTORY_RECORD), JSON.stringify({ ...record, rangesDigest: 'sha256:' + 'c'.repeat(64) })); await refused(edited, opening(t));
  await fs.writeFile(path.join(edited, STAGE_DIRECTORY_RECORD), JSON.stringify({ ...record, modelIdentity: 'sha256:' + 'c'.repeat(64) })); await refused(edited, opening(t));
  await fs.writeFile(path.join(edited, STAGE_DIRECTORY_RECORD), JSON.stringify({ ...record, stageIndex: 1 })); await refused(edited, opening(t));
});

it('T9: an unreadable or doubled record stops the fill as a conflict, not as an owner\'s existing copy', async () => {
  const t = tinyModel();
  for (const spoil of [root => fs.writeFile(path.join(root, STAGE_DIRECTORY_RECORD), '{"schema":'), root => fs.copyFile(path.join(root, STAGE_DIRECTORY_RECORD), path.join(root, STAGE_DIRECTORY_PARTIAL))]) {
    const root = await folder(); await direct(t, root).run(); await spoil(root);
    const { host, net } = await openers(t, root), before = await snapshot(root);
    await expect(host.fillStageModel(t.model, stageOptions(t))).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_CONFLICT' });
    expect(await snapshot(root)).toEqual(before); expect(net.messages.filter(row => JSON.stringify(row).includes('shard_'))).toEqual([]);
  }
});

it('T10: reads nothing outside the stage: no hole, no cached copy, no peer and no origin', async () => {
  const t = tinyModel(), root = await folder(), whole = await folder(); await direct(t, root).run(); await placeWhole(t, whole);
  const fetched = [], modelOrigins = { ...ORIGIN, origins: { [t.model.id]: { kind: 'huggingface', modelIdentity: t.model.identity, repoId: 'a/b', revision: 'c'.repeat(40), path: 'm' } } };
  const { net, host, cache, open } = await openers(t, root, { modelOrigins, originFetch: async url => { fetched.push(url); throw new Error('no origin here'); } });
  const supplier = await net.host(whole, await folder()); await supplier.share(t.model, true); host.announce();
  // Every piece of the other stage is also a verified copy in this host's own cache, the all-zero one among them.
  for (const piece of t.ofStage(1)) await fs.writeFile(path.join(cache, 'sha256-' + piece.identity.slice(7)), t.bytesOf(piece));
  expect(t.zero.path).toBe('shard_00001.bin'); expect((await fs.readFile(path.join(root, t.zero.path))).subarray(t.zero.offset, t.zero.offset + t.size).every(byte => byte === 0)).toBe(true);
  for (const [name, way] of Object.entries(open)) {
    const source = await way(opening(t));
    try {
      for (const piece of t.ofStage(0)) expect(hash(new Uint8Array(await load(source, piece)))).toBe(piece.identity.slice(7));
      for (const piece of t.ofStage(1)) await expect(load(source, piece), name).rejects.toThrow(/not part of this stage/);
      if (!source.artifactStore) continue;
      const artifact = file => ({ path: file, role: 'model-weights', hash: 'sha256:' + t.manifest.shards.find(row => row.filename === file).hash, sizeBytes: t.size * 4 });
      const own = t.ofStage(0)[2];
      expect(hash(await source.artifactStore.readArtifactRange(artifact(own.path), own.offset, own.size))).toBe(own.identity.slice(7));
      for (const piece of [t.zero, t.ofStage(1)[0]]) {
        await expect(source.artifactStore.readArtifactRange(artifact(piece.path), piece.offset, piece.size)).rejects.toMatchObject({ code: 'STAGE_RANGE_NOT_HELD' });
      }
      expect(source.getReceipt().custody).toMatchObject({ transferredBytes: 0 });
    } finally { await source.storage.close(); }
  }
  expect(net.served).toEqual([]); expect(fetched).toEqual([]);
});

it('T10: content both stages share is read where this stage holds it, whichever place the index lists last', async () => {
  const t = tinyModel(), twin = t.ofStage(0)[0], other = t.ofStage(1).at(-1);
  const same = tinyModel({ twin: [twin, other] }), root = await folder(); await direct(same, root).run();
  const [held, hole] = [same.ofStage(0)[0], same.ofStage(1).at(-1)]; expect(hole.identity).toBe(held.identity);
  const { open } = await openers(same, root);
  for (const way of Object.values(open)) {
    const source = await way(opening(same));
    try {
      await expect(load(source, hole)).rejects.toThrow(/not part of this stage/);
      expect(hash(new Uint8Array(await load(source, held)))).toBe(held.identity.slice(7));
      await expect(load(source, hole)).rejects.toThrow(/not part of this stage/);
      // Found on disk at once, not first looked for in the hole.
      if (source.artifactStore) expect(source.getReceipt().custody).toMatchObject({ reusedBytes: same.size, transferredBytes: 0 });
    } finally { await source.storage.close(); }
  }
});

it('T10: the tokenizer and a directory without a stage record open as before; a builder directory opens for its own stage', async () => {
  const t = tinyModel(), root = await folder(), whole = await folder(); await direct(t, root).run(); await placeWhole(t, whole);
  const { host } = await openers(t, root), source = await host.preparePartitionSource(t.model, { stage: opening(t) });
  expect(hash(await source.artifactStore.readArtifact({ path: 'tokenizer.json', role: 'tokenizer', hash: 'sha256:' + hash(t.content.get('tokenizer.json')), sizeBytes: t.content.get('tokenizer.json').length })))
    .toBe(hash(t.content.get('tokenizer.json')));
  await source.storage.close();
  for (const stage of [null, opening(t), opening(t, 1)]) for (const way of Object.values((await openers(t, whole)).open)) {
    const plain = await way(stage);
    for (const piece of t.weights) expect(hash(new Uint8Array(await load(plain, piece)))).toBe(piece.identity.slice(7));
    await plain.storage.close();
  }
  // What scripts/stage1/build-stage-directory.js leaves: its own record, which names no plan.
  await fs.writeFile(path.join(root, STAGE_DIRECTORY_RECORD), JSON.stringify({ schema: 'reploid.stage1-stage-directory/v1', modelId: t.model.id,
    modelIdentity: t.model.identity, stageIndex: 0, rangesDigest: rangesDigest(t.ofStage(0)) }));
  const built = await openers(t, root);
  expect(await built.host.fillStageModel(t.model, stageOptions(t))).toEqual({ complete: false, filled: false, reason: 'existing-directory' });
  for (const way of Object.values(built.open)) {
    const own = await way(opening(t)); await expect(load(own, t.zero)).rejects.toThrow(/not part of this stage/); await load(own, t.ofStage(0)[1]); await own.storage.close();
    await expect(way(opening(t, 1))).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_CONFLICT' }); await expect(way(null)).rejects.toMatchObject({ code: 'STAGE_DIRECTORY_CONFLICT' });
  }
});

it('T10: a worker that reads by itself is refused for a downloaded stage directory', async () => {
  const t = tinyModel(), root = await folder(); await direct(t, root).run();
  await expect(openNativeModelSource({ model: t.model, modelDirectory: root, runtime: pieceRuntime, stage: opening(t),
    gather: { maxPartBytes: t.size, memoryBudgetBytes: t.size * 4 } })).rejects.toThrow('Worker gather cannot read a downloaded stage directory');
});

it('T4: where a file takes its whole size on disk, asks for that much room, and on a resume only for what is still to grow', async () => {
  const t = tinyModel(), root = await folder(), whole = t.manifest.shards.reduce((sum, shard) => sum + shard.size, 0);
  const free = bytes => direct(t, root).run({ holes: false, freeBytes: async () => bytes });
  const refused = await free(whole).catch(error => error); expect(refused.code).toBe('STAGE_MODEL_STORAGE');
  const needed = Number(/needs (\d+) bytes/.exec(refused.message)[1]); expect(needed).toBeGreaterThan(whole);
  await expect(free(needed - 1)).rejects.toMatchObject({ code: 'STAGE_MODEL_STORAGE' });
  await expect(direct(t, root).run({ holes: false, freeBytes: async () => needed, acquire: async () => { throw new Error('stopped'); } })).rejects.toThrow('stopped');
  // Every file has its full size now, and its pieces go into room it already has.
  expect(await free(needed - whole)).toMatchObject({ complete: true, filled: true });
});

it('T2b: a link in place of the lock file is refused and its target left alone', async () => {
  const root = await folder(), target = path.join(await folder(), 'mine.txt'); await fs.writeFile(target, 'mine');
  await fs.symlink(target, path.join(root, '.stage-fill.lock'));
  await expect(holdStageDirectory(root)).rejects.toMatchObject({ code: 'ELOOP' }); expect(await fs.readFile(target, 'utf8')).toBe('mine');
});

it('reads a stage that is not on disk through the piece cache, and says before the first request when it cannot fit', async () => {
  const t = tinyModel(), net = network(), whole = await folder(), cache = await folder(); await placeWhole(t, whole);
  const supplier = await net.host(whole, await folder()); await supplier.share(t.model, true); await seedMetadata(t, cache);
  const metadata = await cacheBytes(cache), assigned = t.ofStage(0), tokenizer = t.content.get('tokenizer.json').length, pieces = assigned.length * PIECE + tokenizer, asked = () => net.messages.filter(row => row.from > 0 && assigned.some(piece => JSON.stringify(row.message).includes(piece.identity.slice(7)))).length;
  const open = async (root, maxCacheBytes) => (await net.host(root, cache, { maxCacheBytes })).preparePartitionSource(t.model, { stage: opening(t) });
  await expect(open(await folder(), metadata + pieces - 1)).rejects.toMatchObject({ code: 'RESOURCE_EXHAUSTED', message: expect.stringMatching(/piece cache, whose limit is .*--cache-limit-gib 1 or more/) });
  expect(asked()).toBe(0); expect(await cacheBytes(cache)).toBe(metadata);
  // What the directory already holds needs no room there.
  const half = await folder(); await placeWhole(t, half, ['shard_00000.bin']);
  const elsewhere = assigned.filter(piece => piece.path !== 'shard_00000.bin').length * PIECE + tokenizer; expect(elsewhere).toBeLessThan(pieces);
  await expect(open(half, metadata + elsewhere - 1)).rejects.toMatchObject({ code: 'RESOURCE_EXHAUSTED' });
  await (await open(half, metadata + elsewhere)).storage.close();
  // With room for exactly this stage, every one of its pieces is read and kept.
  const source = await open(await folder(), metadata + pieces);
  for (const piece of assigned) expect(hash(Buffer.from(await source.storage.loadShardRange(Number(piece.path.slice(6, 11)), piece.offset, piece.size)))).toBe(piece.identity.slice(7));
  await source.storage.close(); expect(await cacheBytes(cache)).toBe(metadata + pieces - tokenizer); expect(asked()).toBeGreaterThan(0);
  // Those copies need no room again; the tokenizer, not read above, still does.
  await (await open(await folder(), metadata + pieces)).storage.close();
  await expect(open(await folder(), metadata + pieces - 1)).rejects.toMatchObject({ code: 'RESOURCE_EXHAUSTED' });
});

it('names the parts this computer cannot hold from sizes alone, exactly those that opening refuses', async () => {
  const t = tinyModel(), net = network(), whole = await folder(), cache = await folder(), root = await folder(); await placeWhole(t, whole);
  // The first shard is here: both parts need less from others, and the same amount.
  await placeWhole(t, root, ['shard_00000.bin']);
  const supplier = await net.host(whole, await folder()); await supplier.share(t.model, true); await seedMetadata(t, cache);
  const metadata = await cacheBytes(cache), tokenizer = t.content.get('tokenizer.json').length, missing = stage => new Map(t.ofStage(stage).filter(piece => piece.path !== 'shard_00000.bin').map(piece => [piece.identity, piece])).size * PIECE + tokenizer;
  const asked = () => net.messages.filter(row => row.from > 0 && t.weights.some(piece => JSON.stringify(row).includes(piece.identity.slice(7)))).length;
  const stages = maxGpuBytes => [0, 1].map(index => ({ ...opening(t, index), maxGpuBytes }));
  const weights = stage => t.ofStage(stage).length * PIECE;
  for (const [maxCacheBytes, maxGpuBytes] of [[metadata + missing(0), weights(0)], [metadata + missing(0) - 1, weights(0)], [metadata + missing(0), weights(0) - 1]]) {
    const host = await net.host(root, cache, { maxCacheBytes });
    const unfit = await host.unfitStages(t.model, { stages: stages(maxGpuBytes) });
    expect(asked()).toBe(0); expect(await cacheBytes(cache)).toBe(metadata);
    const cacheFits = maxCacheBytes === metadata + missing(0), gpuFits = maxGpuBytes === weights(0);
    expect(unfit.map(row => row.index)).toEqual(cacheFits && gpuFits ? [] : [0, 1]);
    for (const row of unfit) expect(row).toMatchObject({ missingBytes: 1, reason: expect.stringMatching(cacheFits ? /GPU buffers for its weights/ : /--cache-limit-gib/) });
    const opened = host.preparePartitionSource(t.model, { stage: opening(t) });
    if (cacheFits) await (await opened).storage.close(); else await expect(opened).rejects.toThrow(unfit[0].reason);
  }
});

it('leaves the choice to opening where a directory already belongs to one part, and says when it cannot read the sizes', async () => {
  const t = tinyModel(), net = network(), root = await folder(), cache = await folder(), whole = await folder(); await placeWhole(t, whole);
  const host = await net.host(root, cache, { maxCacheBytes: 1024 * 1024 }), stages = [0, 1].map(index => ({ ...opening(t, index), maxGpuBytes: 1 }));
  await expect(host.unfitStages(t.model, { stages })).rejects.toThrow('No authorized peer offers required model metadata');
  await expect(host.unfitStages(t.model, { stages, signal: AbortSignal.abort(new Error('stopped')) })).rejects.toThrow('stopped');
  const supplier = await net.host(whole, await folder()); await supplier.share(t.model, true); await seedMetadata(t, cache);
  expect((await host.unfitStages(t.model, { stages })).map(row => row.index)).toEqual([0, 1]);
  await host.fillStageModel(t.model, stageOptions(t));
  expect(await host.unfitStages(t.model, { stages })).toEqual([]);
});

it('finds which parts of the pinned three-part 27B plan fit cache limits of 5, 6 and 7 GiB, and a smaller GPU limit', async () => {
  const id = 'qwen-3-8-27b-text-q4k-ef16-af32', base = selectPartitionPlan(catalog, id, 'three').find(row => row.id === id), GIB = 2 ** 30;
  const disk = vi.spyOn(fs, 'statfs').mockResolvedValue({ bavail: 100, bsize: GIB });
  try {
    const parts = async (cacheGib, model = base, options = {}) => findUnfitStages({ model, signal: new AbortController().signal, ...options,
      files: await network().host(await folder(), await folder(), { maxCacheBytes: cacheGib * GIB }) });
    expect((await parts(7)).map(row => row.index)).toEqual([]);
    expect((await parts(6)).map(row => row.index)).toEqual([1]);
    expect((await parts(5)).map(row => row.index)).toEqual([0, 1]);
    const four = await parts(4); expect(four.map(row => row.index)).toEqual([0, 1, 2]);
    expect(four[2].missingBytes).toBeLessThan(Math.min(four[0].missingBytes, four[1].missingBytes));
    // The operator's --max-gpu-buffer-bytes and the owner's own limit both count.
    const capped = withNativePartitionCaps(base, { contribute: true, 'max-gpu-buffer-bytes': String(5 * GIB) });
    expect((await parts(7, capped)).map(row => row.index)).toEqual([0, 1]);
    expect((await parts(7, base, { gpuBufferBytes: bytes => Math.min(bytes, 6 * GIB) })).map(row => row.index)).toEqual([1]);
    disk.mockResolvedValue({ bavail: 5, bsize: GIB });
    expect((await parts(7))).toMatchObject([{ index: 0, reason: expect.stringContaining('is free on its disk') }, { index: 1 }]);
  } finally { disk.mockRestore(); }
});
