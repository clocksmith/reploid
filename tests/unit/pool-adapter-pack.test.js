import { describe, expect, it, vi } from 'vitest';

import {
  adapterRequirementFromPack,
  modelSupportsAdapterRequirement,
  sealAdapterPack,
  verifyAdapterPack
} from '../../shared/pool/adapter-pack.js';
import {
  adapterRequirementFromPublication,
  createAdapterUseApproval,
  createSignedAdapterPublication
} from '../../apps/poolday/pool/adapter-publication.js';
import {
  acquireAdapterForAssignment,
  createAdapterRegistry,
  createPublishedAdapterOriginFetcher,
  createPublishedAdapterPeerFetcher,
  listFetchableAdapterPublications
} from '../../apps/poolday/pool/adapter-registry.js';
import { createDopplerRuntime } from '../../apps/poolday/pool/doppler-runtime.js';
import {
  buildPoolReceipt,
  createSigningKeyPair,
  exportPublicKey,
  hashJson,
  sha256Hex,
  signProviderReceipt
} from '../../shared/pool/inference-receipt.js';
import { exactModelContractKey, LAUNCH_MODEL } from '../../shared/pool/model-contract.js';
import {
  buildPeerAssignmentPlan,
  createSignedJobIntent,
  createSignedProviderAdvert
} from '../../apps/poolday/pool/peer-control-plane.js';
import { createProviderClient } from '../../apps/poolday/pool/provider-client.js';
import { DETERMINISTIC_GENERATION_CONFIG, getPolicy } from '../../server/pool/config.js';
import { assignJob } from '../../server/pool/scheduler.js';
import { createPoolStore } from '../../server/pool/store.js';
import { runtimeProfileHash } from '../../server/pool/runtime-profile.js';
import { verifyReceipt } from '../../server/pool/verifier.js';
import {
  TEST_PUBLIC_PROTEIN_SEQUENCE,
  makePublicProteinJobFields,
  makeSyntheticSequenceReceipt,
  makeSequenceExecution
} from '../helpers/pool-sequence-fixture.js';

import { transferPiece } from '../helpers/custody-transfer.js';
import { openGovernedChatAdapters } from '../../apps/poolday/host/governed-chat-adapters.js';
import { acquirePeerAdapterFile } from '../../apps/poolday/host/work-model-files.js';
import { adapterCost, supportsAdapters } from '../../packages/reploid/src/mesh/whole-model/bindings.js';

const fakeHash = (character) => `sha256:${character.repeat(64)}`;

const buildPack = async () => {
  const bytes = new TextEncoder().encode('governed-adapter-bytes');
  const first = bytes.slice(0, 10);
  const second = bytes.slice(10);
  const pack = await sealAdapterPack({
    packId: 'adapter-pack-unit',
    version: '1.0.0',
    adapter: {
      id: 'adapter-unit',
      sha256: await sha256Hex(bytes),
      bytes: bytes.byteLength,
      format: 'peft_safetensors',
      rank: 8,
      alpha: 16,
      targetModules: ['q_proj', 'v_proj']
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
      conversionConfigDigest: LAUNCH_MODEL.artifactIdentity.conversionConfigDigest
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
      visibility: 'public',
      primaryOrigin: {
        provider: 'huggingface',
        repoId: 'clocksmith/lora-unit',
        revision: 'a'.repeat(40),
        path: 'adapters/adapter-unit/adapter_model.safetensors'
      },
      preservationMirrors: [],
      chunks: [
        { index: 0, bytes: first.byteLength, sha256: await sha256Hex(first) },
        { index: 1, bytes: second.byteLength, sha256: await sha256Hex(second) }
      ]
    },
    runtimeManifest: {
      id: 'adapter-unit',
      name: 'Adapter Unit',
      version: '1.0.0',
      baseModel: LAUNCH_MODEL.modelId,
      rank: 8,
      alpha: 16,
      targetModules: ['q_proj', 'v_proj'],
      checksum: (await sha256Hex(bytes)).replace('sha256:', ''),
      checksumAlgorithm: 'sha256',
      weightsFormat: 'safetensors',
      weightsPath: `adapter://${await sha256Hex(bytes)}`,
      weightsSize: bytes.byteLength
    }
  });
  return { pack, bytes };
};

const publishPack = async (pack, { state = 'fetchable' } = {}) => {
  const keys = await createSigningKeyPair();
  const publication = await createSignedAdapterPublication({
    pack,
    publisherId: 'publisher-unit',
    publisherPublicKey: await exportPublicKey(keys.publicKey),
    privateKey: keys.privateKey,
    visibility: 'public'
  });
  return {
    keys,
    publication,
    requirement: adapterRequirementFromPublication(publication, { state })
  };
};

const assignmentFor = (requirement) => ({
  assignmentId: 'assignment-adapter-unit',
  jobId: 'job-adapter-unit',
  requesterId: 'requester-unit',
  providerId: 'provider-unit',
  adapter: requirement,
  model: {
    ...LAUNCH_MODEL,
    id: LAUNCH_MODEL.modelId,
    hash: LAUNCH_MODEL.modelHash,
    exactModelContractKey: exactModelContractKey(LAUNCH_MODEL),
    requirements: { ...LAUNCH_MODEL, adapter: requirement }
  }
});

describe('governed Poolday adapter packs', () => {
  it('routes a promoted public pack through signed file custody, caches it, and stops on revocation', async () => {
    const { pack, bytes } = await buildPack();
    const { publication, requirement } = await publishPack(pack);
    const sdk = { getAdapter: vi.fn().mockResolvedValue({ publication }) };
    const entry = { id: pack.adapter.id, identity: fakeHash('b'), baseModelIdentity: pack.baseModel.manifestHash,
      manifest: pack.runtimeManifest, artifact: { sizeBytes: bytes.length, hash: pack.adapter.sha256 }, publication };
    const model = { identity: entry.baseModelIdentity, id: pack.baseModel.modelId, availableAdapters: [entry] };
    const fetchImpl = vi.fn(() => { throw new Error('origin disabled for this test'); });
    const checkEvidence = () => ({ ready: Promise.resolve(), snapshot: () => ({ [entry.identity]: { status: 'passed' } }), close() {} });
    const signal = new AbortController().signal;
    const name = 'local-adapter-name.safetensors';
    const { record } = await transferPiece([null, null], { role: 'adapter', path: name, bytes, maxArtifactBytes: 4,
      maxAdapterBytes: bytes.length, async receive(exchange, file) {
        const files = { acquirePeerAdapter: (file, controls) => acquirePeerAdapterFile(exchange, file, controls) };
        const host = await openGovernedChatAdapters({ model, files, sdk, fetchImpl, checkEvidence });
        expect(supportsAdapters({ adapterAvailability: host.states() }, [entry.identity])).toBe(true);
        expect(adapterCost({ adapterAvailability: host.states() }, entry.identity)).toBe(2);
        expect(await host.authorize(entry.identity)).toEqual(entry);
        expect(await host.acquire(entry, { signal })).toEqual(bytes);
        expect(adapterCost({ adapterAvailability: host.states() }, entry.identity)).toBe(1);
        expect(adapterCost({ activeAdapterIdentity: entry.identity }, entry.identity)).toBe(0);
        expect(exchange.has({ ...file, role: 'model-weights' })).toBe(false);
        sdk.getAdapter.mockResolvedValue({ publication: { ...publication, revoked: true } });
        await expect(host.authorize(entry.identity)).rejects.toThrow();
        expect(host.states()).toEqual([]);
      } });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(record).toMatchObject({ role: 'requester', peerId: 'transport-1' });
    const peerRead = vi.fn();
    await expect(createPublishedAdapterPeerFetcher({ sdk, acquirePeerAdapter: peerRead })({
      assignment: assignmentFor(requirement), requirement })).rejects.toThrow();
    expect(peerRead).not.toHaveBeenCalled();
  });

  it('reuses durable checked bytes after restart and recovers the offer after a temporary registry outage', async () => {
    const { pack, bytes } = await buildPack(), { publication } = await publishPack(pack);
    const entry = { id: pack.adapter.id, identity: fakeHash('b'), baseModelIdentity: pack.baseModel.manifestHash,
      manifest: pack.runtimeManifest, artifact: { sizeBytes: bytes.length, hash: pack.adapter.sha256 }, publication };
    const model = { identity: entry.baseModelIdentity, id: pack.baseModel.modelId, availableAdapters: [entry] };
    const checkEvidence = () => ({ ready: Promise.resolve(), snapshot: () => ({ [entry.identity]: { status: 'passed' } }), close() {} });
    const sdk = { getAdapter: vi.fn(async () => ({ publication })).mockRejectedValueOnce(new TypeError('offline')) };
    const readCachedAdapter = vi.fn(async () => bytes), acquirePeerAdapter = vi.fn(), fetchImpl = vi.fn();
    const host = await openGovernedChatAdapters({ model, files: { readCachedAdapter, acquirePeerAdapter }, sdk,
      checkEvidence, fetchImpl, onAvailability: vi.fn(), retryMs: 5 });
    try {
      expect(host.states()).toEqual([]);
      await vi.waitFor(() => expect(host.states()).toEqual([{ identity: entry.identity, state: 'cached' }]));
      sdk.getAdapter.mockRejectedValueOnce(new TypeError('offline again'));
      await expect(host.authorize(entry.identity)).rejects.toThrow('offline');
      expect(host.states()).toEqual([]);
      expect(await host.authorize(entry.identity)).toEqual(entry);
      const signal = new AbortController().signal;
      expect(await host.acquire(entry, { signal })).toEqual(bytes);
      expect(readCachedAdapter).toHaveBeenCalledOnce();
      expect(acquirePeerAdapter).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
      sdk.getAdapter.mockResolvedValue({ publication: { ...publication, revoked: true } });
      await expect(host.acquire(entry, { signal })).rejects.toThrow();
      expect(host.states()).toEqual([]);
    } finally { host.close(); }
  });

  it('uses the pinned origin when a peer sends bad bytes and checks the origin bytes too', async () => {
    const { pack, bytes } = await buildPack(), { publication, requirement } = await publishPack(pack);
    const sdk = { getAdapter: async () => ({ publication }) };
    const bad = bytes.slice(); bad[0] ^= 1;
    const fetchFromPeer = createPublishedAdapterPeerFetcher({ sdk, acquirePeerAdapter: async () => ({ bytes: bad, sourcePeerId: 'wrong' }) });
    const fetchImpl = vi.fn(async () => new Response(bytes));
    const fetchFromOrigin = createPublishedAdapterOriginFetcher({ sdk, fetchImpl });
    const acquire = () => acquireAdapterForAssignment({ assignment: assignmentFor(requirement), registry: createAdapterRegistry(), fetchFromPeer, fetchFromOrigin });
    expect((await acquire()).acquisition).toMatchObject({ source: 'origin', sourcePeerId: null, adapterSha256: pack.adapter.sha256 });
    fetchImpl.mockResolvedValueOnce(new Response(bad));
    await expect(acquire()).rejects.toThrow('bytes do not match publication');
  });

  it('refuses a paid publication through cached, peer and origin assignment paths', async () => {
    const { pack, bytes } = await buildPack();
    const { publication, requirement } = await publishPack(pack);
    const artifact = { publication: { ...publication, answerFee: {} }, bytes };
    const assignment = assignmentFor(requirement);
    await expect(acquireAdapterForAssignment({ assignment, registry: { getArtifact: async () => artifact } }))
      .rejects.toThrow('funded execution');
    for (const port of ['fetchFromPeer', 'fetchFromOrigin']) {
      await expect(acquireAdapterForAssignment({ assignment, registry: createAdapterRegistry(), [port]: async () => artifact }))
        .rejects.toThrow('funded execution');
    }
  });

  it('lists exact-model publications and acquires verified origin bytes for browser providers', async () => {
    const { pack, bytes } = await buildPack();
    const { publication, requirement } = await publishPack(pack);
    const sdk = {
      listAdapters: vi.fn().mockResolvedValue({ publications: [publication] }),
      getAdapter: vi.fn().mockResolvedValue({ publication })
    };
    const publications = await listFetchableAdapterPublications({ sdk, model: LAUNCH_MODEL });
    expect(publications.map((candidate) => candidate.packHash)).toEqual([pack.packHash]);

    const fetchFromOrigin = createPublishedAdapterOriginFetcher({
      sdk,
      fetchImpl: vi.fn(async () => new Response(bytes))
    });
    const assignment = assignmentFor(requirement);
    const acquired = await acquireAdapterForAssignment({
      assignment,
      registry: createAdapterRegistry(),
      fetchFromOrigin
    });
    expect(Array.from(acquired.bytes)).toEqual(Array.from(bytes));
    expect(acquired.acquisition).toMatchObject({
      source: 'origin',
      packHash: requirement.packHash,
      adapterSha256: requirement.adapterSha256,
      bytes: bytes.byteLength
    });
  });

  it('binds promotion evidence and exact base-model compatibility', async () => {
    const { pack } = await buildPack();
    expect(await verifyAdapterPack(pack)).toMatchObject({ ok: true });
    const requirement = adapterRequirementFromPack(pack);
    expect(modelSupportsAdapterRequirement({
      ...LAUNCH_MODEL,
      adapterPacks: [{ ...requirement, state: 'active' }]
    }, requirement)).toBe(true);
    expect(modelSupportsAdapterRequirement({
      ...LAUNCH_MODEL,
      adapterPacks: [{ ...requirement, state: 'shadow' }]
    }, requirement)).toBe(false);

    const unpromoted = await sealAdapterPack({
      ...pack,
      promotion: { state: 'shadow', humanRequired: true }
    });
    expect((await verifyAdapterPack(unpromoted)).reasons).toContain('adapter pack is not promoted');
  });

  it('loads a promoted pack through the public Doppler LoRA surface', async () => {
    const { pack } = await buildPack();
    const loadLoRA = vi.fn().mockResolvedValue({ ok: true });
    const unloadLoRA = vi.fn().mockResolvedValue({ ok: true });
    const runtime = createDopplerRuntime({
      model: { ...LAUNCH_MODEL },
      runtime: { version: '0.4.10' },
      modelSession: {
        generate: vi.fn().mockResolvedValue({ outputText: 'adapted', tokenIds: [1] }),
        loadLoRA,
        unloadLoRA
      }
    });
    const active = await runtime.activateAdapterPack(pack, {
      source: pack.runtimeManifest,
      artifactSources: [{ source: 'peer', receiptHash: fakeHash('8') }]
    });
    expect(active).toMatchObject({
      packHash: pack.packHash,
      adapterSha256: pack.adapter.sha256,
      state: 'active'
    });
    expect(loadLoRA).toHaveBeenCalledWith(pack.runtimeManifest, {});
    expect(runtime.getModelInfo().adapterPacks).toEqual([active]);
    await runtime.deactivateAdapterPack();
    expect(unloadLoRA).toHaveBeenCalledOnce();
  });

  it('acquires peer bytes, activates Doppler, and receipts the exact source before execution', async () => {
    const { pack, bytes } = await buildPack();
    const { publication, requirement } = await publishPack(pack);
    const loadLoRA = vi.fn().mockResolvedValue({ ok: true });
    const runtime = createDopplerRuntime({
      model: { ...LAUNCH_MODEL },
      runtime: { version: '0.4.10' },
      modelSession: {
        encodeSequence: vi.fn(async (sequence, { assignment }) => {
          const output = {
          alphabet: 'amino_acid',
          tokens: Uint32Array.from({ length: TEST_PUBLIC_PROTEIN_SEQUENCE.length }, (_, index) => index % 33),
          includedTokenCount: TEST_PUBLIC_PROTEIN_SEQUENCE.length,
          pooledEmbedding: new Float32Array([0.25, -0.5, 0.75]),
          embeddingDim: 3,
          vocabSize: 33
          };
          return { ...output, receipt: await makeSyntheticSequenceReceipt({ assignment, sequence, output }) };
        }),
        loadLoRA,
        unloadLoRA: vi.fn().mockResolvedValue({ ok: true })
      }
    });
    const providerKeys = await createSigningKeyPair();
    const provider = createProviderClient({
      providerId: 'provider-adapter-peer',
      runtime,
      keyPair: providerKeys,
      identity: null,
      fetchAdapterFromPeer: vi.fn().mockResolvedValue({
        publication,
        bytes,
        transferReceipt: {
          schema: 'reploid.pool.adapter-acquisition/v1',
          source: 'peer',
          sourcePeerId: 'seeder-adapter-peer',
          packHash: requirement.packHash,
          adapterSha256: requirement.adapterSha256,
          bytes: bytes.byteLength,
          verifiedAt: '2026-07-18T00:00:00.000Z'
        }
      })
    });
    const requesterKeys = await createSigningKeyPair();
    const intent = await createSignedJobIntent({
      requesterId: 'requester-adapter-peer',
      requesterPublicKey: await exportPublicKey(requesterKeys.publicKey),
      privateKey: requesterKeys.privateKey,
      sequence: TEST_PUBLIC_PROTEIN_SEQUENCE,
      sequenceRequest: (await makePublicProteinJobFields()).sequenceRequest,
      modelRequirements: {
        modelId: LAUNCH_MODEL.modelId,
        modelHash: LAUNCH_MODEL.modelHash,
        manifestHash: LAUNCH_MODEL.manifestHash,
        runtime: LAUNCH_MODEL.runtime,
        backend: LAUNCH_MODEL.backend,
        adapter: requirement
      }
    });
    const advert = await provider.createPeerProviderAdvert({
      models: [{ ...LAUNCH_MODEL, adapterPacks: [requirement] }],
      availability: { acceptedPolicies: ['fastest_receipt'] }
    });
    const plan = await buildPeerAssignmentPlan({
      jobIntent: intent,
      providerAdverts: [advert]
    });
    expect(plan.ok).toBe(true);

    const result = await provider.executePeerAssignment(plan.assignment, {
      sequence: TEST_PUBLIC_PROTEIN_SEQUENCE
    });
    expect(loadLoRA).toHaveBeenCalledOnce();
    const [, loadOptions] = loadLoRA.mock.calls[0];
    expect(Array.from(new Uint8Array(await loadOptions.fetchUrl()))).toEqual(Array.from(bytes));
    expect(result.receipt.adapter).toMatchObject({
      packHash: requirement.packHash,
      publicationHash: requirement.publicationHash,
      adapterUseApprovalHash: plan.assignment.adapterUseApproval.approvalHash,
      state: 'active',
      artifactSources: [{
        source: 'peer',
        sourcePeerId: 'seeder-adapter-peer',
        packHash: requirement.packHash,
        adapterSha256: requirement.adapterSha256
      }]
    });

    const store = createPoolStore();
    store.registerProvider({
      providerId: plan.assignment.providerId,
      publicKey: provider.getPublicKey()
    });
    expect((await verifyReceipt({
      store,
      assignment: plan.assignment,
      receipt: result.receipt,
      ...result.execution
    })).accepted).toBe(true);
  });

  it('schedules adapter work only to a provider with the active exact pack', async () => {
    const { pack } = await buildPack();
    const requirement = adapterRequirementFromPack(pack);
    const store = createPoolStore();
    const runtimeProfile = {};
    store.registerProvider({
      providerId: 'provider-shadow',
      timestamp: new Date().toISOString(),
      models: [{ ...LAUNCH_MODEL, adapterPacks: [{ ...requirement, state: 'shadow' }] }],
      runtimeProfile,
      runtimeProfileHash: runtimeProfileHash(runtimeProfile),
      availability: { acceptedPolicies: ['fastest_receipt'] }
    });
    store.registerProvider({
      providerId: 'provider-active',
      timestamp: new Date().toISOString(),
      models: [{ ...LAUNCH_MODEL, adapterPacks: [{ ...requirement, state: 'active' }] }],
      runtimeProfile,
      runtimeProfileHash: runtimeProfileHash(runtimeProfile),
      availability: { acceptedPolicies: ['fastest_receipt'] }
    });
    const sequenceFields = await makePublicProteinJobFields();
    const job = store.createJob({
      requesterId: 'requester-unit',
      policyId: 'fastest_receipt',
      ...sequenceFields,
      modelRequirements: {
        ...LAUNCH_MODEL,
        sequenceRequest: sequenceFields.sequenceRequest,
        adapter: requirement
      },
      generationConfig: { ...DETERMINISTIC_GENERATION_CONFIG }
    });
    const result = await assignJob({ store, job, policy: getPolicy('fastest_receipt') });
    expect(result.ok).toBe(true);
    expect(result.assignment.providerId).toBe('provider-active');
    expect(result.assignment.adapter).toEqual(requirement);
  });

  it('keeps the same exact-pack gate in coordinator-free peer assignment', async () => {
    const { pack } = await buildPack();
    const { requirement } = await publishPack(pack);
    const requesterKeys = await createSigningKeyPair();
    const requesterPublicKey = await exportPublicKey(requesterKeys.publicKey);
    const providerKeys = await createSigningKeyPair();
    const providerPublicKey = await exportPublicKey(providerKeys.publicKey);
    const intent = await createSignedJobIntent({
      requesterId: 'requester-unit',
      requesterPublicKey,
      privateKey: requesterKeys.privateKey,
      sequence: TEST_PUBLIC_PROTEIN_SEQUENCE,
      sequenceRequest: (await makePublicProteinJobFields()).sequenceRequest,
      modelRequirements: {
        modelId: LAUNCH_MODEL.modelId,
        modelHash: LAUNCH_MODEL.modelHash,
        manifestHash: LAUNCH_MODEL.manifestHash,
        runtime: LAUNCH_MODEL.runtime,
        backend: LAUNCH_MODEL.backend,
        adapter: requirement
      }
    });
    const peerRuntimeProfileHash = await hashJson({});
    const makeAdvert = (providerId, state) => createSignedProviderAdvert({
      providerId,
      providerPublicKey,
      privateKey: providerKeys.privateKey,
      models: [{ ...LAUNCH_MODEL, adapterPacks: [{ ...requirement, state }] }],
      runtimeProfile: {},
      runtimeProfileHash: peerRuntimeProfileHash,
      availability: { acceptedPolicies: ['fastest_receipt'] }
    });
    const wrong = await createSignedProviderAdvert({
      providerId: 'provider-wrong',
      providerPublicKey,
      privateKey: providerKeys.privateKey,
      models: [{
        ...LAUNCH_MODEL,
        adapterPacks: [{ ...requirement, adapterSha256: fakeHash('9'), state: 'cached' }]
      }],
      runtimeProfile: {},
      runtimeProfileHash: peerRuntimeProfileHash,
      availability: { acceptedPolicies: ['fastest_receipt'] }
    });
    const active = await makeAdvert('provider-active', 'active');
    const plan = await buildPeerAssignmentPlan({
      jobIntent: intent,
      providerAdverts: [wrong, active]
    });
    expect(plan.ok).toBe(true);
    expect(plan.assignment.providerId).toBe('provider-active');
    expect(plan.assignment.adapter).toEqual(requirement);
  });

  it('binds the active adapter and promotion receipt into provider evidence', async () => {
    const { pack } = await buildPack();
    const { requirement } = await publishPack(pack);
    const requesterKeys = await createSigningKeyPair();
    const requesterPublicKey = await exportPublicKey(requesterKeys.publicKey);
    const sequenceFields = await makePublicProteinJobFields();
    const modelRequirements = {
      ...LAUNCH_MODEL,
      sequenceRequest: sequenceFields.sequenceRequest,
      adapter: requirement
    };
    const inputHash = sequenceFields.inputHash;
    const adapterUseApproval = await createAdapterUseApproval({
      adapterRequirement: requirement,
      requesterId: 'requester-unit',
      requesterPublicKey,
      privateKey: requesterKeys.privateKey,
      inputHash,
      modelRequirements
    });
    const assignment = {
      ...assignmentFor(requirement),
      policyId: 'fastest_receipt',
      inputHash,
      sequenceRequest: sequenceFields.sequenceRequest,
      sequenceRequestHash: sequenceFields.sequenceRequestHash,
      generationConfigHash: await hashJson(DETERMINISTIC_GENERATION_CONFIG),
      verificationLevel: 'signed_receipt',
      adapterUseApproval,
      model: {
        ...assignmentFor(requirement).model,
        requirements: modelRequirements
      }
    };
    const keys = await createSigningKeyPair();
    const publicKey = await exportPublicKey(keys.publicKey);
    const store = createPoolStore();
    store.registerProvider({ providerId: assignment.providerId, publicKey });
    const execution = await makeSequenceExecution({ assignment });
    const receipt = await signProviderReceipt(await buildPoolReceipt({
      assignment,
      provider: { providerId: assignment.providerId, publicKey },
      model: assignment.model,
      runtime: { runtime: 'doppler', version: '0.4.10', backend: 'browser-webgpu' },
      execution: {
        ...execution,
        adapter: {
          ...requirement,
          state: 'active',
          adapterUseApprovalHash: adapterUseApproval.approvalHash,
          artifactSources: [{
            source: 'peer',
            receiptHash: fakeHash('8'),
            packHash: requirement.packHash,
            adapterSha256: requirement.adapterSha256
          }]
        }
      }
    }), keys.privateKey);
    expect((await verifyReceipt({
      store,
      assignment,
      receipt,
      ...execution
    })).accepted).toBe(true);

    const wrongIdentity = await signProviderReceipt({
      ...receipt,
      adapter: { ...receipt.adapter, packHash: fakeHash('9') },
      providerSignature: null
    }, keys.privateKey);
    const rejected = await verifyReceipt({
      store,
      assignment,
      receipt: wrongIdentity,
      ...execution
    });
    expect(rejected.accepted).toBe(false);
    expect(rejected.reasons).toContain('receipt adapter packHash mismatch');

    const wrongConvertedBase = await signProviderReceipt({
      ...receipt,
      adapter: { ...receipt.adapter, baseConversionConfigDigest: fakeHash('9') },
      providerSignature: null
    }, keys.privateKey);
    const convertedBaseRejected = await verifyReceipt({
      store,
      assignment,
      receipt: wrongConvertedBase,
      ...execution
    });
    expect(convertedBaseRejected.accepted).toBe(false);
    expect(convertedBaseRejected.reasons)
      .toContain('receipt adapter baseConversionConfigDigest mismatch');
  });
});
