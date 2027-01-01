import { describe, it, expect, vi } from 'vitest';
import { operationRoles, weightSupplyOfferFromInventory } from '../../packages/reploid/src/contracts/computer-records.js';
import { createCustodyExchange } from '../../packages/reploid/src/artifacts/custody/exchange.js';
import { CUSTODY_CERTIFICATE_LIFETIME_MS, checkCustodyKeyCertificate, createCustodyKeyCertifier } from '../../packages/reploid/src/artifacts/custody-certificate.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createPeerPackSupplier, createPeerPackArtifactStore } from '../../shared/pool/peer-pack-custody.js';
import { createPeerPackDataChannel } from '../../shared/pool/peer-pack-data-channel.js';
import { createSigningKeyPair, exportPublicKey, sha256Hex } from '../../shared/pool/inference-receipt.js';
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { DELIVERY_ATTESTATION_SCHEMA } from '../../packages/reploid/src/artifacts/delivery-attestation.js';
import { verifyCanonicalSignature } from '../../packages/reploid/src/artifacts/signatures.js';
import { channels } from '../helpers/memory-peer-network.js';

async function fixture({ openChannels = channels, channelLimits = {}, hash = hashDopplerEvidence, afterCheckpoint = () => {}, count = 2, maxPeers = 16, maxSupplyBytes = 100, commitArtifact, onChange = () => {}, clockOffsets = [], grantMs = [], supplierGrant = () => {}, supplyBudgets = [], sendResult = () => true, onSupplier = () => {}, onError = () => {}, timeoutMs = 1000, down = new Set(), certify = null, prefix = '', inventory = {} } = {}) {
  // Connection IDs are prefix + index; a prefix makes them valid transport session IDs (contracts/identifiers.js).
  const id = i => prefix + i, index = peer => Number(peer.slice(prefix.length));
  const bytes = new Uint8Array([1, 2, 3, 4, 5]), stores = Array.from({ length: count }, () => new Map()), callbacks = [], opened = [], owners = [], receipts = [], requests = [], deliveries = [];
  const file = { path: 'shard.bin', role: 'model-weights', sizeBytes: 5, hash: (await sha256Hex(bytes)).slice(7), hashAlgorithm: 'sha256' };
  const policy = { maxTransfers: 2, maxPeers, maxAcquisitionAttempts: 4, maxSupplyBytes, maxArtifactBytes: 20, maxInventoryFiles: 128, grantMs: 5000, ...inventory,
    channel: { maxFrameBytes: 128, maxControlBytes: 4096, maxChunkBytes: 2,
      maxBufferedBytes: 8192, maxPendingRequests: 2, maxTransferBytes: 1048576, timeoutMs, ...channelLimits } };
  const reads = vi.fn(async () => bytes.slice());
  for (let i = 0; i < count; i++) {
    const pair = await createSigningKeyPair(), publicKey = await exportPublicKey(pair.publicKey);
    let durableReserved = 0;
    const supplyBudget = supplyBudgets[i] || { getState: () => ({ reservedBytes: durableReserved, maxBytes: maxSupplyBytes }),
      async reserve(bytes) { if (durableReserved + bytes > maxSupplyBytes) throw new Error('File contribution limit reached'); durableReserved += bytes; return this.getState(); } };
    const checkpoints = new Map();
    // A peer id in `down` is disconnected from everyone until it is removed again.
    const transport = { getConnectedPeers: () => stores.map((_, n) => ({ id: id(n) }))
      .filter(peer => peer.id !== id(i) && !down.has(peer.id) && !down.has(id(i))),
      onMessage: (type, handler) => stores[i].set(type, handler),
      sendToPeer: (peer, type, payload) => {
        if (!sendResult(i, peer, type, payload)) return false;
        if (type === 'reploid:custody-request' && payload.maxExpiresAt !== undefined) requests.push(structuredClone(payload));
        queueMicrotask(() => stores[index(peer)].get(type)?.(id(i), structuredClone(payload))); return true;
      },
      broadcast(type, payload) { for (const peer of this.getConnectedPeers()) this.sendToPeer(peer.id, type, payload); },
      onDataChannel: (_, callback) => { callbacks[i] = callback; return () => {}; },
      openDataChannel(peer) {
        // Like the mesh transport: one channel per peer until the last one's close event.
        if (opened.some(pair => pair.peers === [i, index(peer)].join() && pair[0].readyState !== 'closed')) throw new Error('Unsupported or duplicate auxiliary channel');
        const [left, right] = openChannels(); opened.push(Object.assign([left, right], { peers: [i, index(peer)].join() })); callbacks[index(peer)](id(i), right); return left; }
    };
    owners.push(createCustodyExchange({ transport, identity: { peerId: id(i), privateKey: pair.privateKey, publicKey },
      policy: { ...policy, grantMs: grantMs[i] ?? policy.grantMs },
      ports: { supplyBudget, now: () => Date.now() + (clockOffsets[i] || 0),
        createSupplier: async options => { supplierGrant(options.authorization, i); const supplier = await createPeerPackSupplier(options); onSupplier(supplier, i); return supplier; }, createStore: createPeerPackArtifactStore,
        createChannel: createPeerPackDataChannel, readArtifact: (file, controls) => reads(file, controls, i),
        async verifyArtifact(descriptor, data) { if (await sha256Hex(data) !== 'sha256:' + descriptor.hash) throw new Error('integrity'); },
        commitArtifact,
        checkpoints: {
          getChunk: async chunk => checkpoints.get(chunk.hash)?.slice() || null,
          putChunk: async (chunk, data) => { checkpoints.set(chunk.hash, data.slice()); afterCheckpoint(chunk); },
          deleteChunk: async chunk => { checkpoints.delete(chunk.hash); }
        },
        onError, hash, hashBytes: sha256Hex, observe: receipt => receipts.push(receipt),
        observeDelivery: record => deliveries.push({ owner: i, ...record }),
        ...(certify?.(i) ? { certificate: certify(i)({ custodyPeerId: id(i), custodyPublicKey: publicKey, privateKey: pair.privateKey }) } : {}),
        onChange: () => onChange(i) } }));
  }
  return { owners, opened, callbacks, file, bytes, reads, receipts, stores, requests, deliveries, close: () => owners.forEach(owner => owner.close()) };
}

it('checks an announced inventory once, not on every state read, and a new announcement replaces the record', async () => {
  const f = await fixture({ prefix: 'peer-' }), [a, b] = f.owners;
  try {
    b.offer([f.file]);
    await vi.waitFor(() => expect(a.getState().offers).toHaveLength(1));
    const [first] = a.getState().offers;
    expect(a.getState().offers[0]).toBe(first);
    // Shared between reads, so no reader can change what the next one sees.
    expect([first, first.scope, ...Object.values(first.scope), ...first.scope.files].every(Object.isFrozen)).toBe(true);
    b.offer([f.file, { ...f.file, path: 'second.bin', hash: 'a'.repeat(64) }]);
    await vi.waitFor(() => expect(a.getState().offers[0].scope.files).toHaveLength(2));
    expect(first.scope.files).toHaveLength(1);
  } finally { await f.close(); }
});

it('cannot renew the supply allowance by refreshing inventory or stopping and restarting', async () => {
  const f = await fixture({ maxSupplyBytes: 5 }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    await a.acquire(f.file, { signal: new AbortController().signal });
    for (const stop of [false, true]) {
      if (stop) b.stopSupply();
      b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
      expect(b.getState().suppliedBytes).toBe(5);
      await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow();
      expect(b.getState().suppliedBytes).toBe(5);
    }
    expect(f.reads).toHaveBeenCalledOnce();
  } finally { await f.close(); }
});

it.each([[0, 250], [250, 0]])('acquires signed files in both directions with peer clock offsets %d/%d', async (firstOffset, secondOffset) => {
  const f = await fixture({ clockOffsets: [firstOffset, secondOffset] }), [a, b] = f.owners;
  try {
    a.offer([f.file]); b.offer([f.file]);
    await vi.waitFor(() => { expect(a.has(f.file)).toBe(true); expect(b.has(f.file)).toBe(true); });
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(await b.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
  } finally { f.close(); }
});

it('clips a supplier grant to the requester allowance while preserving signed verification', async () => {
  let expiry;
  const f = await fixture({ grantMs: [2000, 5000], supplierGrant: grant => { expiry = grant.expiresAt; } });
  const [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(expiry).toBe(f.requests[0].maxExpiresAt);
    expect(f.receipts).toHaveLength(1);
  } finally { f.close(); }
});

it('rejects a correctly signed supplier grant that expands the requested expiry', async () => {
  const f = await fixture({ supplierGrant: grant => { grant.expiresAt += 1000; } }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('File grant exceeds requested acquisition');
    expect(f.receipts).toEqual([]);
  } finally { f.close(); }
});
it('acquires only an authenticated range of an approved file and rejects invalid ranges', async () => {
  const f = await fixture(); const [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const bytes = f.bytes.slice(1, 4), range = { offset: 1, size: 3, identity: await sha256Hex(bytes) };
    expect(await a.acquire(f.file, { signal: new AbortController().signal, range })).toEqual(bytes);
    expect(f.receipts.at(-1).receivedBytes).toBe(3);
    expect(f.receipts.at(-1).maxConcurrentChunks).toBe(2);
    expect(f.receipts.at(-1).peakInFlightBytes).toBeLessThanOrEqual(4);
    expect(f.receipts.at(-1).completed[0].sizeBytes).toBe(3);
    await expect(a.acquire(f.file, { signal: new AbortController().signal,
      range: { ...range, offset: 4 } })).rejects.toThrow('Invalid verified file range');
    await expect(a.acquire(f.file, { signal: new AbortController().signal,
      range: { ...range, identity: 'sha256:' + '0'.repeat(64) } })).rejects.toThrow();
  } finally { f.close(); }
});

it('acquires verified bytes through signed custody only after independent file contribution and releases transfer slots', async () => {
  const f = await fixture(), [a, b] = f.owners;
  try {
    expect(a.has(f.file)).toBe(false); expect(f.reads).not.toHaveBeenCalled();
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    for (let i = 0; i < 4; i++) expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(f.receipts).toHaveLength(4);
    expect(f.receipts.map(receipt => receipt.receivedBytes)).toEqual([5, 0, 0, 0]);
    expect(f.receipts.map(receipt => receipt.cacheBytes)).toEqual([0, 5, 5, 5]);
    b.stopSupply(); await vi.waitFor(() => expect(a.has(f.file)).toBe(false));
    await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('No authorized peer');
  } finally { f.close(); }
});

it('retains verified acquisition and reports a rejected confirmation without counting delivery at the supplier', async () => {
  const onError = vi.fn();
  const f = await fixture({ onError, sendResult: (_id, _peer, type) => type !== 'reploid:custody-delivered' }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(f.receipts[0].completed[0].sizeBytes).toBe(f.bytes.length);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('confirmation could not be queued') }));
    expect(b.getState()).toMatchObject({ servedTransfers: 0, servedBytes: 0 });
  } finally { f.close(); }
});

it('retains cumulative supply accounting across acquisitions and fails closed after shutdown', async () => {
  const f = await fixture(), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    await a.acquire(f.file, { signal: new AbortController().signal });
    expect(b.getState().suppliedBytes).toBe(5);
    a.close(); await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('closed');
  } finally { f.close(); }
});

it('offers and transfers a signed catalog file named by a relative path, as full-model seeding does', async () => {
  // Run 7: full-model seeding offers every catalog file, and signed catalogs name program files
  // under artifacts/...; the flat-name rule rejected the whole inventory ("Invalid file inventory").
  const f = await fixture(), [a, b] = f.owners, nested = { ...f.file, path: 'artifacts/program/host/text-generation.js', role: 'host-source' };
  try {
    b.offer([f.file, nested]); await vi.waitFor(() => expect(a.has(nested)).toBe(true));
    expect(await a.acquire(nested, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(a.has({ ...nested, path: 'artifacts/program/host/other.js' })).toBe(false);
  } finally { f.close(); }
});

it('ignores malformed inventories and rejects invalid descriptors before allocating a transfer', async () => {
  const f = await fixture(), [a, b] = f.owners;
  try {
    for (const artifact of [null, {}, { ...f.file, path: '../shard.bin' }, { ...f.file, path: '/abs/shard.bin' }, { ...f.file, path: 'a//shard.bin' },
      { ...f.file, path: 'a/./shard.bin' }, { ...f.file, path: 'a/../shard.bin' }, { ...f.file, path: 'artifacts/' }, { ...f.file, sizeBytes: -1 }]) {
      f.stores[0].get('reploid:custody-offer')('1', { artifacts: [artifact] });
      expect(a.has(f.file)).toBe(false);
      expect(() => b.offer([artifact])).toThrow('Invalid file inventory');
      await expect(a.acquire(artifact, { signal: new AbortController().signal })).rejects.toThrow('Invalid file acquisition');
    }
    expect(f.reads).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it('stop while artifact verification is pending does not publish a late custody grant', async () => {
  const f = await fixture(), [a, b] = f.owners;
  let finish; f.reads.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const acquisition = a.acquire(f.file, { signal: new AbortController().signal });
    const failure = expect(acquisition).rejects.toThrow('stopped');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    let settled = false;
    const stopping = b.stopSupply().then(() => { settled = true; });
    await Promise.resolve(); expect(settled).toBe(false);
    finish(f.bytes); await stopping; await failure;
    expect(f.receipts).toEqual([]); expect(b.getState().sharing).toBe(false);
  } finally { f.close(); }
});

it('replaces an approved inventory without advertising a false withdrawal', async () => {
  const observed = [], sharing = [];
  let capture = false;
  const f = await fixture({ onChange: index => {
    if (!capture) return;
    if (index === 0) observed.push(f.owners[0].has(f.file));
    if (index === 1) sharing.push(f.owners[1].getState().sharing);
  } });
  const [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    capture = true;
    b.offer([f.file]);
    await vi.waitFor(() => expect(observed.length).toBeGreaterThan(0));
    expect(observed.every(Boolean)).toBe(true);
    expect(sharing.every(Boolean)).toBe(true);
    capture = false;
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    b.offer([]); await vi.waitFor(() => expect(a.has(f.file)).toBe(false));
    await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('No authorized peer');
  } finally { f.close(); }
});

it('replacing an inventory revokes a pending grant even when the file remains offered', async () => {
  const f = await fixture(), [a, b] = f.owners;
  let finish; f.reads.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const acquisition = a.acquire(f.file, { signal: new AbortController().signal });
    const failure = expect(acquisition).rejects.toThrow('stopped');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    b.offer([f.file]); finish(f.bytes); await failure;
    expect(f.receipts).toEqual([]);
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
  } finally { f.close(); }
});

it('resumes an interrupted acquisition from verified checkpoints under a fresh grant', async () => {
  const controller = new AbortController();
  const f = await fixture({ afterCheckpoint: () => controller.abort(new Error('interrupted')) });
  const [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    await expect(a.acquire(f.file, { signal: controller.signal })).rejects.toThrow();
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(f.receipts[0].failure).toBeTruthy();
    expect(f.receipts[1]).toMatchObject({ cacheBytes: 2, receivedBytes: 3, source: 'cache-and-peer' });
    expect(f.receipts[0].transferId).not.toBe(f.receipts[1].transferId);
    await vi.waitFor(() => expect(b.getState()).toMatchObject({ servedTransfers: 1, servedBytes: 3 }));
  } finally { f.close(); }
});

it('coalesces auxiliary channel creation for simultaneous transfers in both directions', async () => {
  const f = await fixture(), [a, b] = f.owners;
  try {
    a.offer([f.file]); b.offer([f.file]);
    await vi.waitFor(() => { expect(a.has(f.file)).toBe(true); expect(b.has(f.file)).toBe(true); });
    const results = await Promise.all([a, b].map(owner => owner.acquire(f.file, { signal: new AbortController().signal })));
    expect(results).toEqual([f.bytes, f.bytes]);
  } finally { f.close(); }
});

it('opens a new channel after the supplier closes its end', async () => {
  const f = await fixture({ commitArtifact: async () => {} }), [a, b] = f.owners;
  const acquire = () => a.acquire(f.file, { signal: new AbortController().signal });
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    expect(await acquire()).toEqual(f.bytes);
    f.opened[0][1].close();
    await vi.waitFor(() => expect(f.opened[0][0].readyState).toBe('closed'));
    expect(await acquire()).toEqual(f.bytes);
    expect(f.opened).toHaveLength(2);
    expect(f.receipts.map(receipt => receipt.receivedBytes)).toEqual([5, 5]);
  } finally { f.close(); }
});

/** Channel pairs whose close events come late, as a real channel's do; the other side's comes `lagMs` after. */
function slowlyClosingChannels(closeMs, lagMs, closedFirst) {
  const pair = channels(), gone = side => {
    if (pair[side].readyState === 'closed') return;
    pair[side].readyState = 'closed'; pair[side].dispatchEvent(new Event('close'));
  };
  pair.forEach((channel, side) => {
    channel.close = () => {
      if (channel.readyState !== 'open') return;
      if (pair[1 - side].readyState === 'open') closedFirst.push(side);
      channel.readyState = 'closing';
      setTimeout(() => { if (pair[1 - side].readyState === 'open') pair[1 - side].readyState = 'closing'; gone(side); }, closeMs);
      setTimeout(() => gone(1 - side), closeMs + lagMs);
    };
  });
  return pair;
}

// Peer 0 opens every channel. Requests for single bytes cost the requester more than the supplier; full frames, as of a
// model, the reverse. When a full frame no longer fits, many short error messages still do.
it.each([0, 1].flatMap(requester => ['requester', 'supplier'].flatMap(first => [[0, 0], [5, 0], [5, 40], [60, 5]]
  .map(([closeMs, lagMs]) => ({ requester, first, closeMs, lagMs })))))(
  'goes on over a new channel each time one has carried its byte limit: $first at the limit, peer $requester asks, closes after $closeMs and $lagMs ms',
  async ({ requester, first, closeMs, lagMs }) => {
    const supplierFirst = first === 'supplier', size = supplierFirst ? 65536 : 5, closedFirst = [];
    const f = await fixture({ maxSupplyBytes: 1e7, inventory: { maxArtifactBytes: 65536 },
      channelLimits: supplierFirst ? { maxFrameBytes: 16384, maxControlBytes: 32768, maxChunkBytes: 32768, maxBufferedBytes: 1048576, maxTransferBytes: 292000 }
        : { maxChunkBytes: 1, maxTransferBytes: 9000 },
      openChannels: () => slowlyClosingChannels(closeMs, lagMs, closedFirst) });
    const asks = f.owners[requester], supplies = f.owners[1 - requester];
    try {
      const contents = new Map(), files = [];
      for (let i = 0; i < 24; i++) {
        const bytes = Uint8Array.from({ length: size }, (_, at) => at < 32768 ? i : 100 + i), path = `shard-${i}.bin`;
        contents.set(path, bytes);
        files.push({ ...f.file, path, sizeBytes: size, hash: (await sha256Hex(bytes)).slice(7) });
      }
      f.reads.mockImplementation(async wanted => contents.get(wanted.path).slice());
      supplies.offer(files); await vi.waitFor(() => expect(files.every(file => asks.has(file))).toBe(true));
      for (const file of files) expect(await asks.acquire(file, { signal: new AbortController().signal })).toEqual(contents.get(file.path));
      expect(f.opened.length).toBeGreaterThan(3);
      expect(new Set(closedFirst)).toEqual(new Set([supplierFirst ? 1 - requester : requester]));
    } finally { await f.close(); }
  });

it('places overlapping pieces on two eligible suppliers and releases the choice after cancellation', async () => {
  const f = await fixture({ count: 3 });
  const [requester, first, second] = f.owners;
  const held = Promise.withResolvers(), entered = Promise.withResolvers();
  const controller = new AbortController();
  const other = { ...f.file, path: 'other.bin' };
  try {
    first.offer([f.file, other]); second.offer([f.file, other]);
    await vi.waitFor(() => expect(requester.getState().peers).toHaveLength(2));
    f.reads.mockImplementation(async (_, controls, supplier) => {
      if (supplier === 1) { entered.resolve(); await held.promise; }
      return f.bytes.slice();
    });
    const pending = requester.acquire(f.file, { signal: controller.signal });
    const cancelled = expect(pending).rejects.toThrow();
    await entered.promise;
    const owners = [];
    expect(await requester.acquire(other, { signal: AbortSignal.timeout(1000), onSupplier: id => owners.push(id) })).toEqual(f.bytes);
    expect(owners).toEqual(['2']);
    controller.abort(); await cancelled; held.resolve();
    await requester.acquire(f.file, { signal: AbortSignal.timeout(1000), onSupplier: id => owners.push(id) });
    expect(owners).toEqual(['2', '1']);
  } finally { controller.abort(); held.resolve(); await f.close(); }
});

it('recovers from supplier failure through another authorized supplier without an origin', async () => {
  const f = await fixture({ count: 3 }), [a, b, c] = f.owners;
  try {
    f.reads.mockImplementation(async (_file, _controls, supplier) => {
      if (supplier === 1) throw new Error('Supplier disappeared');
      return f.bytes.slice();
    });
    b.offer([f.file]); c.offer([f.file]);
    await vi.waitFor(() => expect(a.getState().peers).toHaveLength(2));
    expect(await a.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(f.reads.mock.calls.map(call => call[2])).toEqual([1, 2]);
    expect(a.getState().pending).toBe(0);
    expect(f.receipts).toHaveLength(1);
  } finally { f.close(); }
});

it('does not exceed acquisition slots while streams are active or dispatch a fallback after cancellation', async () => {
  const f = await fixture({ count: 3 }), [a, b, c] = f.owners;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  try {
    f.reads.mockImplementation(async () => { await held; return f.bytes.slice(); });
    b.offer([f.file]); c.offer([f.file]);
    await vi.waitFor(() => expect(a.getState().peers).toHaveLength(2));
    const controller = new AbortController();
    const first = a.acquire(f.file, { signal: controller.signal });
    const second = a.acquire(f.file, { signal: controller.signal });
    const settled = Promise.allSettled([first, second]);
    await vi.waitFor(() => expect(f.reads).toHaveBeenCalledTimes(2));
    await expect(a.acquire(f.file, { signal: controller.signal })).rejects.toThrow('limit');
    controller.abort(new Error('Stop this acquisition'));
    expect((await settled).every(result => result.status === 'rejected')).toBe(true);
    expect(f.reads.mock.calls.map(call => call[2]).sort()).toEqual([1, 2]);
    expect(a.getState().pending).toBe(0);
  } finally { release(); f.close(); }
});

it('retries the supplier when a refused channel frees up capacity', async () => {
  const f = await fixture({ count: 3, maxPeers: 1 });
  const [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const [busy] = channels();
    f.callbacks[0]('2', busy);
    // The first local channel is refused at capacity. Free the slot when its peer sees the close.
    const accept = f.callbacks[1];
    f.callbacks[1] = (peer, channel) => {
      channel.addEventListener('close', () => busy.close(), { once: true });
      accept(peer, channel);
    };
    expect(await a.acquire(f.file, { signal: AbortSignal.timeout(2000) })).toEqual(f.bytes);
    expect(f.opened).toHaveLength(2);
    expect(f.opened[0][0].readyState).toBe('closed');
  } finally { f.close(); }
});

it.each(['close', 'stopSupply'])('withholds a grant if %s runs during authorization hashing', async stop => {
  const hashing = Promise.withResolvers(), resume = Promise.withResolvers();
  const grants = [];
  const f = await fixture({
    async hash(value) {
      if (value.schema === 'reploid.pool.pack-custody-authorization/v2') {
        hashing.resolve(); await resume.promise;
      }
      return hashDopplerEvidence(value);
    },
    sendResult: (_, peer, type, payload) => {
      if (type === 'reploid:custody-response' && payload.authorization) grants.push(payload);
      return true;
    }
  });
  const [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const acquisition = Promise.allSettled([a.acquire(f.file, { signal: AbortSignal.timeout(2000) })]);
    await hashing.promise;
    const stopping = b[stop]();
    if (stop === 'stopSupply') b.offer([f.file]);
    resume.resolve();
    await stopping;
    await a.close(); await acquisition;
    expect(grants).toEqual([]);
    expect(f.deliveries).toEqual([]);
    expect(b.getState().activeSupply).toBe(0);
  } finally { resume.resolve(); f.close(); }
});

it.each([false, true])('withholds a grant if the file is withdrawn by partial inventory replacement during readArtifact (reoffered=%s)', async reoffer => {
  const reading = Promise.withResolvers(), resume = Promise.withResolvers();
  const grants = [];
  const f = await fixture({
    sendResult: (_, peer, type, payload) => {
      if (type === 'reploid:custody-response' && payload.authorization) grants.push(payload);
      return true;
    }
  });
  const [a, b] = f.owners;
  const other = { ...f.file, path: 'other.bin', hash: 'b'.repeat(64) };
  f.reads.mockImplementationOnce(async () => {
    reading.resolve(); await resume.promise; return f.bytes.slice();
  });
  try {
    b.offer([f.file, other]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const acquisition = Promise.allSettled([a.acquire(f.file, { signal: AbortSignal.timeout(2000) })]);
    await reading.promise;
    b.offer([other], { revoke: false });
    if (reoffer) b.offer([f.file, other], { revoke: false });
    resume.resolve();
    const [result] = await acquisition;
    expect(result.status).toBe('rejected');
    expect(grants).toEqual([]);
    expect(f.deliveries).toEqual([]);
    expect(b.getState().activeSupply).toBe(0);
  } finally { resume.resolve(); f.close(); }
});

it('bounds inventory retention independently of connected peer count', async () => {
  const f = await fixture({ count: 3, maxPeers: 1 });
  try {
    f.owners[1].offer([f.file]); f.owners[2].offer([f.file]);
    await vi.waitFor(() => expect(f.owners[0].getState().peers).toHaveLength(1));
    expect(f.owners[0].has(f.file)).toBe(true);
    expect(f.reads).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it('releases staging bytes after verified persistence and never retries a local storage failure on another supplier', async () => {
  const commitArtifact = vi.fn(async () => {});
  const f = await fixture({ count: 3, commitArtifact }), [a, b, c] = f.owners;
  try {
    b.offer([f.file]); c.offer([f.file]);
    await vi.waitFor(() => expect(a.getState().peers).toHaveLength(2));
    await a.acquire(f.file, { signal: new AbortController().signal });
    await a.acquire(f.file, { signal: new AbortController().signal });
    expect(f.receipts.map(receipt => receipt.cacheBytes)).toEqual([0, 0]);
    expect(commitArtifact).toHaveBeenCalledTimes(2);
    commitArtifact.mockRejectedValueOnce(new Error('Quota exceeded'));
    f.reads.mockClear();
    await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('Verified file could not be retained');
    expect(f.reads).toHaveBeenCalledOnce();
  } finally { f.close(); }
});

it('persists the supply reservation before reading bytes or issuing a grant', async () => {
  const reserve = vi.fn(async () => { throw new Error('Durable budget unavailable'); });
  const f = await fixture({ supplyBudgets: [null, { getState: () => ({ reservedBytes: 0, maxBytes: 100 }), reserve }] });
  try {
    f.owners[1].offer([f.file]); await vi.waitFor(() => expect(f.owners[0].has(f.file)).toBe(true));
    await expect(f.owners[0].acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('Durable budget unavailable');
    expect(reserve).toHaveBeenCalledWith(5); expect(f.reads).not.toHaveBeenCalled();
  } finally { await Promise.all(f.owners.map(owner => owner.close())); }
});


it.each(['false', 'throw'])('settles a supplier whose authorization response send returns %s', async mode => {
  let rejectOffer = true;
  const suppliers = [];
  const f = await fixture({
    sendResult: (_, peer, type, payload) => {
      if (rejectOffer && type === 'reploid:custody-response' && payload.authorization) {
        if (mode === 'throw') throw new Error('offer send threw');
        return false;
      }
      return true;
    },
    onSupplier: supplier => { vi.spyOn(supplier, 'close'); suppliers.push(supplier); }
  });
  const [a,b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    // More rejections than the simultaneous-transfer ceiling must leave no ghost owners.
    for (let i=0;i<3;i++) {
      await expect(a.acquire(f.file,{signal:new AbortController().signal})).rejects.toThrow(mode === 'throw' ? 'offer send threw' : 'File offer response could not be queued');
      expect(suppliers[i].close).toHaveBeenCalledOnce();
    }
    expect(b.getState().suppliedBytes).toBe(15); // A failed send cannot renew consent.
    rejectOffer = false;
    expect(await a.acquire(f.file,{signal:new AbortController().signal})).toEqual(f.bytes);
    expect(b.getState().suppliedBytes).toBe(20);
  } finally {await f.close();}
});

it('reserves acquisition chunks before transfer and charges no verified checkpoint hits', async () => {
  let reserved = 0, transferred = 0;
  const f = await fixture({ onSupplier: supplier => {
    const serve = supplier.serve.bind(supplier);
    vi.spyOn(supplier, 'serve').mockImplementation(async request => {
      expect(reserved).toBeGreaterThanOrEqual(transferred + request.sizeBytes);
      transferred += request.sizeBytes; return serve(request);
    });
  } });
  const [a, b] = f.owners;
  const reserveDownload = vi.fn(async bytes => { reserved += bytes; });
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    expect(await a.acquire(f.file, { signal: new AbortController().signal, reserveDownload })).toEqual(f.bytes);
    expect(reserved).toBe(5); expect(transferred).toBe(5);
    expect(await a.acquire(f.file, { signal: new AbortController().signal, reserveDownload })).toEqual(f.bytes);
    expect(reserved).toBe(5); expect(reserveDownload).toHaveBeenCalledTimes(3);
  } finally { await f.close(); }
});

it('failed acquisition reservations block payloads and retain their original accounting error', async () => {
  const serve = vi.fn();
  const f = await fixture({ count: 3, onSupplier: supplier => {
    const original = supplier.serve.bind(supplier);
    vi.spyOn(supplier, 'serve').mockImplementation(request => { serve(); return original(request); });
  } });
  try {
    for (const owner of f.owners.slice(1)) owner.offer([f.file]);
    const a = f.owners[0]; await vi.waitFor(() => expect(a.getState().peers).toHaveLength(2));
    const denied = Object.assign(new Error('Download allowance exhausted'), { code: 'CUSTODY_BUDGET_LIMIT' });
    await expect(a.acquire(f.file, { signal: new AbortController().signal, reserveDownload: async () => { throw denied; } })).rejects.toBe(denied);
    expect(serve).not.toHaveBeenCalled(); expect(f.reads).toHaveBeenCalledOnce();
  } finally { await f.close(); }
});


it('settling local supply does not wait for unrelated acquisition', async () => {
  const f=await fixture(), [a,b]=f.owners;
  let finish;f.reads.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  try {
    b.offer([f.file]);await vi.waitFor(()=>expect(a.has(f.file)).toBe(true));
    const acquisition=a.acquire(f.file,{signal:new AbortController().signal});
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    await a.stopSupply();expect(a.getState().pending).toBe(1);
    finish(f.bytes);expect(await acquisition).toEqual(f.bytes);
  } finally {await f.close();}
});

it('retains failed chunk reservations when retrying another authorized supplier', async () => {
  let reserved=0;
  const f=await fixture({count:3,onSupplier:(supplier,index)=>{
    if(index===1)vi.spyOn(supplier,'serve').mockRejectedValue(new Error('Failed payload attempt'));
  }});
  const [a,b,c]=f.owners;
  try {
    b.offer([f.file]);c.offer([f.file]);await vi.waitFor(()=>expect(a.getState().peers).toHaveLength(2));
    expect(await a.acquire(f.file,{signal:new AbortController().signal,reserveDownload:async bytes=>{reserved+=bytes;}})).toEqual(f.bytes);
    expect(reserved).toBeGreaterThan(5);expect(f.receipts.some(r=>r.failure)).toBe(true);
  } finally {await f.close();}
});

// A supplier whose first answer for one chunk never arrives, as during a network stall.
const stallOnce = (chunkIndex, onStall = () => {}) => {
  let stalled = false;
  return supplier => {
    const serve = supplier.serve.bind(supplier);
    vi.spyOn(supplier, 'serve').mockImplementation(request => {
      if (request.chunkIndex !== chunkIndex || stalled) return serve(request);
      stalled = true; onStall(); return new Promise(() => {});
    });
  };
};

it('asks a stalled supplier again under a fresh grant and resumes from verified checkpoints', async () => {
  let reserved = 0;
  const f = await fixture({ timeoutMs: 200, onSupplier: stallOnce(2) }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    expect(await a.acquire(f.file, { signal: new AbortController().signal, reserveDownload: async bytes => { reserved += bytes; } })).toEqual(f.bytes);
    expect(f.requests).toHaveLength(2);
    expect(f.receipts).toHaveLength(2);
    expect(f.receipts[0].failure).toBe('Pack custody: no authorized supplier completed shard.bin chunk 2');
    expect(f.receipts[0].attempts.find(item => item.chunkIndex === 2).error).toBe('Pack custody: supplier timeout');
    expect(f.receipts[1]).toMatchObject({ cacheBytes: 4, receivedBytes: 1, source: 'cache-and-peer' });
    expect(f.receipts[0].transferId).not.toBe(f.receipts[1].transferId);
    // The stalled chunk stays charged; verified checkpoint hits are not charged again.
    expect(reserved).toBe(6);
  } finally { f.close(); }
});

it.each([0, 1])('goes on over a new channel when one stays open but delivers nothing more, peer %d asks', async requester => {
  let sent = 0;
  // The first channel drops everything after a while, in both directions, and reports nothing.
  const deafen = () => {
    const pair = channels();
    if (f.opened.length === 0) for (const channel of pair) { const send = channel.send; channel.send = function (data) { if (++sent <= 7) send.call(this, data); }; }
    return pair;
  };
  const f = await fixture({ channelLimits: { timeoutMs: 200 }, openChannels: () => deafen() }), asks = f.owners[requester], supplies = f.owners[1 - requester];
  try {
    supplies.offer([f.file]); await vi.waitFor(() => expect(asks.has(f.file)).toBe(true));
    expect(await asks.acquire(f.file, { signal: new AbortController().signal })).toEqual(f.bytes);
    expect(sent).toBeGreaterThan(7); expect(f.opened).toHaveLength(2); expect(f.requests).toHaveLength(2);
    expect(f.receipts.at(-1).cacheBytes).toBeGreaterThan(0);
  } finally { await f.close(); }
});

it('waits for a disconnected supplier to offer the file again before asking it under a fresh grant', async () => {
  const down = new Set();
  const f = await fixture({ down, onSupplier: stallOnce(2, () => down.add('1')) }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const acquisition = a.acquire(f.file, { signal: new AbortController().signal });
    await vi.waitFor(() => expect(f.receipts).toHaveLength(1), { timeout: 2000 });
    expect(a.has(f.file)).toBe(false);
    down.delete('1'); b.announce();
    expect(await acquisition).toEqual(f.bytes);
    expect(f.requests).toHaveLength(2);
    expect(f.receipts[1]).toMatchObject({ cacheBytes: 4, receivedBytes: 1 });
  } finally { f.close(); }
});

it('gives the places of computers that left in the middle of a transfer to the next one', async () => {
  const down = new Set(), timers = new Map(), ended = []; let stall = false;
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((run, ms, ...rest) => { const timer = set(run, ms, ...rest); if (ms > 50000) timers.set(timer, ms); return timer; });
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(timer => { timers.delete(timer); clear(timer); });
  // Nothing reaches or leaves a computer that is down, its release neither.
  const f = await fixture({ count: 4, down, inventory: { grantMs: 60000 }, sendResult: (from, to) => !down.has(String(from)) && !down.has(to), onSupplier: supplier => {
    if (!stall) return;
    vi.spyOn(supplier, 'serve').mockImplementation(() => new Promise(() => {}));
    ended.push(vi.spyOn(supplier, 'close'));
  } }), supplier = f.owners[3], [first, second, next] = f.owners, stop = new AbortController();
  const ask = owner => owner.acquire(f.file, { signal: stop.signal });
  try {
    supplier.offer([f.file]);
    await vi.waitFor(() => { for (const owner of [first, second, next]) expect(owner.has(f.file)).toBe(true); });
    expect(await ask(next)).toEqual(f.bytes);
    stall = true; const left = [ask(first), ask(second)]; for (const asked of left) asked.catch(() => {});
    await vi.waitFor(() => { expect(ended).toHaveLength(2); expect(supplier.getState().activeSupply).toBe(2); });
    expect(supplier.getState().suppliedBytes).toBe(15);
    // Both places belong to connected computers.
    await expect(ask(next)).rejects.toThrow('File contribution unavailable');
    stall = false; down.add('0'); down.add('1');
    expect(ended.every(close => close.mock.calls.length === 0)).toBe(true);
    // The request itself frees the places: nobody has read the state since the two left.
    expect(await ask(next)).toEqual(f.bytes);
    await vi.waitFor(() => expect(supplier.getState().activeSupply).toBe(0));
    expect(ended.map(close => close.mock.calls.length)).toEqual([1, 1]);
    expect(timers.size).toBe(0);
    expect(supplier.getState().suppliedBytes).toBe(20);
    stop.abort(); await Promise.allSettled(left);
  } finally { await f.close(); vi.restoreAllMocks(); }
});

it('keeps the places of a connected computer when only its file channel closes, and frees them when it leaves', async () => {
  const down = new Set(), grants = [];
  const f = await fixture({ down, supplierGrant: grant => grants.push(grant.transferId), sendResult: (from, to, type, payload) => !payload?.release, onSupplier: stallOnce(2) }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const acquisition = a.acquire(f.file, { signal: new AbortController().signal });
    await vi.waitFor(() => expect(b.getState().activeSupply).toBe(1));
    f.stores[1].get('reploid:custody-request')('another', { release: grants[0] });
    expect(b.getState().activeSupply).toBe(1);
    f.opened[0][1].close();
    expect(await acquisition).toEqual(f.bytes);
    expect(f.requests).toHaveLength(2); expect(f.opened).toHaveLength(2);
    expect(b.getState().activeSupply).toBe(2);
    down.add('0');
    expect(b.getState().activeSupply).toBe(0);
  } finally { f.close(); }
});

it('does not ask a supplier again after it delivered invalid bytes', async () => {
  const f = await fixture({ onSupplier: supplier => {
    const serve = supplier.serve.bind(supplier);
    vi.spyOn(supplier, 'serve').mockImplementation(async request => {
      const response = await serve(request);
      return { ...response, bytes: response.bytes.map(value => value ^ 1) };
    });
  } }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    await expect(a.acquire(f.file, { signal: new AbortController().signal })).rejects.toThrow('no authorized supplier completed shard.bin');
    expect(f.requests).toHaveLength(1);
    expect(f.receipts).toHaveLength(1);
    expect(f.receipts[0].attempts.some(item => item.error === 'Pack custody: chunk integrity mismatch')).toBe(true);
  } finally { f.close(); }
});

it('stops after the configured number of grants when a supplier never answers', async () => {
  const f = await fixture({ timeoutMs: 100, onSupplier: supplier => {
    vi.spyOn(supplier, 'serve').mockImplementation(() => new Promise(() => {}));
  } }), [a, b] = f.owners;
  try {
    b.offer([f.file]); await vi.waitFor(() => expect(a.has(f.file)).toBe(true));
    const error = await a.acquire(f.file, { signal: new AbortController().signal }).catch(cause => cause);
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors).toHaveLength(4);
    expect(error.errors.every(cause => cause.code === 'CUSTODY_SUPPLIER_UNAVAILABLE')).toBe(true);
    expect(f.requests).toHaveLength(4);
    expect(a.getState().pending).toBe(0);
  } finally { f.close(); }
});

describe('identity certificates beside custody grants', () => {
  const certifierFor = identities => i => identities[i] ? ({ custodyPeerId, custodyPublicKey }) => {
    const certifier = createCustodyKeyCertifier({ identity: identities[i] });
    return () => certifier.certify({ custodyPeerId, custodyPublicKey });
  } : null;
  const transfer = async f => {
    const [requester, supplier] = f.owners;
    supplier.offer([f.file]); await vi.waitFor(() => expect(requester.has(f.file)).toBe(true));
    await requester.acquire(f.file, { signal: new AbortController().signal });
    return { requesterRecord: f.deliveries.find(row => row.owner === 0), supplierRecord: f.deliveries.find(row => row.owner === 1) };
  };

  it('carries each party\'s certificate to the other and records transfer evidence on both sides', async () => {
    const identities = [await createSigningIdentity({ algorithm: 'ECDSA' }), await createSigningIdentity({ algorithm: 'Ed25519' })];
    const f = await fixture({ certify: certifierFor(identities) });
    try {
      const { requesterRecord, supplierRecord } = await transfer(f);
      const { requester, supplier } = requesterRecord.certificates;
      expect(requester).toMatchObject({ participantId: identities[0].peerId, custodyPeerId: '0' });
      expect(supplier).toMatchObject({ participantId: identities[1].peerId, custodyPeerId: '1' });
      // Each certificate is signed by its participant identity over the custody key the grant names.
      for (const [index, certificate] of [requester, supplier].entries()) {
        expect(await checkCustodyKeyCertificate(certificate, { publicJwk: identities[index].publicJwk, atMs: Date.now(),
          maxLifetimeMs: CUSTODY_CERTIFICATE_LIFETIME_MS, maxClockSkewMs: 0 })).toEqual([]);
      }
      expect(requester.custodyPublicKey).toBe(requesterRecord.authorization.requester.publicKey);
      expect(supplier.custodyPublicKey).toBe(requesterRecord.authorization.suppliers[0].publicKey);
      expect(requesterRecord).toMatchObject({ role: 'requester', peerId: '1', transferId: requesterRecord.authorization.transferId,
        receipt: { schema: 'reploid.pool.pack-custody-receipt/v1', transferId: requesterRecord.authorization.transferId } });
      expect(requesterRecord.index.artifactSetIdentity).toBe(requesterRecord.authorization.artifactSet.identity);
      // The supplier holds the same grant and the requester's certificate; certificates stay outside the grant.
      expect(supplierRecord).toMatchObject({ role: 'supplier', peerId: '0', receipt: null, certificates: { requester, supplier } });
      expect(supplierRecord.authorization).toEqual(requesterRecord.authorization);
      expect(JSON.stringify(requesterRecord.authorization)).not.toContain('certificate');
      expect(f.requests.at(-1).requesterCertificate).toEqual(requester);
      // The certified requester attests its exact completed receipt with the custody key the grant names.
      const { signature, ...attested } = requesterRecord.attestation;
      expect(attested).toEqual({ schema: DELIVERY_ATTESTATION_SCHEMA, authorizationHash: requesterRecord.receipt.authorizationHash,
        transferId: requesterRecord.transferId, receiptDigest: await hashDopplerEvidence(requesterRecord.receipt),
        completed: requesterRecord.receipt.completed, attestedAt: expect.any(String) });
      expect(requesterRecord.receipt.completed).toEqual([expect.objectContaining({ artifactId: f.file.path })]);
      expect(await verifyCanonicalSignature(attested, requesterRecord.authorization.requester.publicKey, signature,
        { domain: DELIVERY_ATTESTATION_SCHEMA })).toBe(true);
      expect(supplierRecord.attestation).toBeNull();
    } finally { f.close(); }
  });

  it('records the transfer\'s roles and each announced inventory as a weight-supply offer', async () => {
    const identities = [await createSigningIdentity({ algorithm: 'Ed25519' }), await createSigningIdentity({ algorithm: 'Ed25519' })];
    const f = await fixture({ certify: certifierFor(identities), prefix: 'peer-' });
    try {
      const { requesterRecord, supplierRecord } = await transfer(f);
      expect(f.owners[0].getState().offers).toEqual([weightSupplyOfferFromInventory([f.file], { connectionId: 'peer-1' })]);
      // Each side names its own certified computer; the other party's certificate is not verified here, so it names none.
      expect(requesterRecord.roles).toEqual(operationRoles({ operation: 'weight-transfer', operationId: requesterRecord.transferId,
        consumer: { computerId: identities[0].peerId, participantId: identities[0].peerId, connectionId: 'peer-0' }, provider: { connectionId: 'peer-1' } }));
      expect(supplierRecord.roles).toEqual(operationRoles({ operation: 'weight-transfer', operationId: supplierRecord.transferId,
        consumer: { connectionId: 'peer-0' }, provider: { computerId: identities[1].peerId, participantId: identities[1].peerId, connectionId: 'peer-1' } }));
      f.owners[1].stopSupply();
      await vi.waitFor(() => expect(f.owners[0].getState().offers).toEqual([]));
    } finally { f.close(); }
  });

  it('interoperates with uncertified peers and drops certificates not bound to the grant key', async () => {
    const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
    const f = await fixture({ certify: certifierFor([null, identity]) });
    try {
      const { requesterRecord, supplierRecord } = await transfer(f);
      expect(requesterRecord.certificates).toMatchObject({ requester: null, supplier: { participantId: identity.peerId } });
      expect(supplierRecord.certificates.requester).toBeNull();
      // An uncertified requester's key names no one, so it attests nothing.
      expect(requesterRecord.attestation).toBeNull();
      expect(f.requests.at(-1)).not.toHaveProperty('requesterCertificate');
    } finally { f.close(); }

    // A certificate naming another custody key is neither sent by its host nor kept by a peer.
    const foreign = await createSigningKeyPair();
    const other = await createSigningIdentity({ algorithm: 'Ed25519' });
    const misbound = await createSigningIdentity({ algorithm: 'Ed25519' });
    const forged = await createCustodyKeyCertifier({ identity: misbound })
      .certify({ custodyPeerId: '0', custodyPublicKey: await exportPublicKey(foreign.publicKey) });
    const g = await fixture({
      certify: i => i === 1 ? ({ custodyPeerId, custodyPublicKey }) => {
        const certifier = createCustodyKeyCertifier({ identity: other });
        return () => certifier.certify({ custodyPeerId, custodyPublicKey: custodyPeerId === '1' ? 'not-this-key' : custodyPublicKey });
      } : null,
      sendResult: (from, peer, type, payload) => {
        if (type === 'reploid:custody-request' && payload.artifact) payload.requesterCertificate = forged;
        return true;
      }
    });
    try {
      const { requesterRecord, supplierRecord } = await transfer(g);
      expect(requesterRecord.certificates).toEqual({ requester: null, supplier: null });
      expect(supplierRecord.certificates).toEqual({ requester: null, supplier: null });
    } finally { g.close(); }
  });
});

describe('paged file inventory', () => {
  const filler = n => Array.from({ length: n }, (_, i) => ({ path: `piece-${i}.bin`, role: 'model-weights',
    hashAlgorithm: 'sha256', hash: i.toString(16).padStart(64, '0'), sizeBytes: 5 }));

  it('makes every entry of an inventory larger than one page discoverable and fetchable', async () => {
    const offers = [];
    const f = await fixture({ inventory: { maxInventoryFiles: 4, maxInventoryPages: 3 },
      sendResult: (from, _, type, payload) => { if (from === 1 && type === 'reploid:custody-offer') offers.push(payload); return true; } });
    const [a, b] = f.owners, inventory = [...filler(9), f.file];
    try {
      b.offer(inventory);
      await vi.waitFor(() => expect(inventory.every(file => a.has(file))).toBe(true));
      expect(a.getState().offers[0].scope.files).toHaveLength(10);
      // Each message stays within the per-message bound; only the first carries the legacy `artifacts` member.
      const sent = offers.slice(-3);
      expect(sent.map(payload => (payload.artifacts ?? payload.files).length)).toEqual([4, 4, 2]);
      expect(sent.filter(payload => 'artifacts' in payload)).toHaveLength(1);
      // The last entry arrives on the third page and is fetched from that supplier.
      expect(Array.from(await a.acquire(f.file, { signal: new AbortController().signal }))).toEqual(Array.from(f.bytes));
      // A replacement inventory starts over at its first page.
      b.offer([f.file]);
      await vi.waitFor(() => expect(a.has(inventory[0])).toBe(false));
      expect(a.has(f.file)).toBe(true);
      expect(() => b.offer(filler(13))).toThrow('Invalid file inventory');
    } finally { await f.close(); }
  });

  it('keeps the first page for a consumer that predates paging, and still parses a legacy single offer', async () => {
    const f = await fixture({ inventory: { maxInventoryFiles: 4 } }), [legacy] = f.owners;
    const handler = f.stores[0].get('reploid:custody-offer'), [first, second] = [filler(4), [...filler(5).slice(4), f.file]];
    try {
      // What a paging supplier sends: a legacy-shaped first page, then a continuation without `artifacts`.
      handler('1', { artifacts: first, inventory: { epoch: 1, pages: 2 } });
      handler('1', { inventory: { epoch: 1, page: 1, pages: 2 }, files: second });
      expect(first.every(file => legacy.has(file))).toBe(true);
      expect(legacy.has(f.file)).toBe(false);
      expect(legacy.getState().offers[0].scope.files).toHaveLength(4);
      // An old supplier's plain offer replaces it.
      handler('1', { artifacts: [f.file] });
      expect(legacy.has(f.file) && !legacy.has(first[0])).toBe(true);
    } finally { await f.close(); }
  });

  it('ignores continuation pages from another epoch or out of order', async () => {
    const f = await fixture({ inventory: { maxInventoryFiles: 2, maxInventoryPages: 3 } }), [a] = f.owners;
    const handler = f.stores[0].get('reploid:custody-offer'), files = filler(6);
    try {
      handler('1', { artifacts: files.slice(0, 2), inventory: { epoch: 7, pages: 3 } });
      handler('1', { inventory: { epoch: 6, page: 1, pages: 3 }, files: files.slice(2, 4) });
      handler('1', { inventory: { epoch: 7, page: 2, pages: 3 }, files: files.slice(4) });
      expect(files.filter(file => a.has(file))).toHaveLength(2);
      handler('1', { inventory: { epoch: 7, page: 1, pages: 3 }, files: files.slice(2, 4) });
      handler('1', { inventory: { epoch: 7, page: 2, pages: 3 }, files: files.slice(4) });
      expect(files.every(file => a.has(file))).toBe(true);
    } finally { await f.close(); }
  });

  // The list peer 1 offers, as this side has it now.
  const listed = owner => owner.getState().offers[0]?.scope.files.map(file => file.hash) ?? [];
  const hashes = files => files.map(file => file.hash);
  const page = (files, epoch, number, size = 2) => ({ inventory: { epoch, page: number, pages: Math.ceil(files.length / size) },
    ...(number ? { files: files.slice(number * size, (number + 1) * size) } : { artifacts: files.slice(0, size) }) });
  // Peer 1 speaks only through the handler: its own announcements would mix with the pages of a test.
  const scripted = async options => {
    const f = await fixture({ sendResult: (_, peer, type) => !(peer === '0' && type === 'reploid:custody-offer'),
      inventory: { maxInventoryFiles: 2, maxInventoryPages: 3 }, ...options });
    return { ...f, a: f.owners[0], send: (message, peer = '1') => f.stores[0].get('reploid:custody-offer')(peer, message) };
  };

  it('keeps every file of an unchanged inventory available while it is announced again', async () => {
    const f = await fixture({ inventory: { maxInventoryFiles: 4, maxInventoryPages: 3 } });
    const [a, b] = f.owners, files = [...filler(9), f.file], complete = [];
    try {
      const receive = f.stores[0].get('reploid:custody-offer'); let fetched = null;
      f.stores[0].set('reploid:custody-offer', (peer, message) => {
        receive(peer, message); complete.push(files.every(file => a.has(file)));
        // The last file is on the last page; a request made right after a repeated first page must not miss it.
        if (complete.length === 7) fetched = a.acquire(f.file, { signal: new AbortController().signal });
      });
      // Three pages for the offer, and three in answer to the first announcement of the other side.
      b.offer(files); await vi.waitFor(() => expect(complete).toHaveLength(6));
      b.announce(); await vi.waitFor(() => expect(complete).toHaveLength(9));
      expect(complete).toEqual([false, false, true, true, true, true, true, true, true]);
      expect(Array.from(await fetched)).toEqual(Array.from(f.bytes));
    } finally { await f.close(); }
  });

  it('replaces a paged inventory at its last page, all at once, and tells the host once', async () => {
    let changes = 0;
    const f = await scripted({ onChange: i => { if (i === 0) changes++; } }), all = filler(10), old = all.slice(0, 6), next = all.slice(4, 9);
    try {
      for (const number of [0, 1, 2]) f.send(page(old, 1, number));
      expect(listed(f.a)).toEqual(hashes(old));
      const before = f.a.getState().offers[0], seen = []; changes = 0;
      for (const number of [0, 1, 2]) { f.send(page(next, 2, number)); seen.push([listed(f.a), changes]); }
      expect(seen).toEqual([[hashes(old), 0], [hashes(old), 0], [hashes(next), 1]]);
      expect(before.scope.files).toHaveLength(6);
      // The pages of a finished replacement are used up.
      f.send(page(next, 2, 2)); expect(listed(f.a)).toEqual(hashes(next));
    } finally { await f.close(); }
  });

  it.each([
    ['a newer paged inventory', all => page(all.slice(6), 3, 0), all => all.slice(0, 5), all => page(all.slice(6), 3, 1), all => all.slice(6)],
    ['a single page', all => ({ artifacts: all.slice(8) }), all => all.slice(8)],
    ['a withdrawal', () => ({ artifacts: [] }), () => []],
    ['an inventory with more pages than this side assembles', all => ({ artifacts: all.slice(8), inventory: { epoch: 3, pages: 4 } }), all => all.slice(8)]
  ])('drops the unfinished pages of a replacement for %s', async (_, message, expected, rest, finished) => {
    const f = await scripted(), all = filler(10), old = all.slice(0, 5), unfinished = all.slice(2, 8);
    try {
      for (const number of [0, 1, 2]) f.send(page(old, 1, number));
      f.send(page(unfinished, 2, 0)); f.send(page(unfinished, 2, 1));
      f.send(message(all)); expect(listed(f.a)).toEqual(hashes(expected(all)));
      // What is still missing of the unfinished one comes too late.
      f.send(page(unfinished, 2, 2)); expect(listed(f.a)).toEqual(hashes(expected(all)));
      if (rest) { f.send(rest(all)); expect(listed(f.a)).toEqual(hashes(finished(all))); }
    } finally { await f.close(); }
  });

  it('ignores pages of a replacement that do not fit, and still finishes it', async () => {
    const f = await scripted(), all = filler(12), old = all.slice(0, 4), next = all.slice(4, 10);
    try {
      f.send(page(old, 1, 0)); f.send(page(old, 1, 1)); f.send(page(next, 2, 0));
      const wrong = [page(next, 3, 1), page(next, 2, 2), { ...page(next, 2, 1), inventory: { epoch: 2, page: 1, pages: 2 } },
        { ...page(next, 2, 1), files: all.slice(0, 3) }, { ...page(next, 2, 1), files: [{ ...all[0], hash: 'x' }] }];
      for (const message of wrong) { f.send(message); expect(listed(f.a)).toEqual(hashes(old)); }
      f.send(page(next, 2, 1)); f.send(page(next, 2, 2)); expect(listed(f.a)).toEqual(hashes(next));
    } finally { await f.close(); }
  });

  it('counts the pages of a first inventory as they arrive, also after an empty one', async () => {
    const f = await scripted(), files = filler(5);
    try {
      f.send({ artifacts: [] }); f.send(page(files, 1, 0)); expect(listed(f.a)).toEqual(hashes(files.slice(0, 2)));
      f.send(page(files, 1, 1)); expect(listed(f.a)).toEqual(hashes(files.slice(0, 4)));
      f.send(page(files, 1, 2)); expect(listed(f.a)).toEqual(hashes(files));
      // Nothing belongs after the last page.
      f.send({ inventory: { epoch: 1, page: 3, pages: 3 }, files: filler(6).slice(5) }); expect(listed(f.a)).toEqual(hashes(files));
    } finally { await f.close(); }
  });

  it('admits no more peers than its limit when inventories stay unfinished', async () => {
    const f = await scripted({ count: 5, maxPeers: 2 }), files = filler(5);
    try {
      for (const peer of ['1', '2', '3', '4']) f.send(page(files, 1, 0), peer);
      for (const peer of ['1', '2', '3', '4']) f.send(page(files, 1, 1), peer);
      expect(f.a.getState().peers).toEqual(['1', '2']);
      for (const peer of ['1', '2', '3', '4']) f.send(page(files, 2, 0), peer);
      for (const peer of ['3', '4']) for (const number of [1, 2]) f.send(page(files, 2, number), peer);
      expect(f.a.getState().peers).toEqual(['1', '2']);
    } finally { await f.close(); }
  });

  it('starts over with a peer that was gone during a replacement', async () => {
    const down = new Set(), f = await scripted({ down }), all = filler(10), old = all.slice(0, 5), next = all.slice(5);
    try {
      for (const number of [0, 1, 2]) f.send(page(old, 1, number));
      f.send(page(next, 2, 0)); f.send(page(next, 2, 1));
      down.add('1'); expect(f.a.getState().peers).toEqual([]);
      down.delete('1'); f.send(page(next, 2, 2)); expect(f.a.getState().peers).toEqual([]);
      // Nothing of the old inventory is left, so the new one counts from its first page.
      f.send(page(next, 3, 0)); expect(listed(f.a)).toEqual(hashes(next.slice(0, 2)));
    } finally { await f.close(); }
  });
});
