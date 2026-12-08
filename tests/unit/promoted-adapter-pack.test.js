import { describe, expect, it } from 'vitest';
import {
  buildPromotedAdapterPack,
  verifyAdapterPack,
} from '../../shared/pool/adapter-pack.js';
import {
  createAdapterRevocation,
  createSignedAdapterPublication,
  verifyAdapterPublication,
} from '../../apps/poolday/pool/adapter-publication.js';
import {
  createSigningKeyPair,
  exportPublicKey,
} from '../../shared/vendor/reploid/artifacts/signatures.js';

const HEX_A = `sha256:${'a'.repeat(64)}`;
const HEX_B = `sha256:${'b'.repeat(64)}`;
const HEX_C = `sha256:${'c'.repeat(64)}`;
const HEX_D = `sha256:${'d'.repeat(64)}`;

const BASE_MODEL = {
  modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32',
  modelHash: HEX_A,
  manifestHash: `sha256:552c62a1a518d0bf359abecd7d0fd6e0bc07c284623162c2b5fd4ba00cec2051`,
  checkpointSha256: HEX_B,
  tokenizerHash: HEX_C,
  moduleGraphHash: HEX_D,
  sourceRepo: 'Qwen/Qwen4-35B-A3B',
  sourceRevision: 'a'.repeat(40),
  weightPackId: 'qwen4-35b-rdrr-v1',
  weightPackHash: HEX_A,
  manifestVariantId: 'q4k-ehf16-af32',
  conversionConfigDigest: HEX_B,
};

const PRIMARY_ORIGIN = {
  provider: 'gcs',
  bucket: 'reploid-adapters-immutable',
  object: 'adapters/qwen4-recovery-v1/adapter_model.safetensors',
  generation: '1765200000000001',
};

describe('buildPromotedAdapterPack -> signed publication -> revocation plumbing', () => {
  it('seals a promoted adapter entry with real bytes, signs publication and revocation artifacts (plumbing only; live serving is a separate E2E check)', async () => {
    const adapterBytes = new TextEncoder().encode('real-adapter-safetensors-payload-bytes-v1');
    const pack = await buildPromotedAdapterPack({
      packId: 'qwen4-recovery-v1@1.0.0',
      version: '1.0.0',
      promotedEntry: {
        id: 'qwen4-recovery-v1',
        status: 'promoted',
        format: 'peft_safetensors',
        rank: 16,
        alpha: 32,
        targetModules: ['q_proj', 'v_proj'],
        promotion: { state: 'promoted', humanRequired: true },
      },
      adapterBytes,
      baseModel: BASE_MODEL,
      distribution: {
        visibility: 'private',
        primaryOrigin: PRIMARY_ORIGIN,
        preservationMirrors: [],
      },
      evidence: {
        dopplerIdentityReceiptHash: HEX_A,
        dopplerParityReceiptHash: HEX_B,
        selectionReceiptHash: HEX_C,
        humanPromotionReceiptHash: HEX_D,
      },
    });

    const packCheck = await verifyAdapterPack(pack, { requirePromoted: true });
    expect(packCheck.ok).toBe(true);
    expect(pack.distribution.chunks.length).toBe(1);
    expect(pack.distribution.chunks[0].bytes).toBe(adapterBytes.byteLength);

    const { publicKey, privateKey } = await createSigningKeyPair();
    const publisherPublicKey = await exportPublicKey(publicKey);

    const publication = await createSignedAdapterPublication({
      pack,
      publisherId: 'publisher-qwen4-recovery',
      publisherPublicKey,
      privateKey,
      visibility: 'private',
      capabilities: ['fault-recovery'],
    });
    const pubCheck = await verifyAdapterPublication(publication);
    expect(pubCheck.ok).toBe(true);

    const revocation = await createAdapterRevocation({
      publication,
      publisherId: 'publisher-qwen4-recovery',
      publisherPublicKey,
      privateKey,
      reason: 'superseded-by-harness-fix',
    });
    expect(revocation.publicationHash).toBe(publication.publicationHash);
    expect(revocation.reason).toBe('superseded-by-harness-fix');
  });

  it('fails closed when registry entry is not human-promoted', async () => {
    await expect(
      buildPromotedAdapterPack({
        promotedEntry: {
          id: 'shadow-adapter',
          status: 'shadow',
          rank: 8,
          alpha: 16,
          targetModules: ['q_proj'],
        },
        adapterBytes: new Uint8Array([1, 2, 3, 4]),
        baseModel: BASE_MODEL,
        distribution: { visibility: 'private', primaryOrigin: PRIMARY_ORIGIN },
        evidence: {
          dopplerIdentityReceiptHash: HEX_A,
          dopplerParityReceiptHash: HEX_B,
          selectionReceiptHash: HEX_C,
          humanPromotionReceiptHash: HEX_D,
        },
      }),
    ).rejects.toThrow('must be "promoted"');
  });
});
