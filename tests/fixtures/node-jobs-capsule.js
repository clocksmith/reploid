/** Tiny synthetic Doppler v2 recipe adapted from Doppler's capsule-v2-fixture. The signer exists for
 * one test only. No production signing authority, remote artifact source or physical GPU is used. */
import { buildCapsuleV2, buildCapsuleV3, getCapsuleIdentity, signCapsuleV2, signCapsuleV3,
  signCapsuleReleaseEvent, verifyCapsule } from 'dopplerx/host';
import * as api from 'dopplerx';
import { assertRunsOnNode } from '../../server/jobs/node-model-check.js';
import { createReploidDopplerRuntimeService } from '../../shared/infrastructure/doppler-runtime-service.js';
import { createLocalPackExecutor } from '../../shared/pool/local-pack-executor.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import data from './node-jobs-capsule.json' with { type: 'json' };

const artifactStore = { readArtifact: async ({ artifactId }) => Uint8Array.from(Buffer.from(data.artifacts[artifactId], 'base64')) };

export async function signedJobsCapsule({ version = 2, surface = 'node-webgpu', operation = 'generate' } = {}) {
  const recipe = structuredClone(data.recipe);
  recipe.targetPlans[0].qualification[0].surface = surface;
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const authority = 'reploid-test-only';
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const signer = { authority, publicKeyJwk, privateKeyJwk: await crypto.subtle.exportKey('jwk', keys.privateKey) };
  const capsule = version === 3 ? await signCapsuleV3(buildCapsuleV3(recipe), signer) : await signCapsuleV2(buildCapsuleV2(recipe), signer);
  const identity = getCapsuleIdentity(capsule);
  // Pinned by Doppler hashTargetPlan for each variant. Session opening checks the selected digest again.
  const digest = data.targetPlanDigests[surface];
  const model = {
    modelId: capsule.modelId, modelHash: identity.semanticRoot, manifestHash: identity.envelopeDigest,
    runtime: 'doppler', backend: 'browser-webgpu', runtimeVersion: api.DOPPLER_VERSION,
    workload: createPackOperationRegistry()[operation].workload, executionMode: 'complete_pack_browser',
    executablePack: { ...identity, requiredOperation: operation, artifacts: capsule.artifacts, acceptedTargetPlanDigests: [digest] },
    packSource: 'https://fixture.invalid/capsule.json', packOpenOptions: { trustedSigners: { [authority]: publicKeyJwk } }
  };
  if (version === 3) {
    const { schema, semanticRoot, envelopeDigest } = identity;
    const event = await signCapsuleReleaseEvent({ capsule: { schema, semanticRoot, envelopeDigest }, release: recipe.release,
      sequence: 1, previousEventDigest: null, issuedAtUtc: new Date(Date.now() - 60000).toISOString(),
      expiresAtUtc: new Date(Date.now() + 300000).toISOString(), action: 'eligible', migratedFrom: null, nextSigner: null }, signer);
    model.application = recipe.release.application;
    model.packOpenOptions.releaseEvents = [event];
    model.packOpenOptions.releaseTrustedSigners = { [authority]: publicKeyJwk };
    model.packOpenOptions.releasePolicy = { minimumSequence: 1 };
  }
  // Stand in for the release's offline pinning step. Doppler checks the signature and all local artifact bytes.
  async function assertRunsHere(selected) {
    const options = { ...model.packOpenOptions, artifactStore };
    if (version === 3) options.releasePolicy = { ...options.releasePolicy,
      now: new Date().toISOString(), checkpoint: { sequence: 0, digest: null } };
    const verified = await verifyCapsule(capsule, options);
    const [plan] = verified.capsule.targetPlans;
    assertRunsOnNode(selected, new Map([[digest, {
      modelId: verified.capsule.modelId, envelopeDigest: verified.identity.envelopeDigest, qualification: plan.qualification
    }]]));
  }
  return { capsule, model, assertRunsHere };
}

// Doppler opens the signed capsule again and produces real operation receipts over synthetic logits.
export function capsuleExecutor(capsule, prepareRelease) {
  const runtime = createReploidDopplerRuntimeService({ loadModule: async () => api, expectedVersion: api.DOPPLER_VERSION });
  const device = {
    getDevice: () => ({ limits: { maxBufferSize: 1024 }, createBuffer: () => ({ destroy() {} }),
      createCommandEncoder() {}, queue: { writeBuffer() {} } }),
    getProfile: () => ({ surface: 'node-webgpu', hasF16: false, hasSubgroups: false, maxBufferSize: 1024 })
  };
  const programFactory = async () => ({
    executionGraphHash: capsule.program.executionGraphHash,
    tokenize: () => [0, 2], decodeTokens: ids => ids.join(''),
    createIncrementalDecoder: () => ({ push: id => String(id), pendingText: () => '', finish: () => '' }),
    getTokenContract: () => ({}), reset() {}, getActiveAdapterIdentity: () => null,
    async executePhase() { return { logits: new Float32Array([3, 2, 1]) }; },
    releaseStepResult() {}, close() {}
  });
  // The injected-port entry takes session options under "session". The production compat host takes them directly.
  const service = { ...runtime, openCapsule: ({ scope, options }) => runtime.openCapsule({
    scope, source: capsule, options: { trustedSigners: options.trustedSigners, artifactStore, device, programFactory, session: options }
  }) };
  return { service, executor: createLocalPackExecutor({ service, prepareRelease }) };
}
