// Replay the recorded grants, certified keys, requester attestation and both signatures on every chunk, without network access.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sha256Hex } from '../../../packages/reploid/src/artifacts/signatures.js';
import { checkCustodyKeyCertificate, CUSTODY_CERTIFICATE_LIFETIME_MS } from '../../../packages/reploid/src/artifacts/custody-certificate.js';
import { verifyCustodyDelivery } from '../../../server/rewards/custody-evidence.js';
import catalog from '../../../shared/config/chat-models.json' with { type: 'json' };
import engine from '../../../shared/config/doppler-package.json' with { type: 'json' };
import retention from '../../../deploy/artifacts/retention.json' with { type: 'json' };

const doc = await readFile(process.argv[2] || new URL('../../../docs/evidence/qwen-ner/custody-record.json', import.meta.url));
const proof = JSON.parse(doc);
const { record, temporaryParticipantPublicKeys } = proof;
const model = catalog.find(item => item.id === 'qwen-3-5-0-8b-q4k-ef16-af32-vf16');
const adapter = model.availableAdapters.find(item => item.id === 'qwen35-0-8b-ner-json-lora');
assert.equal(proof.schema, 'reploid.qwen-ner-custody-check/v1');
assert.deepEqual(proof.base, { modelId: model.id, manifest: model.identity });
const base = await readFile(new URL('../../../shared' + model.source.files.find(f => f.role === 'model-manifest').url, import.meta.url));
assert.equal(await sha256Hex(base), model.identity);
// The record names the Doppler it was made with: the current pin, or an archive
// Reploid retains (verify:retained-artifacts checks those archive bytes).
const knownEngines = [{ version: engine.version, integrity: engine.integrity },
  ...retention.archivedVersions.map(({ version, integrity }) => ({ version, integrity }))];
assert(knownEngines.some(known => known.version === proof.engine?.version && known.integrity === proof.engine?.integrity),
  `Record engine ${JSON.stringify(proof.engine)} is neither the pinned Doppler nor a retained archive`);
assert.deepEqual(proof.adapter, { id: adapter.id, tensorIdentity: adapter.identity, immutableUrl: adapter.artifact.url,
  fileDigest: adapter.artifact.hash, bytes: adapter.artifact.sizeBytes });
assert.deepEqual(record.receipt.completed, [{ artifactId: adapter.artifact.path, hash: adapter.artifact.hash, sizeBytes: adapter.artifact.sizeBytes }]);
assert.equal(record.authorization.suppliers.length, 1);
const atMs = Date.parse(record.attestation.attestedAt);
for (const [i, party] of ['requester', 'supplier'].entries()) {
  const cert = record.certificates[party];
  const actor = i ? record.authorization.suppliers[0] : record.authorization.requester;
  assert.equal(actor.peerId, cert.custodyPeerId);
  assert.equal(actor.publicKey, cert.custodyPublicKey);
  assert.deepEqual(await checkCustodyKeyCertificate(cert, { publicJwk: temporaryParticipantPublicKeys[i], atMs,
    maxLifetimeMs: CUSTODY_CERTIFICATE_LIFETIME_MS, maxClockSkewMs: 1000 }), []);
}
const verified = await verifyCustodyDelivery({ ...record, artifactId: adapter.artifact.path, supplierPeerId: record.authorization.suppliers[0].peerId });
assert.deepEqual(verified.reasons, []);
assert.equal(verified.delivery.deliveredBytes, adapter.artifact.sizeBytes);
assert.equal(verified.delivery.deliveredChunks, verified.delivery.totalChunks);
assert.equal(verified.delivery.deliveredChunks, proof.signedChunks);
assert.equal(verified.delivery.deliveredBytes, proof.peerBytes);
assert.equal(proof.originBytes, 0);
console.log(JSON.stringify({ sha256: await sha256Hex(doc), verifiedBytes: verified.delivery.deliveredBytes, verifiedChunks: verified.delivery.deliveredChunks }));
