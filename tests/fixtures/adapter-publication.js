import { sealAdapterPack } from '../../shared/pool/adapter-pack.js';
import { createSignedAdapterPublication } from '../../apps/poolday/pool/adapter-publication.js';
import { createSigningKeyPair, exportPublicKey, sha256Hex } from '../../shared/pool/inference-receipt.js';
import { LAUNCH_MODEL } from '../../shared/pool/model-contract.js';

const fakeHash = character => 'sha256:' + character.repeat(64);

export async function createAdapterPublicationFixture({ answerFee, base, origin, catalogAdapter } = {}) {
  const visibility = answerFee ? 'entitled' : 'public';
  // A catalog rehearsal uses only published metadata; the fixture neither hosts nor reads those weights.
  const bytes = catalogAdapter ? null : new TextEncoder().encode('signed Poolday adapter publication bytes');
  const adapterHash = catalogAdapter?.artifact.hash ?? await sha256Hex(bytes);
  const adapterBytes = catalogAdapter?.artifact.sizeBytes ?? bytes.byteLength;
  const manifest = catalogAdapter?.manifest;
  const pack = await sealAdapterPack({
    packId: 'publication-pack',
    version: '1.0.0',
    adapter: {
      id: catalogAdapter?.id ?? 'publication-adapter',
      sha256: adapterHash,
      bytes: adapterBytes,
      format: 'peft_safetensors',
      rank: manifest?.rank ?? 8,
      alpha: manifest?.alpha ?? 16,
      targetModules: manifest?.targetModules ?? ['q_proj']
    },
    baseModel: {
      modelId: LAUNCH_MODEL.modelId,
      modelHash: LAUNCH_MODEL.modelHash,
      manifestHash: LAUNCH_MODEL.manifestHash,
      checkpointSha256: fakeHash('1'),
      tokenizerHash: LAUNCH_MODEL.tokenizerHash || fakeHash('2'),
      moduleGraphHash: fakeHash('3'),
      sourceRepo: LAUNCH_MODEL.artifactIdentity.sourceRepo,
      sourceRevision: LAUNCH_MODEL.artifactIdentity.sourceRevision,
      weightPackId: LAUNCH_MODEL.artifactIdentity.weightPackId,
      weightPackHash: LAUNCH_MODEL.artifactIdentity.weightPackHash,
      manifestVariantId: LAUNCH_MODEL.artifactIdentity.manifestVariantId,
      conversionConfigDigest: LAUNCH_MODEL.artifactIdentity.conversionConfigDigest,
      ...base
    },
    runtime: {
      name: 'doppler',
      minimumVersion: '0.4.10',
      allowedSurfaces: ['browser-webgpu']
    },
    evidence: {
      dopplerIdentityReceiptHash: fakeHash('4'),
      dopplerParityReceiptHash: fakeHash('5'),
      gammaSelectionReceiptHash: fakeHash('6'),
      humanPromotionReceiptHash: fakeHash('7')
    },
    promotion: { state: 'promoted', humanRequired: true },
    distribution: {
      visibility,
      primaryOrigin: origin || {
        provider: 'huggingface',
        repoId: 'clocksmith/lora-publication-test',
        revision: 'a'.repeat(40),
        path: 'adapters/publication-adapter/adapter_model.safetensors'
      },
      preservationMirrors: [],
      chunks: [{ index: 0, bytes: adapterBytes, sha256: adapterHash }]
    },
    runtimeManifest: manifest ? { ...manifest, weightsPath: 'adapter.safetensors' } : {
      id: 'publication-adapter',
      name: 'Publication adapter',
      baseModel: base?.modelId || LAUNCH_MODEL.modelId,
      rank: 8,
      alpha: 16,
      targetModules: ['q_proj'],
      weightsFormat: 'safetensors',
      weightsPath: 'adapter.safetensors',
      weightsSize: adapterBytes,
      checksum: adapterHash.replace(/^sha256:/, ''),
      checksumAlgorithm: 'sha256'
    }
  });
  const publisherKeys = await createSigningKeyPair();
  const publisherPublicKey = await exportPublicKey(publisherKeys.publicKey);
  const publication = await createSignedAdapterPublication({
    pack,
    publisherId: 'publisher-test',
    publisherPublicKey,
    privateKey: publisherKeys.privateKey,
    visibility, answerFee,
    capabilities: [catalogAdapter ? 'named-entity-recognition' : 'legal-summary']
  });
  return { bytes, pack, publisherKeys, publication };
}
