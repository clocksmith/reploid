/**
 * Prepare a catalog entry for a LoRA adapter trained against one catalog base model.
 * It hashes the PEFT safetensors bytes, computes the Doppler execution identity with the pinned
 * Doppler loader (no GPU), binds the entry to the base model's exact artifact identity and prints
 * the `availableAdapters` entry. It does not train, upload, serve or evaluate; `evaluation` stays
 * null until a verified receipt exists. See docs/adapters.md.
 *
 *   node scripts/prepare-adapter-entry.js --base <catalog model id> --file <adapter_model.safetensors>
 *     --weights-url <immutable https URL of the same bytes> --id <adapter id> --name <display name> --version <x.y.z>
 *     [--config <adapter_config.json>] [--layout peft|native] [--purpose <text> --purpose-source publisher|owner --purpose-url <url>]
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

/** Target modules named by PEFT tensor keys such as `...layers.3.self_attn.q_proj.lora_A.weight`. */
export function safetensorsTargetModules(bytes, declaredTargets = []) {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = Number(view.readBigUInt64LE(0));
  if (!Number.isSafeInteger(size) || size <= 0 || size + 8 > view.length) fail('Not a safetensors file');
  const header = JSON.parse(view.subarray(8, 8 + size).toString('utf8'));
  const modules = new Set();
  const targetPattern = typeof declaredTargets === 'string'
    ? new RegExp(`^(?:${declaredTargets})$`) : null;
  for (const name of Object.keys(header)) {
    if (name === '__metadata__') continue;
    const target = parseLoRATensorName(name);
    if (!target) fail(`Unrecognized LoRA tensor name: ${name}`);
    const projectionPath = name.replace(/^base_model\.model\./, '').split(/\.lora_[AB]\b/i)[0];
    if (targetPattern && !targetPattern.test(projectionPath)) {
      fail(`adapter_config target_modules does not match ${projectionPath}`);
    }
    modules.add(target.module);
  }
  const targets = [...modules].sort();
  if (Array.isArray(declaredTargets) && declaredTargets.length
    && JSON.stringify([...new Set(declaredTargets)].sort()) !== JSON.stringify(targets)) {
    fail('adapter_config target_modules differ from the tensors');
  }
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

export async function prepareAdapterEntry({ models, base, bytes, weightsUrl, id, name, version, layout = 'peft', config = null, purpose = null }) {
  const model = models.find(item => item.id === base);
  if (!model || !/^sha256:[a-f0-9]{64}$/.test(model.identity || '')) fail(`Base model ${base} is not an identified catalog model`);
  if (!/^[a-z0-9][a-z0-9-]{1,95}$/.test(id || '')) fail('--id must be lowercase letters, digits and hyphens');
  if (!name || !/^\d+\.\d+\.\d+$/.test(version || '')) fail('--name and a semantic --version are required');
  if (!['peft', 'native'].includes(layout)) fail('--layout must be peft or native');
  const url = new URL(weightsUrl);
  if (url.protocol !== 'https:' || !/\/[a-f0-9]{40}\//.test(url.pathname)) fail('--weights-url must be https and pinned to a 40-hex revision');
  if ((model.availableAdapters || []).some(entry => entry.id === id)) fail(`Adapter ${id} is already in the catalog`);
  assertPlainLoRA(config);
  const modules = safetensorsTargetModules(bytes, config?.target_modules);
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
  const { values } = parseArgs({ options: Object.fromEntries(['base', 'file', 'weights-url', 'id', 'name', 'version', 'config', 'layout',
    'purpose', 'purpose-source', 'purpose-url', 'out'].map(key => [key, { type: 'string' }])) });
  const models = JSON.parse(await readFile(resolveServedFile('config/chat-models.json'), 'utf8'));
  const bytes = new Uint8Array(await readFile(values.file ?? fail('--file is required')));
  const config = values.config ? JSON.parse(await readFile(values.config, 'utf8')) : null;
  if (values.purpose && !['publisher', 'owner'].includes(values['purpose-source'])) fail('--purpose-source must be publisher or owner');
  const entry = await prepareAdapterEntry({ models, base: values.base, bytes, weightsUrl: values['weights-url'] ?? fail('--weights-url is required'),
    id: values.id, name: values.name, version: values.version, layout: values.layout ?? 'peft', config,
    purpose: values.purpose ? { statement: values.purpose, source: values['purpose-source'], ...(values['purpose-url'] ? { url: values['purpose-url'] } : {}) } : null });
  const text = JSON.stringify(entry, null, 2) + '\n';
  if (values.out) await writeFile(values.out, text); else process.stdout.write(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`[prepare-adapter-entry] ${error.message}`); process.exitCode = 1; });
}
