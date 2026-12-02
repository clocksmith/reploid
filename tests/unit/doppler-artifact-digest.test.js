// @vitest-environment node
// Verifies how Reploid compares weight digests at the Doppler seam using the catalog's real manifests:
// shardSetHash remains the session/receipt modelHash while artifactIdentity.weightCapsuleHash (which also
// binds conversion metadata) is verified separately and must fail closed when wrong or missing.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assertDopplerSessionIdentity, readDopplerSessionIdentity } from '../../packages/reploid/src/adapters/doppler-session.js';
import { verifyModelArtifactManifest } from '../../shared/pool/model-artifacts.js';
import { verifyDopplerPersistentModelCache } from '../../apps/poolday/pool/model-cache-integrity.js';
import { sha256Hex } from '../../shared/pool/inference-receipt.js';

const manifestText = id => readFile(path.resolve(import.meta.dirname, '../../shared/config/model-manifests', `${id}.json`), 'utf8');
const QWEN_08B = 'cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d';
const FLASH_NEXT = '93d77c81915f85217dc1e4a62637cd7844d3713b6dfa8b32973992d1ecf3358d';
const SHARD_SET = 'sha256:a313f0ad972c676468885aaea5ec2ac68d3f2aae3b66f4f483927648d9c63152';
const CAPSULE = 'sha256:6b21b912ed0bd3ad41d4b3642642ea79a3f86674ba839a705b64107287d14a38';

describe('weight digest at the Doppler seam', () => {
  it('reads shardSetHash, never weightCapsuleHash, as session modelHash while exposing weightCapsuleHash', async () => {
    const manifest = JSON.parse(await manifestText(QWEN_08B));
    expect(manifest.artifactIdentity).toMatchObject({ shardSetHash: SHARD_SET, weightCapsuleHash: CAPSULE });
    expect(manifest.artifactIdentity.weightPackHash).toBeUndefined();
    const identity = await readDopplerSessionIdentity({ manifest });
    expect(identity.modelHash).toBe(SHARD_SET);
    expect(identity.artifactIdentity.weightCapsuleHash).toBe(CAPSULE);
  });

  it('computes a shard-set digest when the manifest declares neither name', async () => {
    const manifest = JSON.parse(await manifestText(FLASH_NEXT));
    expect(manifest.artifactIdentity?.shardSetHash).toBeUndefined();
    expect((await readDopplerSessionIdentity({ manifest })).modelHash)
      .toBe('sha256:1b35ffa9a0b011d48a5a0083cb010c4fa3273df8f6a6257d75ad930091d8e41d');
  });

  it('verifies weightCapsuleHash separately from shardSetHash/weightPackHash in manifest validation and rejects wrong values', async () => {
    const text = await manifestText(QWEN_08B);
    const manifest = JSON.parse(text);
    const capsule = { executablePack: { artifacts: [{ role: 'manifest', hash: await sha256Hex(text) }] } };
    const input = artifactIdentity => ({ baseUrl: 'https://fixtures.invalid', fetchImpl: async () => ({ ok: true, text: async () => text }),
      model: { modelId: manifest.modelId, manifestHash: 'sha256:envelope', artifactIdentity, ...capsule } });
    const wrong = 'sha256:' + '0'.repeat(64);

    await expect(verifyModelArtifactManifest(input({ weightPackHash: wrong }))).rejects.toThrow('modelHash mismatch');
    await expect(verifyModelArtifactManifest(input({ weightCapsuleHash: wrong }))).rejects.toThrow('weightCapsuleHash mismatch');
    await expect(verifyModelArtifactManifest(input({ weightCapsuleHash: SHARD_SET }))).rejects.toThrow('weightCapsuleHash mismatch');
    expect((await verifyModelArtifactManifest(input({ weightCapsuleHash: CAPSULE }))).ok).toBe(true);
    expect((await verifyModelArtifactManifest(input({ weightPackHash: SHARD_SET, weightCapsuleHash: CAPSULE }))).ok).toBe(true);

    const flashText = await manifestText(FLASH_NEXT);
    const flashManifest = JSON.parse(flashText);
    const flashCapsule = { executablePack: { artifacts: [{ role: 'manifest', hash: await sha256Hex(flashText) }] } };
    await expect(verifyModelArtifactManifest({
      baseUrl: 'https://fixtures.invalid',
      fetchImpl: async () => ({ ok: true, text: async () => flashText }),
      model: { modelId: flashManifest.modelId, manifestHash: 'sha256:envelope', artifactIdentity: { weightCapsuleHash: wrong }, ...flashCapsule }
    })).rejects.toThrow('weightCapsuleHash mismatch');
  });

  it('rejects mismatched weightPackHash and wrong weightCapsuleHash during session identity checks', async () => {
    const manifest = JSON.parse(await manifestText(QWEN_08B));
    const wrong = 'sha256:' + '0'.repeat(64);
    await expect(assertDopplerSessionIdentity({ manifest }, { artifactIdentity: { weightPackHash: CAPSULE } }))
      .rejects.toThrow('artifactIdentity does not match');
    await expect(assertDopplerSessionIdentity({ manifest }, { modelHash: SHARD_SET, artifactIdentity: { weightCapsuleHash: wrong } }))
      .rejects.toThrow('artifactIdentity does not match');
    await expect(assertDopplerSessionIdentity({ manifest }, { modelHash: SHARD_SET, artifactIdentity: { weightCapsuleHash: CAPSULE } }))
      .resolves.toBeUndefined();
  });

  it('rejects and invalidates persistent cache when expected weightCapsuleHash disagrees', async () => {
    const text = JSON.stringify({
      modelId: 'capsule-digest-test',
      hashAlgorithm: 'sha256',
      tokenizer: { file: 'tokenizer.json' },
      shards: [{ filename: 'shard_00000.bin', size: 1, hash: await sha256Hex(new Uint8Array([1])) }],
      artifactIdentity: { shardSetHash: SHARD_SET, weightCapsuleHash: CAPSULE }
    });
    const wrong = 'sha256:' + '0'.repeat(64);
    const files = new Map([['shard_00000.bin', new Uint8Array([1]).buffer], ['tokenizer.json', new Uint8Array([2]).buffer]]);
    const tokenizerHash = await sha256Hex(new Uint8Array([2]));
    const makeStorage = () => ({
      listModels: vi.fn(async () => ['capsule-digest-test']),
      openModelStore: vi.fn(async () => null),
      loadManifestFromStore: vi.fn(async () => text),
      loadFileFromStore: vi.fn(async p => files.get(p)),
      computeHash: vi.fn(async payload => (await sha256Hex(payload)).replace(/^sha256:/, '')),
      deleteModel: vi.fn(async () => true)
    });
    const baseModel = {
      modelId: 'capsule-digest-test',
      modelHash: SHARD_SET,
      manifestHash: await sha256Hex(text),
      tokenizerHash
    };

    const bad = await verifyDopplerPersistentModelCache({
      model: { ...baseModel, artifactIdentity: { weightCapsuleHash: wrong } },
      storage: makeStorage()
    });
    expect(bad).toMatchObject({ valid: false, status: 'invalidated', invalidated: true });
    expect(bad.reasons).toContain('manifest.json: weightCapsuleHash does not match the configured model contract');

    const conflated = await verifyDopplerPersistentModelCache({
      model: { ...baseModel, artifactIdentity: { weightCapsuleHash: SHARD_SET } },
      storage: makeStorage()
    });
    expect(conflated).toMatchObject({ valid: false, status: 'invalidated', invalidated: true });

    const good = await verifyDopplerPersistentModelCache({
      model: { ...baseModel, artifactIdentity: { weightCapsuleHash: CAPSULE } },
      storage: makeStorage()
    });
    expect(good).toMatchObject({ valid: true, status: 'verified', invalidated: false, reasons: [] });
  });
});
