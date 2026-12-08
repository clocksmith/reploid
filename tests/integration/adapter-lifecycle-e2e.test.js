// @vitest-environment node
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import createPoolRouter from '../../server/pool/routes.js';
import { createPoolStore } from '../../server/pool/store.js';
import { DETERMINISTIC_GENERATION_CONFIG } from '../../server/pool/policy-router.js';
import {
  adapterRequirementFromPublication,
  createAdapterRevocation,
  createAdapterUseApproval,
  createSignedAdapterPublication,
} from '../../apps/poolday/pool/adapter-publication.js';
import { buildPromotedAdapterPack } from '../../shared/pool/adapter-pack.js';
import { createSigningKeyPair, exportPublicKey } from '../../shared/pool/inference-receipt.js';
import { LAUNCH_MODEL } from '../../shared/pool/model-contract.js';
import { createRoleDelegation, getDeviceRootIdentity } from '../../shared/pool/device-identity.js';
import { createSignedParticipationProfile } from '../../shared/pool/participation-profile.js';
import { makePublicProteinJobFields } from '../helpers/pool-sequence-fixture.js';

const fakeHash = (ch) => `sha256:${ch.repeat(64)}`;

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => {
    s.closeAllConnections?.();
    s.close(resolve);
  })));
});

async function startLivePoolServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  const store = createPoolStore();
  app.use('/pool', createPoolRouter({ store, allowUnauthenticatedLocal: true }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, store };
}

async function httpJson(baseUrl, route, { method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

async function makeIdentityClaims({ role, roleId, rolePublicKey, mode }) {
  const deviceIdentity = await getDeviceRootIdentity();
  const participationProfile = await createSignedParticipationProfile({
    preferences: { mode },
    deviceId: deviceIdentity.deviceId,
    devicePublicKey: deviceIdentity.publicKey,
    privateKey: deviceIdentity.keyPair.privateKey,
  });
  return {
    participationProfile,
    identityProof: await createRoleDelegation({
      deviceIdentity,
      role,
      roleId,
      rolePublicKey,
      capabilities: [role === 'provider' ? 'provide_inference' : 'request_inference'],
      participationProfileHash: participationProfile.profileHash,
    }),
  };
}

describe('Live HTTP adapter lifecycle E2E: approved -> published -> served -> revoked', () => {
  it('promotes, publishes, serves a job on a live Pool HTTP host, then revokes and refuses new jobs', async () => {
    const { baseUrl } = await startLivePoolServer();

    // 1. APPROVED: Build a sealed AdapterPack v2 from a human-promoted registry entry + real bytes.
    const adapterBytes = new TextEncoder().encode('live-e2e-promoted-adapter-safetensors-bytes');
    const pack = await buildPromotedAdapterPack({
      packId: 'live-e2e-adapter@1.0.0',
      version: '1.0.0',
      promotedEntry: {
        id: 'live-e2e-adapter',
        status: 'promoted',
        format: 'peft_safetensors',
        rank: 8,
        alpha: 16,
        targetModules: ['q_proj', 'v_proj'],
        promotion: { state: 'promoted', humanRequired: true },
      },
      adapterBytes,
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
      },
      distribution: {
        visibility: 'public',
        primaryOrigin: {
          provider: 'gcs',
          bucket: 'reploid-e2e-adapters',
          object: 'adapters/live-e2e-adapter/adapter_model.safetensors',
          generation: '1765200000000099',
        },
        preservationMirrors: [],
      },
      evidence: {
        dopplerIdentityReceiptHash: fakeHash('a'),
        dopplerParityReceiptHash: fakeHash('b'),
        selectionReceiptHash: fakeHash('c'),
        humanPromotionReceiptHash: fakeHash('d'),
      },
    });

    // 2. PUBLISHED: Sign publication and POST /pool/adapters on the live server.
    const publisherKeys = await createSigningKeyPair();
    const publisherPublicKey = await exportPublicKey(publisherKeys.publicKey);
    const publication = await createSignedAdapterPublication({
      pack,
      publisherId: 'publisher-live-e2e',
      publisherPublicKey,
      privateKey: publisherKeys.privateKey,
      visibility: 'public',
      capabilities: ['fault-recovery'],
    });
    const pubRes = await httpJson(baseUrl, '/pool/adapters', { method: 'POST', body: { publication } });
    expect(pubRes.status).toBe(201);

    const lookupRes = await httpJson(baseUrl, `/pool/adapters/${encodeURIComponent(pack.packHash)}`);
    expect(lookupRes.status).toBe(200);
    expect(lookupRes.body.publication.publicationHash).toBe(publication.publicationHash);

    // 3. SERVED: Register a live provider advertising this exact adapter, then submit an approved job.
    const requirement = adapterRequirementFromPublication(publication, { state: 'active' });
    const providerKeys = await createSigningKeyPair();
    const providerPublicKey = await exportPublicKey(providerKeys.publicKey);
    const providerIdentity = await makeIdentityClaims({
      role: 'provider',
      roleId: 'provider-live-e2e',
      rolePublicKey: providerPublicKey,
      mode: 'contribute',
    });
    const regRes = await httpJson(baseUrl, '/pool/providers/register', {
      method: 'POST',
      body: {
        providerId: 'provider-live-e2e',
        publicKey: providerPublicKey,
        ...providerIdentity,
        models: [{ ...LAUNCH_MODEL, adapterPacks: [requirement] }],
        availability: { acceptedPolicies: ['fastest_receipt'] },
      },
    });
    expect(regRes.status).toBe(200);

    const requesterKeys = await createSigningKeyPair();
    const requesterPublicKey = await exportPublicKey(requesterKeys.publicKey);
    const requesterIdentity = await makeIdentityClaims({
      role: 'requester',
      roleId: 'requester-live-e2e',
      rolePublicKey: requesterPublicKey,
      mode: 'request',
    });
    const seqFields = await makePublicProteinJobFields();
    const modelRequirements = {
      ...LAUNCH_MODEL,
      sequenceRequest: seqFields.sequenceRequest,
      adapter: { ...requirement, state: 'active' },
    };
    const approval = await createAdapterUseApproval({
      adapterRequirement: modelRequirements.adapter,
      requesterId: 'requester-live-e2e',
      requesterPublicKey,
      privateKey: requesterKeys.privateKey,
      inputHash: seqFields.inputHash,
      modelRequirements,
    });
    const jobPayload = {
      requesterId: 'requester-live-e2e',
      requesterPublicKey,
      ...requesterIdentity,
      inputKind: 'sequence',
      inputTransport: 'webrtc_datachannel',
      inputDisclosure: 'selected_providers_only',
      ...seqFields,
      policyId: 'fastest_receipt',
      modelRequirements,
      adapterUseApproval: approval,
      generationConfig: { ...DETERMINISTIC_GENERATION_CONFIG },
    };
    const jobRes = await httpJson(baseUrl, '/pool/jobs', { method: 'POST', body: jobPayload });
    expect(jobRes.status, JSON.stringify(jobRes.body)).toBe(200);
    expect(jobRes.body.assignment?.providerId).toBe('provider-live-e2e');

    // 4. REVOKED: Publisher revokes the adapter -> discovery returns 404 and new jobs are refused (400).
    const revocation = await createAdapterRevocation({
      publication,
      reason: 'superseded-in-live-e2e',
      privateKey: publisherKeys.privateKey,
    });
    const revRes = await httpJson(baseUrl, `/pool/adapters/${encodeURIComponent(pack.packHash)}/revoke`, {
      method: 'POST',
      body: { revocation },
    });
    expect(revRes.status).toBe(200);
    expect(revRes.body.publication.revoked).toBe(true);

    const afterRevokeLookup = await httpJson(baseUrl, `/pool/adapters/${encodeURIComponent(pack.packHash)}`);
    expect(afterRevokeLookup.status).toBe(404);

    const afterRevokeJob = await httpJson(baseUrl, '/pool/jobs', { method: 'POST', body: jobPayload });
    expect(afterRevokeJob.status).toBe(400);
    expect(afterRevokeJob.body.error).toContain('revoked');
  });
});
