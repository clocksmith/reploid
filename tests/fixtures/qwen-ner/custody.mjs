// Private fixture: the real catalog, adapter bytes and Reploid custody implementation with two in-process endpoints.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { loadLoRAFromManifest } from 'dopplerx/training';
import { createSigningIdentity } from '../../../packages/reploid/src/artifacts/identity.js';
import { createSigningKeyPair, exportPublicKey, sha256Hex } from '../../../packages/reploid/src/artifacts/signatures.js';
import { checkCustodyKeyCertificate, createCustodyKeyCertifier, CUSTODY_CERTIFICATE_LIFETIME_MS } from '../../../packages/reploid/src/artifacts/custody-certificate.js';
import { createCustodyExchange } from '../../../packages/reploid/src/artifacts/custody/exchange.js';
import { verifyDeliveryAttestation } from '../../../packages/reploid/src/artifacts/delivery-attestation.js';
import { hashDopplerEvidence } from '../../../shared/pool/executable-pack.js';
import { createPeerPackArtifactStore, createPeerPackSupplier } from '../../../apps/poolday/pool/peer-pack-custody.js';
import { createPeerPackDataChannel } from '../../../apps/poolday/pool/peer-pack-data-channel.js';
import { acquirePeerAdapterFile } from '../../../apps/poolday/host/work-model-files.js';
import { channels } from '../../helpers/memory-peer-network.js';
import catalog from '../../../shared/config/chat-models.json' with { type: 'json' };
import policy from '../../../shared/config/chat-files.json' with { type: 'json' };
import engine from '../../../shared/config/doppler-package.json' with { type: 'json' };

const model = catalog.find(m => m.id === 'qwen-3-5-0-8b-q4k-ef16-af32-vf16');
const adapter = model.availableAdapters.find(a => a.id === 'qwen35-0-8b-ner-json-lora');
const file = { path: adapter.artifact.path, role: 'adapter', hash: adapter.artifact.hash.slice(7), hashAlgorithm: 'sha256', sizeBytes: adapter.artifact.sizeBytes };
const base = await readFile(new URL('../../../shared' + model.source.files.find(f => f.role === 'model-manifest').url, import.meta.url));
assert.equal(await sha256Hex(base), model.identity);
assert.equal(adapter.baseModelIdentity, model.identity);
assert.equal(adapter.manifest.baseModel, model.id);

const [input, output] = process.argv.slice(2);
assert(input && output, 'Usage: node tests/fixtures/qwen-ner/custody.mjs <weights.safetensors> <new-proof.json>');
const payload = new Uint8Array(await readFile(input));
assert.equal(payload.length, file.sizeBytes);
assert.equal(await sha256Hex(payload), adapter.artifact.hash);
const people = await Promise.all([createSigningIdentity({ algorithm: 'Ed25519' }), createSigningIdentity({ algorithm: 'Ed25519' })]);
const ids = ['qwen-requester', 'qwen-supplier'];
const ports = [new Map(), new Map()], listeners = [], owners = [], budget = [0, 0];
const gotOffer = Promise.withResolvers(), granted = Promise.withResolvers(), recorded = Promise.withResolvers();
const records = [];
const signal = AbortSignal.timeout(120000);
const until = promise => Promise.race([promise, new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
})]);
const checked = (cert, key, atMs) => checkCustodyKeyCertificate(cert, { publicJwk: key, atMs,
  maxLifetimeMs: CUSTODY_CERTIFICATE_LIFETIME_MS, maxClockSkewMs: 1000 });
try {
  for (const [index, participant] of people.entries()) {
    const other = 1 - index, remote = people[other], peerId = ids[index];
    const pair = await createSigningKeyPair(), publicKey = await exportPublicKey(pair.publicKey);
    const certifier = createCustodyKeyCertifier({ identity: participant });
    const transport = {
      getPeerId: () => peerId, getConnectedPeers: () => [{ id: ids[other] }],
      onDataChannel(_, fn) { listeners[index] = fn; return () => {}; },
      openDataChannel() { const [left, right] = channels(); listeners[other](peerId, right); return left; },
      onMessage: (type, handler) => ports[index].set(type, handler),
      sendToPeer(id, type, value) {
        assert.equal(id, ids[other]);
        queueMicrotask(() => ports[other].get(type)?.(peerId, structuredClone(value)));
        return true;
      },
      broadcast(type, value) { this.sendToPeer(ids[other], type, value); }
    };
    const authorizePeer = async id => id === ids[other];
    owners.push(createCustodyExchange({ identity: { peerId, publicKey, privateKey: pair.privateKey }, transport, policy, ports: {
      createSupplier: createPeerPackSupplier, createStore: createPeerPackArtifactStore, createChannel: createPeerPackDataChannel,
      authorizeRequester: authorizePeer, authorizePeer, authorizeSupplier: async cert => (await checked(cert, remote.publicJwk, Date.now())).length === 0,
      certificate: () => certifier.certify({ custodyPeerId: peerId, custodyPublicKey: publicKey }),
      verifyPeerCertificate: async cert => (await checked(cert, remote.publicJwk, Date.now())).length === 0 ? remote.peerId : null,
      supplyBudget: { getState: () => ({ maxBytes: policy.maxSupplyBytes, reservedBytes: budget[index] }),
        async reserve(size) { assert(budget[index] + size <= policy.maxSupplyBytes); budget[index] += size; return this.getState(); } },
      async readArtifact(request) { assert.equal(index, 1); assert.deepEqual(request, file); return payload; },
      async verifyArtifact(request, value) { assert.equal(value.length, request.sizeBytes); assert.equal(await sha256Hex(value), 'sha256:' + request.hash); },
      hash: hashDopplerEvidence, hashBytes: sha256Hex,
      onChange() { if (index === 0 && owners[0]?.has(file)) gotOffer.resolve(); },
      observeDelivery(record) { if (record.role === 'requester') records.push(record); else granted.resolve(record); },
      observeServed: event => recorded.resolve(event)
    } }));
  }
  owners[1].offer([file]);
  await until(gotOffer.promise);
  const { bytes, sourcePeerId } = await acquirePeerAdapterFile(owners[0], file, { signal });
  assert.equal(sourcePeerId, ids[1]);
  assert.equal(await sha256Hex(bytes), adapter.artifact.hash);
  // CPU parsing and tensor identity only. No base weights, GPU, inference session or generation.
  const parsed = await loadLoRAFromManifest(adapter.manifest, { weightsLayout: adapter.weightsLayout,
    fetchUrl: async url => { assert.equal(url, adapter.manifest.weightsPath); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } });
  assert.equal(parsed.identity.digest, adapter.identity);
  const [grant] = await until(Promise.all([granted.promise, recorded.promise]));
  const [record] = records;
  assert.equal(grant.authorization.transferId, record.authorization.transferId);
  for (const [i, party] of ['requester', 'supplier'].entries()) {
    const cert = record.certificates[party];
    assert.deepEqual(await checked(cert, people[i].publicJwk, Date.now()), []);
    assert.equal(cert.custodyPeerId, ids[i]);
    assert.equal(cert.participantId, people[i].peerId);
    assert.equal(cert.custodyPublicKey, (i ? record.authorization.suppliers[0] : record.authorization.requester).publicKey);
  }
  assert(await verifyDeliveryAttestation({ receipt: record.receipt, attestation: record.attestation,
    publicKey: record.authorization.requester.publicKey, hash: hashDopplerEvidence }));
  assert.equal(record.receipt.receivedBytes, file.sizeBytes);
  assert.equal(owners[1].getState().servedBytes, file.sizeBytes);
  assert.equal(budget[1], file.sizeBytes);
  const proof = { schema: 'reploid.qwen-ner-custody-check/v1', transport: 'two in-process signed custody endpoints',
    base: { modelId: model.id, manifest: model.identity }, adapter: { id: adapter.id, tensorIdentity: parsed.identity.digest,
      immutableUrl: adapter.artifact.url, fileDigest: adapter.artifact.hash, bytes: file.sizeBytes },
    engine: { version: engine.version, integrity: engine.integrity }, peerBytes: record.receipt.receivedBytes,
    signedChunks: record.index.artifacts[0].chunks.length, originBytes: 0, temporaryParticipantPublicKeys: people.map(p => p.publicJwk), record };
  const json = JSON.stringify(proof) + '\n';
  await writeFile(output, json, { flag: 'wx' });
  console.log(JSON.stringify({ file: output, sha256: await sha256Hex(json), bytes: proof.peerBytes,
    chunks: proof.signedChunks, baseIdentity: model.identity, adapterIdentity: parsed.identity.digest }));
} finally { await Promise.allSettled(owners.map(owner => owner.close())); }
