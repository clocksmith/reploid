#!/usr/bin/env node

import fs from 'fs';
import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import ignore from 'ignore';
import { BROWSER_ROOTS, rootOf } from '../server/browser-roots.js';
import { POOL_CONFIG, POOL_CONFIG_HASH, POOL_CONFIG_VERSION, validatePoolConfig } from '../server/pool/config.js';
import { buildCoordinatorRuntimeBundle } from '../server/pool/release-identity.js';
import { hashJson } from '../server/pool/hash.js';
import { LAUNCH_MODEL, MODEL_CATALOG } from '../shared/pool/model-contract.js';
import { validateModelPromotionEvidence } from '../apps/poolday/pool/model-promotion.js';
import {
  validateDopplerExecutionManifestShape,
  validateModelArtifactCorsPolicy,
  validateModelArtifactManifestShape,
  verifyModelArtifactCorsDelivery,
  verifyModelArtifactManifest,
  verifyModelArtifactRangeDelivery
} from '../shared/pool/model-artifacts.js';
import { verifyReploidCriticalUserJourneys } from './verify-reploid-critical-user-journeys.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.join(__dirname, '..');

const args = new Set(process.argv.slice(2));
const valueArg = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
};

const allowPlaceholders = args.has('--allow-placeholders');
const deploymentUrl = valueArg('--url') || process.env.REPLOID_POOL_DEPLOYMENT_URL || null;
const verifyArtifact = args.has('--verify-artifact') || !!deploymentUrl;
// Active aggregate-quota exhaustion is a separate, bounded operator opt-in.
const probeAddressRateLimit = args.has('--probe-address-rate-limit');
const MAX_ADDRESS_PROBE_REQUESTS = 1000;
const MAX_ADDRESS_PROBE_WINDOW_MS = 60000;
const envPath = valueArg('--env')
  ? path.resolve(valueArg('--env'))
  : path.join(repoRoot, 'deploy', 'env.production.json');

const fail = (reasons) => {
  console.error('Pool production verification failed:');
  for (const reason of reasons) console.error(`- ${reason}`);
  process.exit(1);
};

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const readText = (filePath) => fs.readFileSync(filePath, 'utf8');
const statusDirectory = path.join(repoRoot, 'docs', 'status');
const artifactCorsPolicyPath = path.join(repoRoot, 'deploy', 'model-artifact-cors.json');

const readPromotionReceipt = (receiptPath, label, reasons) => {
  const source = String(receiptPath || '').trim();
  if (!source) {
    reasons.push(`${label} receipt path is required`);
    return null;
  }
  const resolved = path.resolve(repoRoot, source);
  const relativeToStatus = path.relative(statusDirectory, resolved);
  if (relativeToStatus.startsWith('..') || path.isAbsolute(relativeToStatus)) {
    reasons.push(`${label} receipt must be stored under docs/status`);
    return null;
  }
  if (!fs.existsSync(resolved)) {
    reasons.push(`${label} receipt does not exist: ${source}`);
    return null;
  }
  try {
    return readJson(resolved);
  } catch (error) {
    reasons.push(`${label} receipt is not valid JSON: ${source} (${error.message})`);
    return null;
  }
};

const checkEnabledModelPromotionEvidence = () => {
  const reasons = [];
  for (const model of MODEL_CATALOG.filter((entry) => entry.enabled !== false)) {
    const admission = model.admission || {};
    const browserQualificationRecord = admission.browserWebGpu === 'qualified'
      ? readPromotionReceipt(admission.browserQualificationReceipt, `${model.modelId} browser qualification`, reasons)
      : null;
    const scientificFitnessRecord = admission.scientificFitness === 'qualified'
      ? readPromotionReceipt(admission.scientificFitnessReceipt, `${model.modelId} scientific fitness`, reasons)
      : null;
    const scientificEvaluationRecord = scientificFitnessRecord
      ? readPromotionReceipt(
        scientificFitnessRecord.evaluation?.receiptPath,
        `${model.modelId} frozen scientific evaluation`,
        reasons
      )
      : null;
    if (scientificEvaluationRecord
      && scientificFitnessRecord.evaluation?.receiptHash !== hashJson(scientificEvaluationRecord)) {
      reasons.push(`${model.modelId} frozen scientific evaluation receipt hash does not match its persisted content`);
    }
    const dnaLane = admission.dnaLane || {};
    const dnaAdmissionRecords = {
      privacy: dnaLane.privacy === 'qualified'
        ? readPromotionReceipt(dnaLane.privacyReceipt, `${model.modelId} DNA privacy`, reasons)
        : null,
      referenceCoordinates: dnaLane.referenceCoordinates === 'qualified'
        ? readPromotionReceipt(dnaLane.referenceCoordinateReceipt, `${model.modelId} DNA reference coordinates`, reasons)
        : null,
      scientificFitness: dnaLane.scientificFitness === 'qualified'
        ? readPromotionReceipt(dnaLane.scientificFitnessReceipt, `${model.modelId} DNA scientific fitness`, reasons)
        : null,
      licensing: dnaLane.licensing === 'approved'
        ? readPromotionReceipt(dnaLane.licensingReceipt, `${model.modelId} DNA licensing`, reasons)
        : null,
      productUse: dnaLane.productUse === 'admitted'
        ? readPromotionReceipt(dnaLane.productUseReceipt, `${model.modelId} DNA product use`, reasons)
        : null
    };
    const validation = validateModelPromotionEvidence({
      model,
      modelCatalog: MODEL_CATALOG,
      launchModel: LAUNCH_MODEL,
      browserQualificationRecord,
      scientificFitnessRecord,
      scientificEvaluationRecord,
      dnaAdmissionRecords
    });
    reasons.push(...validation.reasons.map((reason) => `${model.modelId} promotion evidence: ${reason}`));
  }
  return reasons;
};
const findBundledModelBytes = (directory, relative = '') => {
  const ignored = new Set(['.git', 'node_modules', 'test-results', 'playwright-report']);
  const results = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const childRelative = path.join(relative, entry.name);
    const childPath = path.join(directory, entry.name);
    if (entry.isDirectory()) results.push(...findBundledModelBytes(childPath, childRelative));
    else if (/\.(?:bin|safetensors|gguf|onnx)$/i.test(entry.name)) results.push(childRelative);
  }
  return results;
};

const requiredRuntimeEnv = [
  'NODE_ENV',
  'POOL_BACKEND_ONLY',
  'POOL_STORE',
  'POOL_VERIFY_FIREBASE_AUTH',
  'POOL_REQUIRE_FIREBASE_AUTH',
  'POOL_JSON_LIMIT',
  'POOL_RESEARCH_JSON_LIMIT',
  'REPLOID_ADAPTER_GCS_SIGNED_URLS',
  'REPLOID_ADAPTER_SIGNED_URL_TTL_MS',
  'REPLOID_POOL_MODEL_BASE_URL',
  'REPLOID_DOPPLER_MODULE_URL',
  'REPLOID_DOPPLER_STORAGE_MODULE_URL',
  'REPLOID_DOPPLER_KERNEL_BASE_URL',
  'REPLOID_TURN_HOST',
  'REPLOID_TURN_CREDENTIAL_TTL_SECONDS'
];

const requiredRewrites = [
  '/pool/policies',
  '/pool/config',
  '/pool/rtc-config',
  '/pool/status',
  '/pool/metrics',
  '/pool/deployment/check',
  '/pool/providers/**',
  '/pool/adapters',
  '/pool/adapters/**',
  '/pool/adapter-canaries',
  '/pool/adapter-canaries/**',
  '/pool/jobs',
  '/pool/jobs/**',
  '/pool/assignments/**',
  '/pool/receipts/**',
  '/pool/research/**',
  '/pool/audits/**',
  '/pool/points/**',
  '/pool/reputation/**',
  '/pool/peer/**',
  '/',
  '/ask',
  '/compute',
  '/records',
  '/room-1',
  '/history',
  '/network',
  '/zero',
  '/x'
];

const checkLocalFiles = () => {
  const reasons = [];
  const configValidation = validatePoolConfig();
  if (!configValidation.ok) reasons.push(...configValidation.reasons.map((reason) => `pool config: ${reason}`));
  try {
    const corsValidation = validateModelArtifactCorsPolicy(readJson(artifactCorsPolicyPath));
    if (!corsValidation.ok) reasons.push(...corsValidation.reasons.map((reason) => `model artifact CORS: ${reason}`));
  } catch (error) {
    reasons.push(`model artifact CORS policy is not valid JSON: ${error.message}`);
  }
  reasons.push(...checkEnabledModelPromotionEvidence());
  if (POOL_CONFIG.claim !== 'receipt-backed, audit-backed, reputation-backed, policy-controlled browser inference') {
    reasons.push('pool config claim is not the approved trust language');
  }
  const firebaseConfig = readJson(path.join(repoRoot, 'firebase.json'));
  const hosting = Array.isArray(firebaseConfig.hosting) ? firebaseConfig.hosting[0] : firebaseConfig.hosting;
  if (Object.keys(firebaseConfig).some(key => key !== 'hosting')) {
    reasons.push('firebase.json must deploy only Firebase Hosting');
  }
  const firebaseRoots = [...BROWSER_ROOTS, hosting.public];
  const cloudBuild = ignore().add(readText(path.join(repoRoot, '.gcloudignore')));
  const bundledModelBytes = findBundledModelBytes(repoRoot).filter(file =>
    rootOf(file, firebaseRoots) || !cloudBuild.ignores(file));
  if (bundledModelBytes.length > 0) {
    reasons.push(`model bytes must stay outside Firebase Hosting and Cloud Run source: ${bundledModelBytes.join(', ')}`);
  }
  for (const model of MODEL_CATALOG.filter((entry) => entry.enabled !== false)) {
    const artifactBaseUrl = String(model.artifactPolicy?.baseUrl || '').trim();
    if (!/^https:\/\//.test(artifactBaseUrl)) {
      reasons.push(`${model.modelId} artifactPolicy.baseUrl must use external HTTPS delivery`);
    }
    if (model.artifactPolicy?.transport !== 'offloaded_content_addressed') {
      reasons.push(`${model.modelId} artifact transport must remain offloaded_content_addressed`);
    }
  }
  if (!POOL_CONFIG.stateModes?.modes?.[POOL_CONFIG.stateModes?.activeModeId]?.appendOnlyCollections?.includes('pool_events')) {
    reasons.push('active state mode must declare pool_events append-only collection');
  }
  for (const forbidden of ['trustless', 'hardware-attested', 'guaranteed honest GPU execution']) {
    if (!POOL_CONFIG.forbiddenClaims?.includes(forbidden)) reasons.push(`forbidden claim missing: ${forbidden}`);
  }

  const envConfig = readJson(envPath);
  for (const key of requiredRuntimeEnv) {
    const value = String(envConfig.runtimeEnv?.[key] || '').trim();
    if (!value) reasons.push(`runtime env missing: ${key}`);
    if (!allowPlaceholders && value.startsWith('<required-')) reasons.push(`runtime env placeholder not replaced: ${key}`);
  }
  if (envConfig.runtimeEnv?.POOL_STORE !== 'firestore') reasons.push('POOL_STORE must be firestore for production');
  if (envConfig.runtimeEnv?.POOL_VERIFY_FIREBASE_AUTH !== 'true') reasons.push('POOL_VERIFY_FIREBASE_AUTH must be true');
  if (envConfig.runtimeEnv?.POOL_REQUIRE_FIREBASE_AUTH !== 'true') reasons.push('POOL_REQUIRE_FIREBASE_AUTH must be true');
  if (envConfig.runtimeEnv?.REPLOID_ADAPTER_GCS_SIGNED_URLS !== 'true') {
    reasons.push('REPLOID_ADAPTER_GCS_SIGNED_URLS must be true');
  }
  const adapterSignedUrlTtlMs = Number(envConfig.runtimeEnv?.REPLOID_ADAPTER_SIGNED_URL_TTL_MS);
  if (!Number.isInteger(adapterSignedUrlTtlMs) || adapterSignedUrlTtlMs <= 0 || adapterSignedUrlTtlMs > 900000) {
    reasons.push('REPLOID_ADAPTER_SIGNED_URL_TTL_MS must be an integer between 1 and 900000');
  }
  if (envConfig.browserEnv?.REPLOID_DOPPLER_MODULE_URL !== POOL_CONFIG.browserRuntime?.dopplerModuleUrl) {
    reasons.push('browserEnv REPLOID_DOPPLER_MODULE_URL must match pool config browserRuntime.dopplerModuleUrl');
  }
  if (envConfig.browserEnv?.REPLOID_DOPPLER_STORAGE_MODULE_URL !== POOL_CONFIG.browserRuntime?.dopplerStorageModuleUrl) {
    reasons.push('browserEnv REPLOID_DOPPLER_STORAGE_MODULE_URL must match pool config browserRuntime.dopplerStorageModuleUrl');
  }
  if (envConfig.browserEnv?.REPLOID_DOPPLER_KERNEL_BASE_URL !== POOL_CONFIG.browserRuntime?.dopplerKernelBaseUrl) {
    reasons.push('browserEnv REPLOID_DOPPLER_KERNEL_BASE_URL must match pool config browserRuntime.dopplerKernelBaseUrl');
  }
  if (envConfig.browserEnv?.REPLOID_POOL_MODEL_BASE_URL !== POOL_CONFIG.browserRuntime?.modelBaseUrl) {
    reasons.push('browserEnv REPLOID_POOL_MODEL_BASE_URL must match pool config browserRuntime.modelBaseUrl');
  }
  if (envConfig.runtimeEnv?.REPLOID_DOPPLER_MODULE_URL !== POOL_CONFIG.browserRuntime?.dopplerModuleUrl) {
    reasons.push('runtime env REPLOID_DOPPLER_MODULE_URL must match pool config browserRuntime.dopplerModuleUrl');
  }
  if (envConfig.runtimeEnv?.REPLOID_DOPPLER_STORAGE_MODULE_URL !== POOL_CONFIG.browserRuntime?.dopplerStorageModuleUrl) {
    reasons.push('runtime env REPLOID_DOPPLER_STORAGE_MODULE_URL must match pool config browserRuntime.dopplerStorageModuleUrl');
  }
  if (envConfig.runtimeEnv?.REPLOID_DOPPLER_KERNEL_BASE_URL !== POOL_CONFIG.browserRuntime?.dopplerKernelBaseUrl) {
    reasons.push('runtime env REPLOID_DOPPLER_KERNEL_BASE_URL must match pool config browserRuntime.dopplerKernelBaseUrl');
  }
  if (envConfig.runtimeEnv?.REPLOID_POOL_MODEL_BASE_URL !== POOL_CONFIG.browserRuntime?.modelBaseUrl) {
    reasons.push('runtime env REPLOID_POOL_MODEL_BASE_URL must match pool config browserRuntime.modelBaseUrl');
  }

  const rewriteSources = new Set((hosting?.rewrites || []).map((rewrite) => rewrite.source));
  for (const source of requiredRewrites) {
    if (!rewriteSources.has(source)) reasons.push(`firebase rewrite missing: ${source}`);
  }

  const indexes = readJson(path.join(repoRoot, 'deploy', 'firestore.indexes.json'));
  const hasAssignmentIndex = indexes.indexes?.some((index) => (
    index.collectionGroup === 'assignments'
    && JSON.stringify(index.fields) === JSON.stringify([
      { fieldPath: 'providerId', order: 'ASCENDING' },
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'createdAt', order: 'ASCENDING' },
      { fieldPath: 'assignmentId', order: 'ASCENDING' }
    ])
  ));
  const hasPeerRoomIndex = indexes.indexes?.some((index) => (
    index.collectionGroup === 'peer_room_messages'
    && index.fields?.some((field) => field.fieldPath === 'roomId')
    && index.fields?.some((field) => field.fieldPath === 'createdAt')
  ));
  if (!hasAssignmentIndex) {
    reasons.push('Firestore deterministic assignments providerId/status/createdAt/assignmentId index missing');
  }
  if (!hasPeerRoomIndex) reasons.push('Firestore peer_room_messages roomId/createdAt index missing');

  const cloudRunYaml = readText(path.join(repoRoot, 'deploy', 'cloud-run-service.yaml'));
  for (const key of requiredRuntimeEnv) {
    if (!cloudRunYaml.includes(`name: ${key}`)) reasons.push(`Cloud Run YAML missing env: ${key}`);
  }
  if (!cloudRunYaml.includes(`value: "${POOL_CONFIG.browserRuntime?.dopplerModuleUrl}"`)) {
    reasons.push('Cloud Run YAML Doppler module URL differs from pool config');
  }
  if (!cloudRunYaml.includes(`value: "${POOL_CONFIG.browserRuntime?.dopplerKernelBaseUrl}"`)) {
    reasons.push('Cloud Run YAML Doppler kernel base URL differs from pool config');
  }
  if (!cloudRunYaml.includes(`value: "${POOL_CONFIG.browserRuntime?.modelBaseUrl}"`)) {
    reasons.push('Cloud Run YAML model base URL differs from pool config');
  }
  if (!cloudRunYaml.includes('containerConcurrency: 80')) reasons.push('Cloud Run containerConcurrency not set to 80');

  const cloudBuildYaml = readText(path.join(repoRoot, 'deploy', 'cloudbuild.yaml'));
  if (!cloudBuildYaml.includes('scripts/print-pool-env.js deploy/env.production.json')) {
    reasons.push('Cloud Build does not use print-pool-env placeholder guard');
  }
  if (!cloudBuildYaml.includes('--set-secrets REPLOID_TURN_SHARED_SECRET=reploid-turn-shared-secret:latest')) {
    reasons.push('Cloud Build does not bind the TURN shared secret from Secret Manager');
  }
  if (!cloudBuildYaml.includes('REPLOID_RELEASE_SOURCE_REVISION=$COMMIT_SHA')) {
    reasons.push('Cloud Build does not expose the exact commit revision to Cloud Run');
  }
  if (!cloudBuildYaml.includes('${_IMAGE}:$COMMIT_SHA')) {
    reasons.push('Cloud Build does not build and deploy a commit-tagged image');
  }
  if (/gcloud run deploy[\s\S]*--image[^\n]+:latest/.test(cloudBuildYaml)) {
    reasons.push('Cloud Build deploys a mutable latest image');
  }
  if (cloudRunYaml.includes('reploid-pool:latest')) {
    reasons.push('Cloud Run service template uses a mutable latest image');
  }

  return reasons;
};

const checkDeploymentUrl = async (baseUrl) => {
  if (!baseUrl) return [];
  const reasons = [];
  const normalized = String(baseUrl).replace(/\/+$/, '');
  const localSourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8'
  }).trim();
  const localRuntimeBundle = await buildCoordinatorRuntimeBundle();
  const getJson = async (pathName) => {
    const response = await fetch(`${normalized}${pathName}`);
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`${pathName} returned ${response.status}`);
    return payload;
  };
  try {
    const deployment = await getJson('/pool/deployment/check');
    if (deployment.ok !== true) reasons.push('/pool/deployment/check did not return ok=true');
    if (deployment.configVersion !== POOL_CONFIG_VERSION) reasons.push('deployed configVersion differs from local config');
    if (deployment.configHash !== POOL_CONFIG_HASH) reasons.push('deployed configHash differs from local config');
    if (deployment.release?.sourceRevision !== localSourceRevision) reasons.push('deployed backend source revision differs from local HEAD');
    if (deployment.release?.sourceRevisionValid !== true) reasons.push('deployed backend source revision is invalid');
    if (deployment.release?.imageBoundToSourceRevision !== true) reasons.push('deployed backend image is not bound to its source revision');
    if (deployment.release?.runtimeBundleHash !== localRuntimeBundle.runtimeBundleHash) reasons.push('deployed backend runtime bytes differ from local runtime bytes');
    if (!deployment.release?.platformRevision) reasons.push('deployed backend platform revision is missing');
    if (deployment.store?.mode !== 'firestore') reasons.push('deployed store mode is not firestore');
    const auth = deployment.identity?.serverAuth;
    if (auth?.protectedDefault !== 'authentication-required' || auth.verifierConfigured !== true
      || !Array.isArray(auth.publicExceptions) || auth.localDevelopment?.configured !== false) {
      reasons.push('deployed auth policy must protect default routes, describe public exceptions, and disable local bypass');
    }
    if (deployment.store?.commitReveal?.supported !== true) reasons.push('deployed commit-reveal store support is not true');
    if (deployment.store?.adapterDelivery?.configured !== true) reasons.push('deployed private adapter signer is not configured');
    if (deployment.store?.rateLimit?.distributed !== true) reasons.push('deployed rate limiting is not Firestore-backed');
    if (deployment.store?.turn?.configured !== true) reasons.push('deployed TURN relay is not configured');
  } catch (error) {
    reasons.push(`deployment readiness fetch failed: ${error.message}`);
  }
  try {
    const config = await getJson('/pool/config');
    if (config.configHash !== POOL_CONFIG_HASH) reasons.push('/pool/config hash differs from local config');
  } catch (error) {
    reasons.push(`deployment config fetch failed: ${error.message}`);
  }
  if (!probeAddressRateLimit) {
    console.log('Address rate-limit exhaustion probe not run; opt in with --probe-address-rate-limit. Reported policy is not runtime qualification.');
    return reasons;
  }
  try {
    // Anonymous status requests consume aggregate address admission, not the
    // individual authenticated quota. Caller labels must not create new buckets.
    const { maxRequests, windowMs: bucketMs } = POOL_CONFIG.admission.rateLimits.address.control;
    if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests + 1 > MAX_ADDRESS_PROBE_REQUESTS
      || !Number.isSafeInteger(bucketMs) || bucketMs < 1 || bucketMs > MAX_ADDRESS_PROBE_WINDOW_MS) {
      throw new Error('configured address quota exceeds the bounded manual probe allowance');
    }
    const bucketPhase = Date.now() % bucketMs;
    if (bucketPhase > 1000) {
      await new Promise(resolve => setTimeout(resolve, bucketMs + 50 - bucketPhase));
    }
    const startedWindow = Math.floor(Date.now() / bucketMs);
    const responses = await Promise.all(
      Array.from({ length: maxRequests + 1 }, (_, index) => fetch(`${normalized}/pool/status`, {
        headers: { 'x-reploid-client-id': `untrusted-probe-${index}` },
        signal: AbortSignal.timeout(bucketMs)
      }))
    );
    const accepted = responses.filter(response => response.ok).length;
    const limited = responses.filter(response => response.status === 429).length;
    const unexpected = responses.filter(response => !response.ok && response.status !== 429);
    if (Math.floor(Date.now() / bucketMs) !== startedWindow) {
      reasons.push('deployment address-limit probe crossed its window; boundedness observation is inconclusive');
    } else if (accepted > maxRequests || limited < 1 || unexpected.length > 0) {
      reasons.push(`deployed address-limit probe exceeded its declared bound or lacked a 429 (${accepted} accepted, ${limited} limited, ${unexpected.length} unexpected)`);
    }
    // Other callers can consume this shared address allowance. This probe checks
    // its upper bound, not availability, ten-user capacity or operational tuning.

  } catch (error) {
    reasons.push(`deployment rate-limit probe failed: ${error.message}`);
  }
  return reasons;
};

const checkDirectFirestoreAccess = async () => {
  if (!deploymentUrl) return [];
  const envConfig = readJson(envPath);
  const projectId = String(envConfig.projectId || '').trim();
  if (!projectId) return ['production projectId is missing for direct Firestore denial proof'];
  const probeId = `reploid_release_probe_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/pool_release_probes/${probeId}`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (response.status !== 401 && response.status !== 403) {
      return [`direct unauthenticated Firestore read was not denied (received ${response.status})`];
    }
    return [];
  } catch (error) {
    return [`direct Firestore denial probe failed: ${error.message}`];
  }
};

const checkEnabledModelArtifacts = async () => {
  if (!verifyArtifact) return [];
  const reasons = [];
  for (const model of MODEL_CATALOG.filter((entry) => entry.enabled !== false)) {
    try {
      const manifestResult = await verifyModelArtifactManifest({
        model,
        baseUrl: model.artifactPolicy?.baseUrl || POOL_CONFIG.browserRuntime?.modelBaseUrl,
        fetchImpl: (url, options = {}) => fetch(url, {
          ...options,
          signal: AbortSignal.timeout(30000)
        })
      });
      const packageShape = validateModelArtifactManifestShape(manifestResult.manifest, model);
      if (!packageShape.ok) {
        reasons.push(...packageShape.reasons.map((reason) => `${model.modelId} artifact: ${reason}`));
      }
      if (model.runtime === 'doppler') {
        const executionShape = validateDopplerExecutionManifestShape(manifestResult.manifest);
        if (!executionShape.ok) {
          reasons.push(...executionShape.reasons.map((reason) => `${model.modelId} artifact: ${reason}`));
        }
      }
      await verifyModelArtifactRangeDelivery({
        model,
        baseUrl: model.artifactPolicy?.baseUrl || POOL_CONFIG.browserRuntime?.modelBaseUrl,
        manifestResult,
        fetchImpl: (url, options = {}) => fetch(url, {
          ...options,
          signal: AbortSignal.timeout(30000)
        })
      });
      await verifyModelArtifactCorsDelivery({
        model,
        baseUrl: model.artifactPolicy?.baseUrl || POOL_CONFIG.browserRuntime?.modelBaseUrl,
        manifestResult,
        fetchImpl: (url, options = {}) => fetch(url, {
          ...options,
          signal: AbortSignal.timeout(30000)
        })
      });
    } catch (error) {
      reasons.push(`${model.modelId} artifact verification failed: ${error.message}`);
    }
  }
  return reasons;
};

const reasons = [
  ...checkLocalFiles(),
  ...await verifyReploidCriticalUserJourneys(),
  ...await checkDeploymentUrl(deploymentUrl),
  ...await checkDirectFirestoreAccess(),
  ...await checkEnabledModelArtifacts()
];

if (reasons.length > 0) fail(reasons);

console.log(`Pool production verification passed for ${POOL_CONFIG_VERSION} ${POOL_CONFIG_HASH}`);
