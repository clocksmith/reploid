// @vitest-environment node
import { it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createNativeArtifactCache, createNativeModelFiles } from '../../server/native-model-files.js';
import { CUSTODY_CERTIFICATE_LIFETIME_MS, checkCustodyKeyCertificate, createCustodyKeyCertifier } from '../../packages/reploid/src/artifacts/custody-certificate.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import policy from '../../shared/config/chat-files.json' with { type: 'json' };
import library from '../../shared/config/reploid-library.json' with { type: 'json' };
import { createBlake3Hasher } from 'dopplerx/tooling/storage';
import { channels } from '../helpers/memory-peer-network.js';
const roots = [], hosts = [];
afterEach(async () => { await Promise.allSettled(hosts.splice(0).map(host => host.close())); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function folder() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-native-files-')); roots.push(root); return root; }
async function fixture(count = 2, { certify = null, hostOptions = () => ({}), directSource = false, hashAlgorithm = 'sha256', chunks = [Buffer.from([1,2,3,4]), Buffer.from([5,6,7,8])] } = {}) {
  const stores = [], callbacks = [], owners = [], directories = [], cacheDirectories = [], writes = [];
  const whole = Buffer.concat(chunks);
  const metadata = directSource ? { sourceRuntime: { mode: 'direct-source', sourceKind: 'gguf',
    sourceFiles: [{ index: 0, path: '/unavailable/original.gguf', filename: 'weights.bin',
      size: whole.length, hash: hash(whole), hashAlgorithm: 'sha256' }] } } : undefined;
  const hasher = createBlake3Hasher();
  hasher.update(whole);
  const digest = hashAlgorithm === 'blake3' ? Buffer.from(hasher.finalize()).toString('hex') : hash(whole);
  const manifest = Buffer.from(JSON.stringify({ modelId: 'native-fixture', hashAlgorithm, metadata,
    shards: [{ filename: 'weights.bin', size: whole.length, hash: digest }] }));
  const index = Buffer.from(JSON.stringify({ schema: 'doppler.verified-pieces/v1', manifestIdentity: 'sha256:' + hash(manifest), maxPieceBytes: Math.max(...chunks.map(chunk => chunk.length)),
    files: [{ path: 'weights.bin', size: whole.length, pieces: chunks.map((bytes, i) => ({ offset: i * chunks[0].length, size: bytes.length, identity: 'sha256:' + hash(bytes) })) }] }));
  const model = { id: 'native-fixture', identity: 'sha256:' + hash(manifest), source: { files: [
    { path: 'manifest.json', role: 'model-manifest', sizeBytes: manifest.length, hashAlgorithm: 'sha256', hash: hash(manifest) },
    { path: 'pieces.json', role: 'model-piece-index', sizeBytes: index.length, hashAlgorithm: 'sha256', hash: hash(index) }
  ] } };
  const network = { intercept: () => {}, connected: true };
  for (let i = 0; i < count; i++) {
    stores.push(new Map()); const directory = await folder(), cacheDirectory = await folder(); directories.push(directory); cacheDirectories.push(cacheDirectory);
    await fs.writeFile(path.join(directory, 'manifest.json'), manifest); await fs.writeFile(path.join(directory, 'pieces.json'), index);
    if (i > 0) await fs.writeFile(path.join(directory, 'weights.bin'), whole);
    const transport = { getPeerId: () => String(i), getConnectedPeers: () => stores.map((_, id) => ({ id: String(id) })).filter(p => network.connected && p.id !== String(i)),
      onMessage: (type, fn) => stores[i].set(type, fn), onDataChannel: (_, fn) => { callbacks[i] = fn; return () => { if (network.failClose) throw new Error('custody close failed'); }; },
      sendToPeer(peer, type, payload) { const message = structuredClone(payload); writes.push({ from: i, peer, type, message }); network.intercept({ from: i, peer, type, message }); queueMicrotask(() => stores[Number(peer)].get(type)?.(String(i), message)); return true; },
      broadcast(type, payload) { for (const peer of this.getConnectedPeers()) this.sendToPeer(peer.id, type, payload); },
      openDataChannel(peer) { const [left,right] = channels(); callbacks[Number(peer)](String(i), right); return left; } };
    const host = await createNativeModelFiles({ transport, modelDirectory: directory, cacheDirectory, ...(certify ? { certifyCustodyKey: certify(i) } : {}), ...hostOptions(model, i) });
    owners.push(host); hosts.push(host);
  }
  return { owners, model, chunks, directories, cacheDirectories, writes, network,
    async share() { for (const host of owners.slice(1)) await host.share(model, true); await new Promise(resolve => setTimeout(resolve, 10)); } };
}
const maxOffered = policy.maxInventoryFiles * policy.maxInventoryPages;
it('offers every verified piece of an index larger than one advertisement page and serves the last one', async () => {
  const chunks = Array.from({ length: policy.maxInventoryFiles + 500 }, (_, i) => {
    const bytes = Buffer.alloc(4); bytes.writeUInt32LE(i); return bytes;
  });
  const f = await fixture(2, { chunks, hostOptions: () => ({ maxSupplyBytes: 16 * 2 ** 30 }) });
  await f.share();
  const offers = f.writes.filter(row => row.from === 1 && row.type === 'reploid:custody-offer').map(row => row.message);
  // Each message stays within the per-message bound; the first page is what a pre-paging consumer keeps.
  expect(offers.every(message => (message.artifacts ?? message.files).length <= policy.maxInventoryFiles)).toBe(true);
  // A full page of piece descriptors fits the native transport's message limit (with room for 8-digit sizes).
  expect(Math.max(...offers.map(message => JSON.stringify(message).length)) + 8 * policy.maxInventoryFiles).toBeLessThan(library.profile.config.webrtc.maxMessageBytes);
  const pieces = new Set(offers.flatMap(message => message.artifacts ?? message.files).filter(file => file.path.startsWith('piece-')).map(file => file.hash));
  expect(pieces.size).toBe(chunks.length);
  expect(f.owners[1].getState().offeredFileCount).toBe(chunks.length + 2);
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    const last = chunks.length - 1;
    expect(new Uint8Array(await source.storage.loadShardRange(0, last * 4, 4))).toEqual(new Uint8Array(chunks[last]));
    expect(source.getReceipt().custody.suppliers).toEqual({ 1: { pieces: 1, bytes: 4 } });
  } finally { await source.storage.close(); }
}, 60_000);
it.each(['sha256', 'blake3'])('offers a large %s piece index as verified shards and serves a selected piece over custody', async hashAlgorithm => {
  const chunks = Array.from({ length: maxOffered + 1 }, (_, i) => {
    const bytes = Buffer.alloc(4); bytes.writeUInt32LE(i); return bytes;
  });
  const f = await fixture(2, { chunks, hashAlgorithm, hostOptions: () => ({ maxSupplyBytes: 16 * 2 ** 30 }) });
  await f.share();
  const offers = f.writes.filter(row => row.type === 'reploid:custody-offer').flatMap(row => row.message.artifacts);
  expect(offers.some(file => file.path === 'weights.bin')).toBe(true);
  expect(offers.some(file => file.path.startsWith('piece-'))).toBe(false);
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await source.storage.loadShardRange(0, maxOffered * 4, 4))).toEqual(new Uint8Array(chunks[maxOffered]));
    expect(source.getReceipt().custody.suppliers).toEqual({ 1: { pieces: 1, bytes: 4 } });
  } finally { await source.storage.close(); }
});

it('verifies compact shard ranges independently against the approved index', async () => {
  const chunks = Array.from({ length: maxOffered + 1 }, (_, i) => {
    const bytes = Buffer.alloc(4); bytes.writeUInt32LE(i); return bytes;
  });
  const f = await fixture(2, { chunks });
  await f.share();
  const handle = await fs.open(path.join(f.directories[1], 'weights.bin'), 'r+');
  try { await handle.write(Buffer.alloc(4, 255), 0, 4, 0); } finally { await handle.close(); }
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    const valid = await source.storage.loadShardRange(0, maxOffered * 4, 4);
    expect(new Uint8Array(valid)).toEqual(new Uint8Array(chunks[maxOffered]));
    await expect(source.storage.loadShardRange(0, 0, 4)).rejects.toThrow();
    expect(source.getReceipt().custody.transferredBytes).toBe(4);
  } finally { await source.storage.close(); }
});

it('serves direct-source ranges through canonical authenticated custody, not original machine paths', async () => {
  const f = await fixture(2, { directSource: true });
  await f.share();
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await source.storage.loadShardRange(0, 1, 2))).toEqual(new Uint8Array([2, 3]));
    expect(source.getReceipt().verifiedBytes).toBe(4);
    expect(source.getReceipt().ranges).toHaveLength(1);
    expect(source.getReceipt().ranges[0].path).toBe('weights.bin');
  } finally { await source.storage.close(); }
});
it('resolves a missing pinned index on demand, preferring a custody peer when available', async () => {
  for (const peerAvailable of [false, true]) {
    const fetch = vi.fn();
    const f = await fixture(peerAvailable ? 2 : 1, { hostOptions: () => ({ originFetch: fetch }) });
    const descriptor = f.model.source.files.find(file => file.role === 'model-piece-index');
    descriptor.url = `https://huggingface.co/clocksmith/rdrr/resolve/${'a'.repeat(40)}/models/${f.model.id}/indexes/${descriptor.hash}/pieces.json`;
    const local = path.join(f.directories[0], 'pieces.json');
    const bytes = await fs.readFile(local);
    await fs.unlink(local);
    fetch.mockImplementation(async () => new Response(bytes));
    if (peerAvailable) await f.share();
    const source = await f.owners[0].preparePartitionSource(f.model);
    await source.storage.close();
    expect(fetch).toHaveBeenCalledTimes(peerAvailable ? 0 : 1);
    expect(await fs.readFile(local)).toEqual(bytes);
  }
});
it('honors the host disk cap when preparing an assigned partition', async () => {
  const f = await fixture(1, { hostOptions: () => ({ maxCacheBytes: 1 }) });
  await expect(f.owners[0].preparePartitionSource(f.model)).rejects.toThrow('cache budget exhausted');
  expect((await fs.readdir(f.cacheDirectories[0])).filter(name => name.startsWith('sha256-'))).toEqual([]);

  const larger = await fixture(2, { hostOptions: () => ({ maxCacheBytes: 16 * 2 ** 30 }) });
  await larger.share();
  const stage = await larger.owners[0].preparePartitionSource(larger.model);
  try {
    expect(new Uint8Array(await stage.storage.loadShardRange(0, 0, 4))).toEqual(new Uint8Array(larger.chunks[0]));
    expect(await fs.readdir(larger.cacheDirectories[0])).toContain('sha256-' + hash(larger.chunks[0]));
  } finally { await stage.storage.close(); }
});
it('persists only requested verified pieces and reopens them without a supplier', async () => {
  const f = await fixture(); await f.share(); const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await source.storage.loadShardRange(0, 1, 2))).toEqual(new Uint8Array([2,3]));
    expect(source.getReceipt().verifiedBytes).toBe(4);
    const complete = f.owners[0].getState();
    expect(complete.receipts.length).toBeGreaterThan(0);
    const summary = f.owners[0].getState({ includeReceipts: false });
    expect(summary).not.toHaveProperty('receipts');
    expect(summary).toEqual({ ...complete, receipts: undefined });
    expect(summary.receiptCount).toBe(complete.receipts.length);
    // Polling summaries must not discard the retained signed transfer evidence.
    expect(f.owners[0].getState().receipts).toEqual(complete.receipts);
    const files = await fs.readdir(f.cacheDirectories[0]);
    expect(files).toContain('sha256-' + hash(f.chunks[0])); expect(files).not.toContain('sha256-' + hash(f.chunks[1]));
    f.owners[1].stopSupply();
    const reopened = await f.owners[0].preparePartitionSource(f.model);
    try { expect(new Uint8Array(await reopened.storage.loadShardRange(0, 0, 4))).toEqual(new Uint8Array(f.chunks[0])); }
    finally { await reopened.storage.close(); }
  } finally { await source.storage.close(); }
});
it('keeps the upload budget intact when a named peer is refused or sharing stops during verification', async () => {
  let resolveAdmission, verificationStarted;
  const started = new Promise(resolve => { verificationStarted = resolve; });
  let delayProof = false;
  const f = await fixture(2, { hostOptions: () => ({ authorizeRequester: async (peer, signal) => {
    expect(peer).toBe('0');
    signal.throwIfAborted();
    if (!delayProof) return false;
    verificationStarted();
    return new Promise(resolve => { resolveAdmission = resolve; });
  } }) });
  await f.share();
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    await expect(source.storage.loadShardRange(0, 0, 4)).rejects.toThrow(/No eligible source/);
    expect(f.writes.some(row => row.type === 'reploid:custody-response' && row.message.error === 'File requester is not permitted')).toBe(true);
    expect(f.owners[1].getState().suppliedBytes).toBe(0);
    delayProof = true;
    const reading = source.storage.loadShardRange(0, 0, 4);
    await started;
    f.owners[1].stopSupply();
    resolveAdmission(true);
    await expect(reading).rejects.toThrow();
    expect(f.owners[1].getState().suppliedBytes).toBe(0);
  } finally { await source.storage.close(); }
});
it('certifies the custody key its grants carry only when a participant identity certifier is supplied', async () => {
  const identities = [await createSigningIdentity({ algorithm: 'Ed25519' }), await createSigningIdentity({ algorithm: 'ECDSA' })];
  const issued = [];
  const f = await fixture(2, { certify: i => createCustodyKeyCertifier({ identity: identities[i], onIssue: c => issued.push(c) }).certify });
  const certificates = await Promise.all(f.owners.map(host => host.custodyCertificate()));
  for (const [i, certificate] of certificates.entries()) {
    expect(certificate).toMatchObject({ participantId: identities[i].peerId, custodyPeerId: String(i) });
    expect(await checkCustodyKeyCertificate(certificate, { publicJwk: identities[i].publicJwk, atMs: Date.now(),
      maxLifetimeMs: CUSTODY_CERTIFICATE_LIFETIME_MS, maxClockSkewMs: 0 })).toEqual([]);
  }
  expect(await f.owners[0].custodyCertificate()).toBe(certificates[0]); 
  // The two keys sign concurrently, so they may finish in either order.
  expect([...issued].sort((a, b) => a.custodyPeerId.localeCompare(b.custodyPeerId))).toEqual(certificates);
  await f.share(); const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    await source.storage.loadShardRange(0, 0, 4);
    // The requester identity custody requests carry is exactly the certified key and custody peer id.
    const requesters = f.writes.filter(row => row.type === 'reploid:custody-request' && row.message.requester).map(row => row.message.requester);
    expect(requesters.length).toBeGreaterThan(0);
    for (const requester of requesters) expect(requester).toEqual({ peerId: certificates[0].custodyPeerId, publicKey: certificates[0].custodyPublicKey });
  } finally { await source.storage.close(); }
  expect(await (await fixture(1)).owners[0].custodyCertificate()).toBeNull();
});
it('binds Capsule artifact reads to catalog identities and complete authenticated piece ranges', async () => {
  const f = await fixture(); await f.share();
  const source = await f.owners[0].preparePartitionSource(f.model);
  const metadata = f.model.source.files[0], artifact = { ...metadata, hash: 'sha256:' + metadata.hash };
  const weights = source.manifest.shards[0];
  const shard = { path: weights.filename, hash: 'sha256:' + weights.hash, sizeBytes: weights.size };
  try {
    expect(await source.artifactStore.readArtifact(artifact)).toEqual(new Uint8Array(await fs.readFile(path.join(f.directories[0], metadata.path))));
    await expect(source.artifactStore.readArtifact({ ...artifact, hash: 'sha256:' + '0'.repeat(64) })).rejects.toThrow('pinned catalog');
    await expect(source.artifactStore.readArtifact(shard)).rejects.toThrow('piece ranges');
    await expect(source.artifactStore.readArtifactRange(shard, 1, 2)).rejects.toThrow('complete pinned piece');
    expect(await source.artifactStore.readArtifactRange(shard, 0, 4)).toEqual(new Uint8Array(f.chunks[0]));
    expect(await fs.readdir(f.cacheDirectories[0])).not.toContain('sha256-' + hash(f.chunks[1]));
    const controller = new AbortController(); controller.abort(new Error('Stopped'));
    await expect(source.artifactStore.readArtifactRange(shard, 4, 4, { signal: controller.signal })).rejects.toThrow();
  } finally { await source.storage.close(); }
  await expect(source.artifactStore.readArtifact(artifact)).rejects.toThrow('closed');
});
it('requires separate supply approval and revokes inventory without closing compute sources', async () => {
  const f = await fixture(); await expect(f.owners[1].share(f.model, false)).rejects.toThrow('separately');
  await f.share(); expect(f.owners[1].getState().sharing).toBe(true); f.owners[1].stopSupply();
  await new Promise(resolve => setTimeout(resolve, 10)); expect(f.owners[1].getState().sharing).toBe(false);
  const source = await f.owners[1].preparePartitionSource(f.model);
  try { expect(new Uint8Array(await source.storage.loadShardRange(0,0,4))).toEqual(new Uint8Array(f.chunks[0])); }
  finally { await source.storage.close(); }
});
it('rejects a corrupt supplier and uses another already authorized supplier', async () => {
  const f = await fixture(3); await f.share();
  await fs.writeFile(path.join(f.cacheDirectories[1], 'sha256-' + hash(f.chunks[0])), Buffer.from([9,9,9,9]));
  await fs.writeFile(path.join(f.directories[1], 'weights.bin'), Buffer.from([9,9,9,9,5,6,7,8]));
  const source = await f.owners[0].preparePartitionSource(f.model);
  try { expect(new Uint8Array(await source.storage.loadShardRange(0,0,4))).toEqual(new Uint8Array(f.chunks[0]));
    expect(f.writes.filter(row => row.type === 'reploid:custody-request' && row.message.artifact).map(row => row.peer)).toEqual(['1','2']); }
  finally { await source.storage.close(); }
});
it('rejects expanded signed-custody grant metadata before committing bytes', async () => {
  const f = await fixture(); await f.share();
  f.network.intercept = ({ type, message }) => { if (type === 'reploid:custody-response' && message.authorization) message.authorization.expiresAt += 10000000; };
  const source = await f.owners[0].preparePartitionSource(f.model);
  try { await expect(source.storage.loadShardRange(0,0,4)).rejects.toThrow('No eligible source');
    expect(await fs.readdir(f.cacheDirectories[0])).not.toContain('sha256-' + hash(f.chunks[0])); }
  finally { await source.storage.close(); }
});
it('cancels an in-flight acquisition without committing its incomplete piece', async () => {
  const f = await fixture(); await f.share(); const controller = new AbortController();
  f.network.intercept = ({ type, message }) => { if (type === 'reploid:custody-response' && message.authorization) controller.abort(new Error('Contribution stopped')); };
  const source = await f.owners[0].preparePartitionSource(f.model, { signal: controller.signal });
  try { await expect(source.storage.loadShardRange(0,0,4)).rejects.toThrow();
    expect(await fs.readdir(f.cacheDirectories[0])).not.toContain('sha256-' + hash(f.chunks[0])); }
  finally { await source.storage.close(); }
});
it('enforces cache budget, rejects symlinks and leaves no partial committed file on cancellation', async () => {
  const directory = await folder(), cache = await createNativeArtifactCache({ directory, maxBytes: 4 });
  const bytes = new Uint8Array([1,2,3,4]), file = { sizeBytes: 4, hash: hash(bytes), hashAlgorithm: 'sha256' };
  await cache.put(file, bytes); expect(await cache.get(file)).toEqual(bytes);
  const other = new Uint8Array([2,3,4,5]); await expect(cache.put({ ...file, hash: hash(other) }, other)).rejects.toThrow('budget');
  await fs.unlink(path.join(directory, 'sha256-' + file.hash)); await fs.symlink('/etc/passwd', path.join(directory, 'sha256-' + file.hash));
  await expect(cache.get(file)).rejects.toThrow();
});

/** Runs `act` while the next write into `directory` is between its first and its last look at its signal. */
const duringWrite = (directory, act) => {
  const readdir = fs.readdir.bind(fs); let done = false;
  return vi.spyOn(fs, 'readdir').mockImplementation(async (name, ...rest) => { if (!done && name === directory) { done = true; act(); } return readdir(name, ...rest); });
};
it('a write that its own signal ended does not fail the close of the cache, and the next write works', async () => {
  const directory = await folder(), cache = await createNativeArtifactCache({ directory, maxBytes: 8 }), controller = new AbortController(), reason = new Error('Acquisition closed');
  const bytes = new Uint8Array([1,2,3,4]), file = { sizeBytes: 4, hash: hash(bytes), hashAlgorithm: 'sha256' };
  const spy = duringWrite(directory, () => controller.abort(reason));
  try { await expect(cache.put(file, bytes, { signal: controller.signal })).rejects.toBe(reason); } finally { spy.mockRestore(); }
  expect(await fs.readdir(directory)).toEqual([]);
  await expect(cache.close()).resolves.toBeUndefined();
  await cache.put(file, bytes); expect(await cache.get(file)).toEqual(bytes);
  await expect(cache.close()).resolves.toBeUndefined();
});
it('the close of the cache still reports a last write that really failed, also after a stop', async () => {
  const unhandled = vi.fn(); process.on('unhandledRejection', unhandled);
  try {
    const directory = await folder(), cache = await createNativeArtifactCache({ directory, maxBytes: 4 }), controller = new AbortController();
    const large = new Uint8Array([1,2,3,4,5]), bytes = new Uint8Array([1,2,3,4]), file = data => ({ sizeBytes: data.length, hash: hash(data), hashAlgorithm: 'sha256' });
    await expect(cache.put(file(large), large)).rejects.toThrow('budget');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(unhandled).not.toHaveBeenCalled();
    await expect(cache.close()).rejects.toThrow('budget');
    // The stop ended the write, but its temporary file could not be removed.
    const spy = duringWrite(directory, () => controller.abort(new Error('Acquisition closed')));
    const unlink = vi.spyOn(fs, 'unlink').mockRejectedValueOnce(Object.assign(new Error('disk failed'), { code: 'EIO' }));
    try { await expect(cache.put(file(bytes), bytes, { signal: controller.signal })).rejects.toThrow('disk failed'); } finally { spy.mockRestore(); unlink.mockRestore(); }
    await expect(cache.close()).rejects.toThrow('disk failed');
  } finally { process.off('unhandledRejection', unhandled); }
});
it('a host that closes while it stores a piece closes without an error', async () => {
  const f = await fixture(); await f.share();
  const source = await f.owners[0].preparePartitionSource(f.model); let closing;
  const spy = duringWrite(f.cacheDirectories[0], () => { closing = f.owners[0].close(); closing.catch(() => {}); });
  try { await expect(source.storage.loadShardRange(0, 0, 4)).rejects.toThrow(); } finally { spy.mockRestore(); }
  await expect(closing).resolves.toBeUndefined();
  expect((await fs.readdir(f.cacheDirectories[0])).filter(name => name.endsWith('.tmp') || name.includes(hash(f.chunks[0])))).toEqual([]);
});

it('quarantines a corrupted retained piece and reacquires verified bytes from an authorized supplier', async () => {
  const f = await fixture(); await f.share();
  await fs.writeFile(path.join(f.cacheDirectories[0], 'sha256-' + hash(f.chunks[0])), new Uint8Array([9,9,9,9]));
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await source.storage.loadShardRange(0,0,4))).toEqual(new Uint8Array(f.chunks[0]));
    expect(f.owners[0].getState().cache.quarantined).toHaveLength(1);
    expect(await fs.readFile(path.join(f.cacheDirectories[0], 'sha256-' + hash(f.chunks[0])))).toEqual(f.chunks[0]);
  } finally { await source.storage.close(); }
});
it('attempts cache settlement even when custody close rejects and retains both failures', async () => {
  const f = await fixture();
  const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('cache commit failed'));
  try { await expect(f.owners[0].preparePartitionSource(f.model)).rejects.toThrow('cache commit failed'); }
  finally { rename.mockRestore(); }
  f.network.failClose = true;
  const failure = await f.owners[0].close().catch(error => error);
  expect(failure).toBeInstanceOf(AggregateError);
  expect(failure.errors.map(error => error.message).sort()).toEqual(['cache commit failed', 'custody close failed']);
});
it('offers newly acquired pieces only while their model has approved supply', async () => {
  const f = await fixture(3);
  await fs.unlink(path.join(f.directories[2], 'weights.bin'));
  await f.owners[1].share(f.model, true);
  await f.owners[0].share(f.model, true); // Initially only metadata is present.
  const source = await f.owners[0].preparePartitionSource(f.model);
  await source.storage.loadShardRange(0, 0, 4);
  f.owners[1].stopSupply();
  await new Promise(resolve => setTimeout(resolve, 10));
  const reader = await f.owners[2].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await reader.storage.loadShardRange(0, 0, 4))).toEqual(new Uint8Array(f.chunks[0]));
    expect(f.writes.some(row => row.from === 2 && row.peer === '0' && row.type === 'reploid:custody-request')).toBe(true);
    f.owners[0].stopSupply();
    await f.owners[1].share(f.model, true);
    await source.storage.loadShardRange(0, 4, 4);
    expect(f.owners[0].getState().sharing).toBe(false);
  } finally { await source.storage.close(); await reader.storage.close(); }
});

it('maps signed Rig paths to exact manifest-relative native piece sources', async () => {
  const f = await fixture(); await f.share();
  const metadata = f.model.source.files[0];
  const manifestArtifact = { artifactId: 'manifest', role: 'manifest', path: 'artifacts/model/manifest.json',
    hash: 'sha256:' + metadata.hash, sizeBytes: metadata.sizeBytes };
  const whole = Buffer.concat(f.chunks);
  const artifact = { artifactId: 'weights', role: 'weight-shard', path: 'artifacts/model/weights.bin',
    hash: 'sha256:' + hash(whole), sizeBytes: whole.length };
  f.model.capsule = { program: { manifestArtifactId: 'manifest' }, artifacts: [manifestArtifact, artifact] };
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(hash(await source.artifactStore.readArtifact(manifestArtifact))).toBe(metadata.hash);
    expect(await source.artifactStore.readArtifactRange(artifact, 0, 4)).toEqual(new Uint8Array(f.chunks[0]));
    await expect(source.artifactStore.readArtifact(artifact)).rejects.toThrow('piece ranges');
    for (const changed of [{ ...artifact, path: 'other/weights.bin' }, { ...artifact, hash: 'sha256:' + '0'.repeat(64) },
      { ...artifact, path: 'artifacts/model/../weights.bin' }]) {
      f.model.capsule.artifacts[1] = changed;
      await expect(source.artifactStore.readArtifactRange(changed, 0, 4)).rejects.toThrow('pinned catalog');
      f.model.capsule.artifacts[1] = artifact;
    }
    await expect(source.artifactStore.readArtifactRange(artifact, 1, 2)).rejects.toThrow('complete pinned piece');
  } finally { await source.storage.close(); }
});

it('loads nested signed metadata from its pinned native bundle without treating it as a model filename', async () => {
  const f = await fixture(1), bytes = Buffer.from('signed shader metadata');
  const metadata = { path: 'artifacts/program/host/entry.js', role: 'host-program',
    hashAlgorithm: 'sha256', hash: hash(bytes), sizeBytes: bytes.length,
    url: '/config/model-artifacts/' + hash(bytes) + '.js' };
  const artifact = { artifactId: 'host-entry', role: metadata.role, path: metadata.path,
    hash: 'sha256:' + metadata.hash, sizeBytes: metadata.sizeBytes };
  const manifest = f.model.source.files[0];
  f.model.source.files.push(metadata);
  f.model.capsule = { program: { manifestArtifactId: 'manifest' }, artifacts: [
    { artifactId: 'manifest', role: 'manifest', path: 'artifacts/model/manifest.json', hash: f.model.identity, sizeBytes: manifest.sizeBytes }, artifact] };
  const original = fs.readFile.bind(fs);
  const read = vi.spyOn(fs, 'readFile').mockImplementation((file, ...args) =>
    String(file instanceof URL ? file.pathname : file).endsWith(metadata.url) ? Promise.resolve(bytes) : original(file, ...args));
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    await f.owners[0].share(f.model, true);
    expect(f.writes.filter(row => row.type === 'reploid:custody-offer').flatMap(row => row.message.artifacts)
      .some(file => file.path === metadata.path)).toBe(false);
    expect(await source.artifactStore.readArtifact(artifact)).toEqual(new Uint8Array(bytes));
    expect(f.writes.some(row => row.type === 'reploid:custody-request')).toBe(false);
  } finally { await source.storage.close(); read.mockRestore(); }
});

it('verifies existing approved weight pieces without making a second disk copy', async () => {
  const f = await fixture();
  const source = await f.owners[1].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await source.storage.loadShardRange(0, 0, 4))).toEqual(new Uint8Array(f.chunks[0]));
    expect(await fs.readdir(f.cacheDirectories[1])).not.toContain('sha256-' + hash(f.chunks[0]));
    expect(source.getReceipt().custody.reusedBytes).toBe(4);
  } finally { await source.storage.close(); }
});
it('shares approved local files without duplicating their weights into the artifact cache', async () => {
  const f = await fixture(); await f.share();
  expect(await fs.readdir(f.cacheDirectories[1])).not.toContain('sha256-' + hash(f.chunks[0]));
  const source = await f.owners[0].preparePartitionSource(f.model);
  try { expect(new Uint8Array(await source.storage.loadShardRange(0, 0, 4))).toEqual(new Uint8Array(f.chunks[0])); }
  finally { await source.storage.close(); }
});

it('shares verified adapter bytes separately from compute and reuses them after the supplier leaves', async () => {
  const f = await fixture();
  const bytes = new Uint8Array([11, 17, 23]);
  const artifact = { artifactId: 'adapter', role: 'adapter', path: 'adapter.safetensors',
    sizeBytes: bytes.length, hash: 'sha256:' + hash(bytes), url: 'https://invalid.example/adapter' };
  f.model.adapters = [{ identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: f.model.identity, artifact }];
  await fs.writeFile(path.join(f.directories[1], artifact.path), bytes);
  await f.share();
  expect(await f.owners[0].acquireAdapter(artifact, { signal: new AbortController().signal })).toEqual(bytes);
  f.owners[1].stopSupply();
  expect(await f.owners[0].acquireAdapter(artifact, { signal: new AbortController().signal })).toEqual(bytes);
  const cancelled = new AbortController(); cancelled.abort(new Error('stopped'));
  await expect(f.owners[0].acquireAdapter(artifact, { signal: cancelled.signal })).rejects.toThrow('stopped');
});
it('fetches and caches a pinned adapter above the ordinary file allowance when no peer offers it', async () => {
  const f = await fixture();
  const bytes = new Uint8Array(policy.maxArtifactBytes + 1);
  const artifact = { artifactId: 'adapter', role: 'adapter', path: 'adapter.safetensors',
    sizeBytes: bytes.length, hash: 'sha256:' + hash(bytes), url: 'https://invalid.example/adapter' };
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(bytes));
  const controls = { signal: new AbortController().signal };
  try {
    expect(hash(await f.owners[0].acquireAdapter(artifact, controls))).toBe(hash(bytes));
    expect(hash(await f.owners[0].acquireAdapter(artifact, controls))).toBe(hash(bytes));
    await expect(f.owners[0].acquireAdapter({ ...artifact, sizeBytes: policy.maxAdapterBytes + 1 }, controls))
      .rejects.toThrow('Adapter exceeds the file allowance');
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { fetch.mockRestore(); }
});
it('fills a whole-model directory from an authorized peer and drops the duplicate cached pieces', async () => {
  const f = await fixture();
  await fs.rm(path.join(f.directories[0], 'manifest.json')); await fs.rm(path.join(f.directories[0], 'pieces.json'));
  await f.share();
  const events = [];
  const result = await f.owners[0].fillWholeModel(f.model, { onProgress: event => events.push(event.phase) });
  expect(result).toMatchObject({ filled: true, fetchedPieces: 2, completedFiles: 2 });
  expect(await fs.readFile(path.join(f.directories[0], 'weights.bin'))).toEqual(Buffer.concat(f.chunks));
  expect(hash(await fs.readFile(path.join(f.directories[0], 'manifest.json')))).toBe(f.model.identity.slice(7));
  const cached = await fs.readdir(f.cacheDirectories[0]);
  for (const chunk of f.chunks) expect(cached).not.toContain('sha256-' + hash(chunk));
  expect(events.at(-1)).toBe('complete');
  // A complete directory is left alone and needs no supplier.
  f.owners[1].stopSupply();
  expect(await f.owners[0].fillWholeModel(f.model)).toEqual({ complete: true, filled: false });
});
it('adopts a directory that still holds the manifest of the name this model replaced', async () => {
  // Recorded on a provider upgraded across a model rename: its weights folder held the earlier manifest, a
  // different size, and reading that file as this model's manifest stopped the load before adoption could run.
  const f = await fixture();
  const earlier = Buffer.from(JSON.stringify({ modelId: 'native-fixture-earlier-name', hashAlgorithm: 'sha256',
    shards: [{ filename: 'weights.bin', size: 8, hash: hash(Buffer.concat(f.chunks)) }] }));
  const model = { ...f.model, supersedes: [{ id: 'native-fixture-earlier-name', identity: 'sha256:' + hash(earlier) }] };
  // The folder also keeps the earlier name's piece index; left in place it refused every later load.
  const earlierIndex = Buffer.from(JSON.stringify({ schema: 'doppler.verified-pieces/v1', manifestIdentity: 'sha256:' + hash(earlier), files: [] }));
  await fs.writeFile(path.join(f.directories[0], 'manifest.json'), earlier);
  await fs.writeFile(path.join(f.directories[0], 'pieces.json'), earlierIndex);
  await fs.writeFile(path.join(f.directories[0], 'weights.bin'), Buffer.concat(f.chunks));
  await f.share();
  const result = await f.owners[0].fillWholeModel(model);
  // The weights already present are kept after their hash is checked; only metadata is replaced.
  expect(result).toMatchObject({ filled: true, fetchedPieces: 0 });
  expect(hash(await fs.readFile(path.join(f.directories[0], 'manifest.json')))).toBe(model.identity.slice(7));
  const indexFile = model.source.files.find(file => file.role === 'model-piece-index');
  expect(hash(await fs.readFile(path.join(f.directories[0], 'pieces.json')))).toBe(indexFile.hash);
  const kept = (await fs.readdir(f.directories[0])).filter(name => name.includes('.superseded-')).sort();
  expect(kept).toEqual([`manifest.json.superseded-${hash(earlier).slice(0, 12)}`, `pieces.json.superseded-${hash(earlierIndex).slice(0, 12)}`]);
  expect(await fs.readFile(path.join(f.directories[0], 'weights.bin'))).toEqual(Buffer.concat(f.chunks));
});
function fakeOrigin(bytesFor, { corrupt = false } = {}) {
  const requests = [];
  const fetch = async (url, init) => {
    const name = url.split('/').at(-1), bytes = bytesFor(name); requests.push({ url, range: init.headers.range ?? null, credentials: init.credentials });
    if (!bytes) return new Response('missing', { status: 404 });
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.range || '') || [];
    const body = start === undefined ? Buffer.from(bytes) : Buffer.from(bytes.subarray(Number(start), Number(end) + 1));
    if (corrupt && start !== undefined && Number(start) > 0) body[0] ^= 0xff;
    return new Response(body, start === undefined ? { status: 200 } : { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` } });
  };
  return { fetch, requests };
}
const originTable = model => ({ schema: 'reploid.native-model-origins/v1', origins: { [model.id]: { modelIdentity: model.identity, kind: 'huggingface',
  repoId: 'owner/repo', revision: 'a'.repeat(40), path: 'models/' + model.id } } });
async function soloHost(f, origin) {
  const directory = await folder(), cacheDirectory = await folder();
  // Bundled pinned metadata (the delivery's served config) stands in as local files here.
  for (const name of ['manifest.json', 'pieces.json']) await fs.copyFile(path.join(f.directories[0], name), path.join(directory, name));
  const transport = { getPeerId: () => 'solo', getConnectedPeers: () => [], onMessage() {}, onDataChannel: () => () => {}, sendToPeer: () => true, broadcast() {} };
  const host = await createNativeModelFiles({ transport, modelDirectory: directory, cacheDirectory, modelOrigins: originTable(f.model),
    originFetch: origin.fetch, peerGraceMs: 20 });
  hosts.push(host); return { host, directory };
}
it('fills from the pinned origin when no peer is online, by verified ranges and without credentials', async () => {
  const f = await fixture(1), whole = Buffer.concat(f.chunks), origin = fakeOrigin(name => name === 'weights.bin' ? whole : null);
  const { host, directory } = await soloHost(f, origin), events = [];
  const result = await host.fillWholeModel(f.model, { onProgress: event => events.push(event) });
  expect(await fs.readFile(path.join(directory, 'weights.bin'))).toEqual(whole);
  expect(result.sources).toEqual({ 'pinned-origin:huggingface': { pieces: 2, bytes: 8 } });
  // Per-supplier attribution names the pinned repository and revision, never an address.
  expect(result.suppliers).toEqual({ [`origin:owner/repo@${'a'.repeat(40)}`]: { pieces: 2, bytes: 8 } });
  expect(events.filter(event => event.phase === 'piece').map(event => event.supplier)).toEqual(Array(2).fill(`origin:owner/repo@${'a'.repeat(40)}`));
  expect(events.at(-1)).toMatchObject({ phase: 'complete', suppliers: result.suppliers });
  expect(events.find(event => event.phase === 'source')).toMatchObject({ source: 'pinned-origin:huggingface',
    origin: `huggingface:owner/repo@${'a'.repeat(40)}/models/native-fixture` });
  // Pieces are fetched concurrently, so the order the two requests were issued in is not part of the contract.
  expect(origin.requests.map(request => [request.url, request.range, request.credentials]).sort((a, b) => a[1].localeCompare(b[1]))).toEqual([
    [`https://huggingface.co/owner/repo/resolve/${'a'.repeat(40)}/models/native-fixture/weights.bin`, 'bytes=0-3', 'omit'],
    [`https://huggingface.co/owner/repo/resolve/${'a'.repeat(40)}/models/native-fixture/weights.bin`, 'bytes=4-7', 'omit']]);
  // The manifest is the bundled pinned copy, never the origin's.
  expect(origin.requests.some(request => request.url.endsWith('manifest.json'))).toBe(false);
});
it('rejects a corrupted origin range and leaves no model file', async () => {
  const f = await fixture(1), origin = fakeOrigin(name => name === 'weights.bin' ? Buffer.concat(f.chunks) : null, { corrupt: true });
  const { host, directory } = await soloHost(f, origin);
  await expect(host.fillWholeModel(f.model)).rejects.toMatchObject({ code: 'WHOLE_MODEL_PIECE_REJECTED' });
  const names = await fs.readdir(directory);
  expect(names).not.toContain('weights.bin');
});
it('prefers authorized peers over the pinned origin', async () => {
  const origin = fakeOrigin(() => { throw new Error('origin must not be asked'); });
  const f = await fixture(2, { hostOptions: model => ({ modelOrigins: originTable(model), originFetch: origin.fetch }) });
  await fs.rm(path.join(f.directories[0], 'manifest.json'));
  await f.share();
  const result = await f.owners[0].fillWholeModel(f.model);
  expect(result.sources).toEqual({ 'authorized-custody-peers': { pieces: 2, bytes: 8 } });
  // The supplying peer is named by its room participant id.
  expect(result.suppliers).toEqual({ 1: { pieces: 2, bytes: 8 } });
  expect(origin.requests).toEqual([]);
});
it('retries only a rejected whole-model piece against the pinned origin', async () => {
  const chunks = [Buffer.from([1, 2, 3, 4]), Buffer.from([5, 6, 7, 8])];
  const weights = Buffer.concat(chunks);
  const origin = fakeOrigin(name => name === 'weights.bin' ? weights : null);
  const f = await fixture(2, { chunks, hostOptions: model => ({ modelOrigins: originTable(model), originFetch: origin.fetch }) });
  await f.share();
  const corrupt = Buffer.from(weights);
  corrupt[chunks[0].length] ^= 0xff;
  await fs.writeFile(path.join(f.directories[1], 'weights.bin'), corrupt);

  const events = [];
  const result = await f.owners[0].fillWholeModel(f.model, { onProgress: event => events.push(event) });
  expect(await fs.readFile(path.join(f.directories[0], 'weights.bin'))).toEqual(weights);
  expect(result.suppliers).toEqual({ 1: { pieces: 1, bytes: 4 }, [`origin:owner/repo@${'a'.repeat(40)}`]: { pieces: 1, bytes: 4 } });
  expect(origin.requests.map(request => request.range)).toEqual(['bytes=4-7']);
  expect(events).toContainEqual(expect.objectContaining({ phase: 'source-failed', source: 'authorized-custody-peers', piece: 'sha256:' + hash(chunks[1]) }));
});
it('attributes partition pieces to the custody peer that delivered them', async () => {
  const f = await fixture(); await f.share(); const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    await source.storage.loadShardRange(0, 0, 8);
    expect(source.getReceipt().custody.suppliers).toEqual({ 1: { pieces: 2, bytes: 8 } });
  } finally { await source.storage.close(); }
});
it('ships origins only for catalog models whose identity the pin names', async () => {
  const { resolvePinnedOrigin } = await import('../../server/native-model-origin.js');
  const table = JSON.parse(await fs.readFile(new URL('../../server/native-model-origins.json', import.meta.url), 'utf8'));
  const catalog = JSON.parse(await fs.readFile(new URL('../../shared/config/chat-models.json', import.meta.url), 'utf8'));
  const models = new Map((Array.isArray(catalog) ? catalog : catalog.models).map(model => [model.id, model]));
  expect(Object.keys(table.origins).sort()).toEqual(['inkling-2-mini-text-bf16-af32', 'qwen-3-5-0-8b-q4k-ef16-af32-vf16', 'qwen-3-5-0-8b-text-q4k-af32',
    'qwen-3-5-2b-q4k-ef16-af32', 'qwen-3-8-27b-text-q4k-ef16-af32', 'qwen-4-35b-a3b-text-q4k-ehf16-af32-q40ple']);
  for (const id of Object.keys(table.origins)) {
    const origin = resolvePinnedOrigin(models.get(id), table);
    expect(origin.url('tokenizer.json')).toBe(`https://huggingface.co/${table.origins[id].repoId}/resolve/${table.origins[id].revision}/${table.origins[id].path}/tokenizer.json`);
    expect(origin.supplier).toBe(`origin:clocksmith/rdrr@${table.origins[id].revision}`);
  }
  expect(resolvePinnedOrigin(models.get('qwen-3-5-0-8b-q4k-ef16-af32-vf16'), table).label)
    // Reissued under a new name over the same weights: the repository directory keeps the earlier name.
    .toBe('huggingface:clocksmith/rdrr@ea7b211b72c4d43687fa72802dee7aba74eca293/models/qwen-3-5-0-8b-q4k-ehaf16');
  expect(resolvePinnedOrigin(models.get('qwen-3-8-27b-text-q4k-ef16-af32'), table).label)
    .toBe('huggingface:clocksmith/rdrr@03345c4dde66115b9d3e26dca3362ef2fb39220e/models/qwen-3-8-27b-text-q4k-ef16-af32');
  // The 35B is not published at any origin; it has no pin.
  expect(resolvePinnedOrigin(models.get('qwen-3-6-35b-a3b-text-source-q40-hq6k-af32'), table)).toBeNull();
  // A pin never serves another identity of the same model id.
  expect(() => resolvePinnedOrigin({ ...models.get('qwen-3-5-0-8b-q4k-ef16-af32-vf16'), identity: 'sha256:' + '0'.repeat(64) }, table)).toThrow('another model identity');
});

it('uses exact host-approved external sources while retaining pinned piece verification', async () => {
  const external = path.join(await folder(), 'source.gguf');
  await fs.writeFile(external, new Uint8Array([1,2,3,4,5,6,7,8]));
  const f = await fixture(1, { directSource: true, hostOptions: () => ({ sourceFilePaths: { 'weights.bin': external }, peerGraceMs: 0 }) });
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(new Uint8Array(await source.storage.loadShardRange(0, 1, 2))).toEqual(new Uint8Array([2,3]));
    await fs.writeFile(external, new Uint8Array([8,7,6,5,4,3,2,1]));
    await expect(source.storage.loadShardRange(0, 4, 4)).rejects.toThrow();
  } finally { await source.storage.close(); }
});

it('uses a snapshotted trusted storage runtime without changing custody or pinned source checks', async () => {
  const runtime = await import('dopplerx/partitions');
  const factory = vi.fn(options => runtime.createVerifiedPieceStorage(options));
  const injected = { createVerifiedPieceStorage: factory };
  const f = await fixture(1, { hostOptions: () => ({ artifactRuntime: injected, peerGraceMs: 0 }) });
  injected.createVerifiedPieceStorage = () => { throw new Error('Mutated runtime must not run'); };
  await fs.writeFile(path.join(f.directories[0], 'weights.bin'), Buffer.concat(f.chunks));
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    expect(factory).toHaveBeenCalledTimes(2);
    expect(new Uint8Array(await source.storage.loadShardRange(0, 0, 4))).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(source.getReceipt().custody.reusedBytes).toBe(4);
    await fs.writeFile(path.join(f.directories[0], 'weights.bin'), new Uint8Array([1, 2, 3, 4, 8, 7, 6, 5]));
    await expect(source.storage.loadShardRange(0, 4, 4)).rejects.toThrow();
  } finally { await source.storage.close(); }
  await expect(createNativeModelFiles({ artifactRuntime: {} })).rejects.toThrow('verified piece storage factory');
});

it('goes on with a transfer to another computer while it stores a new piece of its own', async () => {
  const chunks = [Buffer.alloc(3 * 262144, 1), Buffer.alloc(3 * 262144, 2)];
  let store = null;
  // The reader's first request for bytes waits until the computer it reads from has stored and offered another piece.
  const owner = { admitSupply: () => true, pieceTimeoutMs: ms => ms, paceChannel: create => options => {
    const channel = create(options);
    return { ...channel, async requestChunk(message, controls) { const once = store; store = null; await once?.(); return channel.requestChunk(message, controls); } };
  } };
  const f = await fixture(3, { chunks, hostOptions: (_model, i) => i === 2 ? { owner } : {} });
  // The reader sees only what computer 0 offers.
  f.network.intercept = ({ from, peer, type, message }) => { if (type === 'reploid:custody-offer' && from === 1 && peer === '2') message.artifacts = []; };
  await fs.unlink(path.join(f.directories[2], 'weights.bin'));
  await f.owners[1].share(f.model, true); await f.owners[0].share(f.model, true);
  const source = await f.owners[0].preparePartitionSource(f.model), reader = await f.owners[2].preparePartitionSource(f.model);
  try {
    await source.storage.loadShardRange(0, 0, chunks[0].length);
    const offers = () => f.writes.filter(row => row.from === 0 && row.peer === '2' && row.type === 'reploid:custody-offer').length;
    let added = 0;
    store = async () => { const before = offers(); await source.storage.loadShardRange(0, chunks[0].length, chunks[1].length); added = offers() - before; };
    expect(hash(new Uint8Array(await reader.storage.loadShardRange(0, 0, chunks[0].length)))).toBe(hash(chunks[0]));
    expect(added).toBeGreaterThan(0);
    const grants = f.writes.filter(row => row.from === 0 && row.peer === '2' && row.type === 'reploid:custody-response' && row.message.authorization);
    expect(grants).toHaveLength(1);
    // The new piece is offered too.
    expect(hash(new Uint8Array(await reader.storage.loadShardRange(0, chunks[0].length, chunks[1].length)))).toBe(hash(chunks[1]));
  } finally { await source.storage.close(); await reader.storage.close(); }
});

it('overlaps two signed piece grants across different suppliers while keeping each supplier to one active transfer', async () => {
  const chunks = [Buffer.alloc(3 * 262144, 1), Buffer.alloc(3 * 262144, 2)];
  let active = 0, peak = 0;
  const transferSupplier = new Map();
  const activeTransfersBySupplier = new Map();
  const peakTransfersPerSupplier = new Map();
  const grantsPresent = Promise.withResolvers();
  const owner = {
    admitSupply: () => true,
    pieceTimeoutMs: ms => ms,
    paceChannel: create => options => {
      const channel = create(options);
      return { ...channel, async requestChunk(message, controls) {
        active++; peak = Math.max(peak, active);
        const supplier = transferSupplier.get(message.transferId) ?? message.transferId;
        const set = activeTransfersBySupplier.get(supplier) ?? new Set();
        set.add(message.transferId);
        activeTransfersBySupplier.set(supplier, set);
        peakTransfersPerSupplier.set(supplier, Math.max(peakTransfersPerSupplier.get(supplier) ?? 0, set.size));
        try {
          await grantsPresent.promise;
          return await channel.requestChunk(message, controls);
        } finally {
          active--;
          set.delete(message.transferId);
        }
      } };
    }
  };
  const f = await fixture(3, { chunks, hostOptions: (_model, i) => i === 0 ? { owner } : {} });
  const transfers = new Set();
  f.network.intercept = ({ from, type, message }) => {
    // Advertise chunk 0 from supplier 1 and chunk 1 from supplier 2 so the requester overlaps across suppliers.
    if (type === 'reploid:custody-offer' && (from === 1 || from === 2)) {
      const keepHash = hash(chunks[from - 1]);
      message.artifacts = message.artifacts.filter(file => !file.path.startsWith('piece-') || file.hash === keepHash);
    }
    if (type === 'reploid:custody-response' && message.authorization) {
      transferSupplier.set(message.authorization.transferId, from);
      transfers.add(message.authorization.transferId);
      if (transfers.size === 2) grantsPresent.resolve();
    }
  };
  await f.share(1);
  await f.share(2);
  const result = await f.owners[0].fillWholeModel(f.model);
  expect(result.fetchedPieces).toBe(2);
  expect([...transfers]).toHaveLength(2);
  expect(peak).toBe(2);
  expect([...peakTransfersPerSupplier.values()].every(p => p <= 1)).toBe(true);
  expect(active).toBe(0);
  expect(hash(await fs.readFile(path.join(f.directories[0], 'weights.bin')))).toBe(hash(Buffer.concat(chunks)));
  const receipts = f.owners[0].getDeliveryEvidence();
  expect(receipts).toHaveLength(2);
  expect(receipts.every(row => row.receipt.completed.length === 1 && row.receipt.attempts.length === 3)).toBe(true);
});

it('waits for a single-slot authorized peer without overloading it or falling back to pinned origin', async () => {
  const origin = fakeOrigin(() => { throw new Error('Unexpected origin access'); });
  const owner = { admitSupply: ({ active }) => active === 0, paceChannel: create => create, pieceTimeoutMs: ms => ms };
  const f = await fixture(2, { hostOptions: (model, i) => ({
    modelOrigins: originTable(model), originFetch: origin.fetch, ...(i === 1 ? { owner } : {})
  }) });
  await f.share();
  const result = await f.owners[0].fillWholeModel(f.model);
  expect(f.writes.some(row => row.message.error === 'File contribution unavailable')).toBe(false);
  expect(result.sources).toEqual({ 'authorized-custody-peers': { pieces: 2, bytes: 8 } });
  expect(origin.requests).toEqual([]);
});

it('takes verified partial, peer and pinned origin pieces for the same whole file', async () => {
  const chunks = [Buffer.from('aaaa'), Buffer.from('bbbb'), Buffer.from('cccc')];
  const origin = fakeOrigin(() => Buffer.concat(chunks));
  const f = await fixture(2, { chunks, hostOptions: model => ({
    modelOrigins: originTable(model), originFetch: origin.fetch, peerGraceMs: 0
  }) });
  await fs.writeFile(path.join(f.directories[0], 'weights.bin.partial'), chunks[0]);
  // Publish a complete supplier inventory, then model a peer that has only the middle piece.
  f.network.intercept = ({ from, type, message }) => {
    if (from === 1 && type === 'reploid:custody-offer') {
      message.artifacts = message.artifacts.filter(file => !file.path.startsWith('piece-') || file.hash === hash(chunks[1]));
    }
  };
  await f.share();
  const result = await f.owners[0].fillWholeModel(f.model);
  expect(result.sources['partial-file']).toEqual({ pieces: 1, bytes: 4 });
  expect(result.sources['authorized-custody-peers']).toEqual({ pieces: 1, bytes: 4 });
  expect(origin.requests.map(request => request.range)).toEqual(['bytes=8-11']);
  expect(await fs.readFile(path.join(f.directories[0], 'weights.bin'))).toEqual(Buffer.concat(chunks));
});

it('cancels active and queued signed chunks and permits a later whole fill', async () => {
  const chunks = [Buffer.alloc(3 * 262144, 19), Buffer.alloc(3 * 262144, 23)];
  const bothRunning = Promise.withResolvers();
  let stalled = true, active = 0, peak = 0;
  const owner = { admitSupply: () => true, pieceTimeoutMs: ms => ms, paceChannel: create => options => {
    const channel = create(options);
    return { ...channel, async requestChunk(message, controls) {
      active++; peak = Math.max(peak, active);
      try {
        if (stalled) {
          if (active === 2) bothRunning.resolve();
          await new Promise((_, reject) => controls.signal.addEventListener('abort', () => reject(controls.signal.reason), { once: true }));
        }
        return await channel.requestChunk(message, controls);
      } finally { active--; }
    } };
  } };
  const f = await fixture(2, { chunks, hostOptions: (_model, i) => i === 0 ? { owner } : {} });
  await f.share();
  const controller = new AbortController();
  const stopped = f.owners[0].fillWholeModel(f.model, { signal: controller.signal });
  await bothRunning.promise; controller.abort(new Error('stop pending fill'));
  await expect(stopped).rejects.toThrow('stop pending fill');
  expect(active).toBe(0); expect(f.owners[0].getState().pending).toBe(0);
  stalled = false;
  const complete = await f.owners[0].fillWholeModel(f.model);
  expect(complete).toMatchObject({ complete: true, fetchedPieces: 2 });
  expect(peak).toBe(2); expect(active).toBe(0);
});

const offerMessage = type => type === 'reploid:custody-offer';
const read = async (source, index) => new Uint8Array(await source.storage.loadShardRange(0, index * 4, 4));
/** A stage on host 0 with a pinned origin. `offering` decides which offers of host 1 arrive, and when. */
async function waitingStage({ origin = fakeOrigin(() => { throw new Error('origin must not be asked'); }), withOrigin = true, peerGraceMs = 5000, options, offering = () => {} } = {}) {
  const f = await fixture(2, { hostOptions: model => ({ peerGraceMs, ...(withOrigin ? { modelOrigins: originTable(model), originFetch: origin.fetch } : {}) }) });
  f.network.intercept = row => { if (offerMessage(row.type)) offering(row); };
  await f.share();
  const source = await f.owners[0].preparePartitionSource(f.model, options);
  return { f, source, origin };
}
const lost = message => { delete message.artifacts; delete message.files; };
const timed = async run => { const started = performance.now(); const value = await run().catch(error => error); return { value, ms: performance.now() - started }; };

it('a stage that asks before its supplier has announced takes the piece from that supplier, not from the origin', async () => {
  const origin = fakeOrigin(() => { throw new Error('origin must not be asked'); });
  const f = await fixture(2, { hostOptions: model => ({ peerGraceMs: 5000, modelOrigins: originTable(model), originFetch: origin.fetch }) });
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    const reading = read(source, 0);
    await new Promise(resolve => setTimeout(resolve, 300));
    await f.share();
    expect(await reading).toEqual(new Uint8Array(f.chunks[0]));
    expect(await read(source, 1)).toEqual(new Uint8Array(f.chunks[1]));
    expect(origin.requests).toEqual([]);
  } finally { await source.storage.close(); }
});
it('a waiting stage announces itself, so a supplier whose connection opened later answers without its own timer', async () => {
  const { f, source, origin } = await waitingStage();
  try {
    // Without a connection neither side remembers the other's announcements.
    f.network.connected = false; for (const host of f.owners) host.getState();
    const reading = read(source, 0);
    await new Promise(resolve => setTimeout(resolve, 200));
    const before = f.writes.length; f.network.connected = true;
    expect(await reading).toEqual(new Uint8Array(f.chunks[0]));
    const offers = f.writes.slice(before).filter(row => offerMessage(row.type));
    expect(offers.map(row => row.from).slice(0, 2)).toEqual([0, 1]);
    expect(origin.requests).toEqual([]);
  } finally { await source.storage.close(); }
});
it('a stage waits for a list that arrives in parts: the first delivery does not end the wait', async () => {
  const first = hash(Buffer.from([1, 2, 3, 4])); let listed = () => false;
  const { f, source, origin } = await waitingStage({ offering: ({ from, message }) => {
    if (from === 1) message.artifacts = message.artifacts.filter(row => listed(row));
  } });
  const later = async (index, rows) => {
    const reading = read(source, index);
    await new Promise(resolve => setTimeout(resolve, 300));
    listed = rows; f.owners[1].announce();
    return reading;
  };
  try {
    expect(await later(0, row => row.hash === first)).toEqual(new Uint8Array(f.chunks[0]));
    expect(await later(1, () => true)).toEqual(new Uint8Array(f.chunks[1]));
    expect(origin.requests).toEqual([]);
  } finally { await source.storage.close(); }
});
it('a stage waits once for all its pieces before it uses the origin', async () => {
  const origin = fakeOrigin(() => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
  const { f, source } = await waitingStage({ origin, peerGraceMs: 400, offering: ({ message }) => lost(message) });
  try {
    const before = f.writes.length, first = await timed(() => read(source, 0)), second = await timed(() => read(source, 1));
    // It asks at once and then once a second, however often it looks.
    expect(f.writes.slice(before).filter(row => row.from === 0 && offerMessage(row.type))).toHaveLength(1);
    expect([first.value, second.value]).toEqual(f.chunks.map(chunk => new Uint8Array(chunk)));
    expect(first.ms).toBeGreaterThanOrEqual(390); expect(second.ms).toBeLessThan(300);
    expect(origin.requests.map(request => request.range)).toEqual(['bytes=0-3', 'bytes=4-7']);
  } finally { await source.storage.close(); }
});
it('without an origin a stage that no peer supplies fails after the same single wait', async () => {
  const { source } = await waitingStage({ withOrigin: false, peerGraceMs: 400, offering: ({ message }) => lost(message) });
  try {
    const first = await timed(() => read(source, 0)), second = await timed(() => read(source, 1));
    for (const { value } of [first, second]) {
      expect(value.message).toBe('No eligible source supplied the verified piece');
      expect(value.errors.map(error => error.message)).toContain('No peer offers the assigned verified piece');
    }
    expect(first.ms).toBeGreaterThanOrEqual(390); expect(second.ms).toBeLessThan(300);
  } finally { await source.storage.close(); }
});
it('local and cached pieces neither wait nor start the wait', async () => {
  const origin = fakeOrigin(() => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
  const { f, source } = await waitingStage({ origin, peerGraceMs: 600, offering: ({ message }) => lost(message) });
  try {
    await fs.writeFile(path.join(f.cacheDirectories[0], 'sha256-' + hash(f.chunks[0])), f.chunks[0]);
    const cached = await timed(() => read(source, 0));
    expect(cached.value).toEqual(new Uint8Array(f.chunks[0])); expect(cached.ms).toBeLessThan(400);
    await new Promise(resolve => setTimeout(resolve, 650));
    expect((await timed(() => read(source, 1))).ms).toBeGreaterThanOrEqual(590);
  } finally { await source.storage.close(); }
  const local = await f.owners[1].preparePartitionSource(f.model);
  try { const whole = await timed(() => read(local, 1)); expect(whole.value).toEqual(new Uint8Array(f.chunks[1])); expect(whole.ms).toBeLessThan(400); }
  finally { await local.storage.close(); }
});
it('stopping a stage ends its wait at once, and a wait of zero asks only once', async () => {
  const controller = new AbortController(), silent = ({ message }) => lost(message);
  const stopped = await waitingStage({ withOrigin: false, options: { signal: controller.signal }, offering: silent });
  try {
    const reading = timed(() => read(stopped.source, 0));
    await new Promise(resolve => setTimeout(resolve, 200)); controller.abort(new Error('Contribution stopped'));
    const { value, ms } = await reading;
    expect(value).toBeInstanceOf(Error); expect(ms).toBeLessThan(1500);
  } finally { await stopped.source.storage.close(); }
  const once = await waitingStage({ withOrigin: false, options: { waitForOfferMs: 0 }, offering: silent });
  try { const { value, ms } = await timed(() => read(once.source, 0)); expect(value.message).toMatch('No eligible source'); expect(ms).toBeLessThan(400); }
  finally { await once.source.storage.close(); }
});
it('a long wait leaves the origin half of the time limit of a piece', async () => {
  const origin = fakeOrigin(() => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
  const owner = { admitSupply: () => true, paceChannel: create => create, pieceTimeoutMs: () => 1000 };
  const f = await fixture(1, { hostOptions: model => ({ owner, peerGraceMs: 60000, modelOrigins: originTable(model), originFetch: origin.fetch }) });
  const source = await f.owners[0].preparePartitionSource(f.model);
  try {
    const { value, ms } = await timed(() => read(source, 0));
    expect(value).toEqual(new Uint8Array(f.chunks[0])); expect(ms).toBeGreaterThanOrEqual(490); expect(ms).toBeLessThan(1000);
  } finally { await source.storage.close(); }
});
