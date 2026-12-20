// A real custody transfer between two library exchanges over a fake transport and data
// channel, on the reward fixture clock. Test-only sizes and limits.
import { expect, vi } from 'vitest';

import { createCustodyKeyCertifier } from '../../packages/reploid/src/artifacts/custody-certificate.js';
import { createCustodyExchange } from '../../packages/reploid/src/artifacts/custody/exchange.js';
import { createCustodyContracts } from '../../packages/reploid/src/artifacts/custody/runtime.js';
import { createSigningKeyPair, exportPublicKey, sha256Hex, signCanonical, verifyCanonicalSignature } from '../../packages/reploid/src/artifacts/signatures.js';
import { createPeerPackDataChannel } from '../../apps/poolday/pool/peer-pack-data-channel.js';
import { executablePacksMatch, hashDopplerEvidence, validateExecutablePack } from '../../shared/pool/executable-pack.js';
import { MIN, fx } from './reward-fixture.js';
import { channels } from './memory-peer-network.js';

const contracts = createCustodyContracts({ hashEvidence: hashDopplerEvidence, validateExecutablePack, executablePacksMatch, sha256Hex, signCanonical, verifyCanonicalSignature });
export const PIECE_BYTES = new Uint8Array([1, 2, 3, 4, 5]);

/**
 * Exchange 0 acquires PIECE_BYTES from exchange 1. `identities[i]` certifies that exchange's
 * custody key; null leaves it uncertified. Returns the requester's delivery record, the
 * supplier's record and the acquirer's custody key.
 */
export async function transferPiece(identities, { bytes = PIECE_BYTES, role = 'model-weights', path = 'piece.bin',
  receive, maxArtifactBytes = 20, maxAdapterBytes = maxArtifactBytes } = {}) {
  const file = { path, role, sizeBytes: bytes.length, hash: (await sha256Hex(bytes)).slice(7), hashAlgorithm: 'sha256' };
  const policy = { maxTransfers: 2, maxPeers: 4, maxAcquisitionAttempts: 2, maxSupplyBytes: 100, maxArtifactBytes, maxAdapterBytes, maxInventoryFiles: 8, grantMs: 5 * MIN,
    channel: { maxFrameBytes: 128, maxControlBytes: 4096, maxChunkBytes: 2, maxBufferedBytes: 8192, maxPendingRequests: 2, maxTransferBytes: 1 << 20, timeoutMs: 1000 } };
  const handlers = [new Map(), new Map()], callbacks = [], keys = [], deliveries = [], owners = [];
  for (const i of [0, 1]) {
    const pair = await createSigningKeyPair();
    keys[i] = { peerId: `transport-${i}`, publicKey: await exportPublicKey(pair.publicKey), privateKey: pair.privateKey };
    const certifier = identities[i] && createCustodyKeyCertifier({ identity: identities[i], now: () => fx.nowMs });
    let reserved = 0;
    const transport = {
      getPeerId: () => keys[i].peerId,
      getConnectedPeers: () => [{ id: `transport-${1 - i}` }],
      onMessage: (type, handler) => handlers[i].set(type, handler),
      sendToPeer: (peer, type, payload) => { queueMicrotask(() => handlers[1 - i].get(type)?.(keys[i].peerId, structuredClone(payload))); return true; },
      broadcast(type, payload) { this.sendToPeer(`transport-${1 - i}`, type, payload); },
      onDataChannel: (_, callback) => { callbacks[i] = callback; return () => {}; },
      openDataChannel() { const [left, right] = channels(); callbacks[1 - i](keys[i].peerId, right); return left; }
    };
    owners.push(createCustodyExchange({ transport, identity: keys[i], policy, ports: {
      now: () => fx.nowMs,
      supplyBudget: { getState: () => ({ reservedBytes: reserved, maxBytes: 100 }), async reserve(bytes) { reserved += bytes; return this.getState(); } },
      createSupplier: contracts.createPeerPackSupplier, createStore: contracts.createPeerPackArtifactStore, createChannel: createPeerPackDataChannel,
      readArtifact: async () => bytes.slice(),
      async verifyArtifact(descriptor, data) { if (await sha256Hex(data) !== 'sha256:' + descriptor.hash) throw new Error('integrity'); },
      hash: hashDopplerEvidence, hashBytes: sha256Hex,
      observeDelivery: (record) => deliveries.push(record),
      ...(certifier ? { certificate: () => certifier.certify({ custodyPeerId: keys[i].peerId, custodyPublicKey: keys[i].publicKey }) } : {})
    } }));
  }
  try {
    owners[1].offer([file]);
    await vi.waitFor(() => expect(owners[0].has(file)).toBe(true));
    if (receive) await receive(owners[0], file);
    else await owners[0].acquire(file, { signal: new AbortController().signal });
  } finally { await Promise.all(owners.map((owner) => owner.close())); }
  return { record: deliveries.find((row) => row.role === 'requester'), supplierRecord: deliveries.find((row) => row.role === 'supplier'), acquirerKey: keys[0] };
}
