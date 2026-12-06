/**
 * Prepare a catalog entry for a LoRA adapter trained against one catalog base model.
 * It hashes the PEFT safetensors bytes, computes the Doppler execution identity with the pinned
 * Doppler loader (no GPU), binds the entry to the base model's exact artifact identity and prints
 * the `availableAdapters` entry. It does not train, upload, serve or evaluate; `evaluation` stays
 * null until a verified receipt exists. See docs/adapters.md.
 *
 *   node scripts/prepare-adapter-entry.js --base <catalog model id> --file <adapter_model.safetensors>
 *     --weights-url <immutable https URL of the same bytes> --id <adapter id> --name <display name> --version <x.y.z>
 *     [--config <adapter_config.json>] [--base-revision <40-hex>] [--layout peft|native]
 *     [--purpose <text> --purpose-source publisher|owner --purpose-url <url>]
 *     [--out <entry.json>]
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadLoRAFromManifest, parseLoRATensorName } from 'dopplerx/training';
import { resolveServedFile } from '../server/browser-roots.js';

const fail = message => { throw new Error(message); };
const HEX40_RE = /^[a-f0-9]{40}$/i;
const FIXED_LOOP_LORA_MODULES = ['k_proj', 'o_gate_proj', 'o_proj', 'q_proj', 'v_proj'];
const ATTENTION_LORA_MODULES = ['k_proj', 'o_proj', 'q_proj', 'v_proj'];
const LINEAR_ATTENTION_LORA_MODULES = ['in_proj_a', 'in_proj_b', 'in_proj_qkv', 'in_proj_z', 'out_proj'];
const DENSE_FFN_LORA_MODULES = ['down_proj', 'gate_proj', 'gate_up_proj', 'up_proj'];

const nonEmptyText = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

function normalizeHex40(value) {
  const text = nonEmptyText(value);
  return text && HEX40_RE.test(text) ? text.toLowerCase() : null;
}

function parseCheckpointReference(value) {
  const text = nonEmptyText(value);
  if (!text) return { sourceRepo: null, sourceRevision: null };
  const snapshotMatch = text.match(/models--([A-Za-z0-9._-]+)--([A-Za-z0-9._-]+)\/snapshots\/([a-f0-9]{40})(?:\/|$)/i);
  if (snapshotMatch) {
    return { sourceRepo: `${snapshotMatch[1]}/${snapshotMatch[2]}`, sourceRevision: snapshotMatch[3].toLowerCase() };
  }
  const hfUrlMatch = text.match(/^https:\/\/huggingface\.co\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/(?:tree|resolve|commit)\/([a-f0-9]{40})(?:\/|$)/i);
  if (hfUrlMatch) {
    return { sourceRepo: hfUrlMatch[1], sourceRevision: hfUrlMatch[2].toLowerCase() };
  }
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(text)) {
    return { sourceRepo: text, sourceRevision: null };
  }
  return { sourceRepo: null, sourceRevision: null };
}

/** Extract source repo and pinned 40-hex commit revision from a catalog base model manifest. */
export function extractBaseSourceIdentity(baseManifest) {
  const identity = baseManifest?.artifactIdentity || {};
  let sourceRepo = nonEmptyText(identity.sourceRepo);
  let sourceRevision = normalizeHex40(identity.sourceRevision);
  for (const candidate of [identity.sourceCheckpointId, baseManifest?.metadata?.source]) {
    const parsed = parseCheckpointReference(candidate);
    sourceRepo ||= parsed.sourceRepo;
    sourceRevision ||= parsed.sourceRevision;
  }
  return { sourceRepo, sourceRevision };
}

const isFixedLoopManifest = manifest => (
  manifest.inference?.loop?.kind === 'fixed-loop' || manifest.inference?.chatTemplate?.type === 'inkling2'
);

const usesLinearAttention = manifest => (
  Boolean(manifest.architecture?.linearNumKeyHeads)
  || (manifest.inference?.layerPattern?.layerTypes || []).includes('linear_attention')
);

const isMoEManifest = manifest => (
  (manifest.moeConfig?.numExperts ?? 0) > 0 || (manifest.architecture?.numExperts ?? 0) > 0
);

/** Return the sorted LoRA target module names applied by Doppler for a base manifest's architecture. */
export function supportedLoRAModulesForManifest(baseManifest) {
  if (!baseManifest || typeof baseManifest !== 'object') fail('Base model manifest is required');
  if (isFixedLoopManifest(baseManifest)) return [...FIXED_LOOP_LORA_MODULES];
  const modules = new Set(ATTENTION_LORA_MODULES);
  if (usesLinearAttention(baseManifest)) LINEAR_ATTENTION_LORA_MODULES.forEach(mod => modules.add(mod));
  if (!isMoEManifest(baseManifest)) DENSE_FFN_LORA_MODULES.forEach(mod => modules.add(mod));
  return [...modules].sort();
}

function parseAdapterRevision(rawRevision, pathRevision, message) {
  const text = nonEmptyText(rawRevision);
  if (text && !HEX40_RE.test(text)) fail(message);
  const normalized = text ? text.toLowerCase() : null;
  if (normalized && pathRevision && normalized !== pathRevision) {
    fail(`adapter_config revision (${normalized}) conflicts with base_model_name_or_path revision (${pathRevision})`);
  }
  return normalized || pathRevision || null;
}

function assertBaseRepoMatches(baseModelPath, sourceRepo) {
  const parsedPath = parseCheckpointReference(baseModelPath);
  if (baseModelPath && !parsedPath.sourceRepo) {
    fail(`adapter_config base_model_name_or_path (${baseModelPath}) does not identify a source repository`);
  }
  if (parsedPath.sourceRepo && sourceRepo && parsedPath.sourceRepo.toLowerCase() !== sourceRepo.toLowerCase()) {
    fail(`adapter_config base_model_name_or_path (${parsedPath.sourceRepo}) does not match base repo ${sourceRepo}`);
  }
  return parsedPath.sourceRevision;
}

function assertBaseRevisionMatches(base, baseManifest, config, explicitBaseRevision) {
  const { sourceRepo, sourceRevision } = extractBaseSourceIdentity(baseManifest);
  if (!sourceRevision) fail(`Base model ${base} manifest has no pinned 40-hex sourceRevision`);
  const pathRevision = assertBaseRepoMatches(config?.base_model_name_or_path, sourceRepo);
  const configRev = parseAdapterRevision(
    config?.revision, pathRevision,
    `adapter_config revision (${config?.revision}) must be a 40-hex commit SHA matching ${sourceRevision}`
  );
  const explicitRev = parseAdapterRevision(
    explicitBaseRevision, null, `--base-revision (${explicitBaseRevision}) must be a 40-hex commit SHA`
  );
  if (configRev && explicitRev && configRev !== explicitRev) {
    fail(`--base-revision (${explicitRev}) conflicts with adapter_config revision (${configRev})`);
  }
  const effectiveRevision = configRev || explicitRev;
  if (!effectiveRevision) {
    fail(`Adapter base revision is required (expected ${sourceRevision}); pass revision in adapter_config.json or --base-revision`);
  }
  if (effectiveRevision !== sourceRevision) {
    fail(`Adapter base revision ${effectiveRevision} does not match ${base} pinned sourceRevision ${sourceRevision}`);
  }
}

function parseSafetensorsModule(name, targetPattern, numLayers, base) {
  const target = parseLoRATensorName(name);
  if (!target) fail(`Unrecognized LoRA tensor name: ${name}`);
  if (Number.isInteger(numLayers) && numLayers > 0 && (target.layer < 0 || target.layer >= numLayers)) {
    fail(`LoRA tensor ${name} targets layer ${target.layer}, outside ${base || 'base'} layer count (${numLayers})`);
  }
  const projectionPath = name.replace(/^base_model\.model\./, '').split(/\.lora_[AB]\b/i)[0];
  if (targetPattern && !targetPattern.test(projectionPath)) {
    fail(`adapter_config target_modules does not match ${projectionPath}`);
  }
  return target.module;
}

function assertDeclaredAndSupportedTargets(targets, declaredTargets, supportedModules, base) {
  if (Array.isArray(declaredTargets) && declaredTargets.length
    && JSON.stringify([...new Set(declaredTargets)].sort()) !== JSON.stringify(targets)) {
    fail('adapter_config target_modules differ from the tensors');
  }
  if (!supportedModules) return;
  const allowed = new Set(supportedModules);
  const unsupported = targets.filter(mod => !allowed.has(mod));
  if (unsupported.length) {
    fail(`Base model ${base || 'target'} does not apply LoRA to projection(s): ${unsupported.join(', ')} (supported: ${[...allowed].sort().join(', ')})`);
  }
}

/** Target modules named by PEFT tensor keys such as `...layers.3.self_attn.q_proj.lora_A.weight`. */
export function safetensorsTargetModules(bytes, declaredTargets = [], { supportedModules = null, numLayers = null, base = null } = {}) {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = Number(view.readBigUInt64LE(0));
  if (!Number.isSafeInteger(size) || size <= 0 || size + 8 > view.length) fail('Not a safetensors file');
  const header = JSON.parse(view.subarray(8, 8 + size).toString('utf8'));
  const targetPattern = typeof declaredTargets === 'string' ? new RegExp(`^(?:${declaredTargets})$`) : null;
  const modules = new Set(
    Object.keys(header)
      .filter(name => name !== '__metadata__')
      .map(name => parseSafetensorsModule(name, targetPattern, numLayers, base))
  );
  const targets = [...modules].sort();
  assertDeclaredAndSupportedTargets(targets, declaredTargets, supportedModules, base);
  return targets;
}

function assertPlainLoRA(config) {
  if (!config) return;
  const { use_dora: dora, use_rslora: rankStabilized, lora_bias: loraBias, modules_to_save: savedModules,
    bias, rank_pattern: rankPattern, alpha_pattern: alphaPattern } = config;
  const hasBias = bias && bias !== 'none';
  const hasOverrides = Object.keys(rankPattern ?? {}).length + Object.keys(alphaPattern ?? {}).length;
  if (dora || rankStabilized || loraBias || savedModules?.length || hasBias || hasOverrides) {
    fail('Adapter must use plain LoRA with a uniform rank and alpha and no extra weights');
  }
}

function validateEntryInputs({ models, base, weightsUrl, id, name, version, layout }) {
  const model = models.find(item => item.id === base);
  if (!model || !/^sha256:[a-f0-9]{64}$/.test(model.identity || '')) fail(`Base model ${base} is not an identified catalog model`);
  if (!/^[a-z0-9][a-z0-9-]{1,95}$/.test(id || '')) fail('--id must be lowercase letters, digits and hyphens');
  if (!name || !/^\d+\.\d+\.\d+$/.test(version || '')) fail('--name and a semantic --version are required');
  if (!['peft', 'native'].includes(layout)) fail('--layout must be peft or native');
  const url = new URL(weightsUrl);
  if (url.protocol !== 'https:' || !/\/[a-f0-9]{40}\//.test(url.pathname)) fail('--weights-url must be https and pinned to a 40-hex revision');
  if ((model.availableAdapters || []).some(entry => entry.id === id)) fail(`Adapter ${id} is already in the catalog`);
  return { model, url };
}

async function loadBaseManifest(model, base, baseManifest) {
  if (baseManifest) return baseManifest;
  const manifestUrl = model.source?.files?.find(file => file.role === 'model-manifest')?.url;
  if (!manifestUrl) fail(`Base model ${base} has no bundled model-manifest file`);
  return JSON.parse(await readFile(resolveServedFile(manifestUrl.replace(/^\//, '')), 'utf8'));
}

export async function prepareAdapterEntry({
  models, base, bytes, weightsUrl, id, name, version, layout = 'peft', config = null, purpose = null, baseManifest = null, baseRevision = null
}) {
  const { model, url } = validateEntryInputs({ models, base, weightsUrl, id, name, version, layout });
  const manifestObj = await loadBaseManifest(model, base, baseManifest);
  assertBaseRevisionMatches(base, manifestObj, config, baseRevision);
  assertPlainLoRA(config);
  const supportedModules = supportedLoRAModulesForManifest(manifestObj);
  const modules = safetensorsTargetModules(bytes, config?.target_modules, {
    supportedModules, numLayers: manifestObj?.architecture?.numLayers ?? null, base
  });
  const rank = config?.r, alpha = config?.lora_alpha;
  if (!Number.isSafeInteger(rank) || rank <= 0 || !Number.isFinite(alpha) || alpha <= 0) fail('adapter_config.json must declare r and lora_alpha');
  const hex = createHash('sha256').update(bytes).digest('hex');
  const manifest = { id, name, version, baseModel: model.id, rank, alpha, targetModules: modules, weightsFormat: 'safetensors',
    weightsPath: url.href, weightsSize: bytes.byteLength, checksum: hex, checksumAlgorithm: 'sha256' };
  // The same loader the runtime uses computes the identity providers report as executed.
  const loaded = await loadLoRAFromManifest(manifest, { weightsLayout: layout,
    fetchUrl: async requested => { if (requested !== url.href) fail('Doppler requested an undeclared file'); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } });
  return { id, name, identity: loaded.identity.digest, baseModelIdentity: model.identity, weightsLayout: layout,
    purpose: purpose?.statement ? purpose : null, evaluation: null,
    artifact: { artifactId: id, role: 'adapter', path: path.posix.basename(url.pathname), sizeBytes: bytes.byteLength, hash: 'sha256:' + hex, url: url.href },
    manifest };
}

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(['base', 'file', 'weights-url', 'id', 'name', 'version', 'config', 'base-revision', 'layout',
    'purpose', 'purpose-source', 'purpose-url', 'out'].map(key => [key, { type: 'string' }])) });
  const models = JSON.parse(await readFile(resolveServedFile('config/chat-models.json'), 'utf8'));
  const bytes = new Uint8Array(await readFile(values.file ?? fail('--file is required')));
  const config = values.config ? JSON.parse(await readFile(values.config, 'utf8')) : null;
  if (values.purpose && !['publisher', 'owner'].includes(values['purpose-source'])) fail('--purpose-source must be publisher or owner');
  const entry = await prepareAdapterEntry({ models, base: values.base, bytes, weightsUrl: values['weights-url'] ?? fail('--weights-url is required'),
    id: values.id, name: values.name, version: values.version, layout: values.layout ?? 'peft', config, baseRevision: values['base-revision'] ?? null,
    purpose: values.purpose ? { statement: values.purpose, source: values['purpose-source'], ...(values['purpose-url'] ? { url: values['purpose-url'] } : {}) } : null });
  const text = JSON.stringify(entry, null, 2) + '\n';
  if (values.out) await writeFile(values.out, text); else process.stdout.write(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`[prepare-adapter-entry] ${error.message}`); process.exitCode = 1; });
}
