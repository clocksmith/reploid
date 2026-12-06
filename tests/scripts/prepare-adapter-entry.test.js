import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  extractBaseSourceIdentity,
  prepareAdapterEntry,
  supportedLoRAModulesForManifest
} from '../../scripts/prepare-adapter-entry.js';

const models = JSON.parse(readFileSync(new URL('../../shared/config/chat-models.json', import.meta.url), 'utf8'));
const readManifest = (modelId) => {
  const model = models.find(item => item.id === modelId);
  const url = model.source.files.find(file => file.role === 'model-manifest').url.replace(/^\//, '');
  return JSON.parse(readFileSync(new URL(`../../shared/${url}`, import.meta.url), 'utf8'));
};

const inklingManifest = readManifest('inkling-2-mini-text-bf16-af32');
const qwen08bManifest = readManifest('qwen-3-5-0-8b-q4k-ef16-af32-vf16');
const qwen35bManifest = readManifest('qwen-3-6-35b-a3b-text-source-q40-hq6k-af32');

const INKLING_REV = 'c9d028302cd0f035fdf8e7e91f089a4ce94d2195';
const QWEN_08B_REV = '2fc06364715b967f1860aea9cf38778875588b17';
const WEIGHTS_URL = 'https://huggingface.co/example/adapter/resolve/0123456789abcdef0123456789abcdef01234567/adapter_model.safetensors';

function buildPeftSafetensors(entries, rank = 4, width = 8) {
  const header = {};
  let offset = 0;
  const tensorBytes = rank * width * 4;
  for (const { layer = 0, moduleName, prefix = 'self_attn' } of entries) {
    const aName = `base_model.model.model.layers.${layer}.${prefix}.${moduleName}.lora_A.weight`;
    header[aName] = { dtype: 'F32', shape: [rank, width], data_offsets: [offset, offset + tensorBytes] };
    offset += tensorBytes;
    const bName = `base_model.model.model.layers.${layer}.${prefix}.${moduleName}.lora_B.weight`;
    header[bName] = { dtype: 'F32', shape: [width, rank], data_offsets: [offset, offset + tensorBytes] };
    offset += tensorBytes;
  }
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const out = Buffer.alloc(8 + headerBytes.length + offset);
  out.writeBigUInt64LE(BigInt(headerBytes.length), 0);
  headerBytes.copy(out, 8);
  return new Uint8Array(out);
}

test('extractBaseSourceIdentity and supportedLoRAModulesForManifest inspect pinned manifests', () => {
  assert.deepEqual(extractBaseSourceIdentity(inklingManifest), {
    sourceRepo: 'thinkingmachines/Inkling-2-Mini',
    sourceRevision: INKLING_REV
  });
  assert.deepEqual(supportedLoRAModulesForManifest(inklingManifest), [
    'k_proj', 'o_gate_proj', 'o_proj', 'q_proj', 'v_proj'
  ]);
  assert.deepEqual(supportedLoRAModulesForManifest(qwen08bManifest), [
    'down_proj', 'gate_proj', 'gate_up_proj', 'in_proj_a', 'in_proj_b',
    'in_proj_qkv', 'in_proj_z', 'k_proj', 'o_proj', 'out_proj', 'q_proj', 'up_proj', 'v_proj'
  ]);
  assert.deepEqual(supportedLoRAModulesForManifest(qwen35bManifest), [
    'in_proj_a', 'in_proj_b', 'in_proj_qkv', 'in_proj_z',
    'k_proj', 'o_proj', 'out_proj', 'q_proj', 'v_proj'
  ]);
});

test('accepts fixed-loop Inkling 2 Mini adapter with matching revision and supported projections', async () => {
  const modules = ['q_proj', 'k_proj', 'v_proj', 'o_proj', 'o_gate_proj'];
  const bytes = buildPeftSafetensors(modules.map(moduleName => ({ moduleName })));
  const entry = await prepareAdapterEntry({
    models,
    base: 'inkling-2-mini-text-bf16-af32',
    bytes,
    weightsUrl: WEIGHTS_URL,
    id: 'inkling-test-adapter',
    name: 'Inkling Test Adapter',
    version: '1.0.0',
    config: {
      r: 4,
      lora_alpha: 8,
      base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini',
      revision: INKLING_REV,
      target_modules: modules
    }
  });
  assert.equal(entry.id, 'inkling-test-adapter');
  assert.match(entry.identity, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(entry.manifest.targetModules, [...modules].sort());
});

test('accepts omitted config.revision when explicit --base-revision matches pinned sourceRevision', async () => {
  const bytes = buildPeftSafetensors([{ moduleName: 'q_proj' }]);
  const entry = await prepareAdapterEntry({
    models,
    base: 'inkling-2-mini-text-bf16-af32',
    bytes,
    weightsUrl: WEIGHTS_URL,
    id: 'inkling-explicit-rev',
    name: 'Inkling Explicit Rev',
    version: '1.0.0',
    baseRevision: INKLING_REV,
    config: {
      r: 4,
      lora_alpha: 8,
      base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini',
      target_modules: ['q_proj']
    }
  });
  assert.equal(entry.manifest.baseModel, 'inkling-2-mini-text-bf16-af32');
});

test('rejects mismatched, non-SHA, or missing base revision and repo mismatch', async () => {
  const bytes = buildPeftSafetensors([{ moduleName: 'q_proj' }]);
  const baseArgs = {
    models,
    base: 'inkling-2-mini-text-bf16-af32',
    bytes,
    weightsUrl: WEIGHTS_URL,
    id: 'inkling-bad-rev',
    name: 'Inkling Bad Rev',
    version: '1.0.0'
  };

  await assert.rejects(
    () => prepareAdapterEntry({
      ...baseArgs,
      config: { r: 4, lora_alpha: 8, base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini', revision: 'deadbeef'.repeat(5) }
    }),
    /does not match inkling-2-mini-text-bf16-af32 pinned sourceRevision/
  );

  await assert.rejects(
    () => prepareAdapterEntry({
      ...baseArgs,
      config: { r: 4, lora_alpha: 8, base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini', revision: 'main' }
    }),
    /must be a 40-hex commit SHA/
  );

  await assert.rejects(
    () => prepareAdapterEntry({
      ...baseArgs,
      config: { r: 4, lora_alpha: 8, base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini' }
    }),
    /Adapter base revision is required/
  );

  await assert.rejects(
    () => prepareAdapterEntry({
      ...baseArgs,
      config: { r: 4, lora_alpha: 8, base_model_name_or_path: 'Qwen/Qwen3.5-0.8B', revision: INKLING_REV }
    }),
    /does not match base repo thinkingmachines\/Inkling-2-Mini/
  );

  await assert.rejects(
    () => prepareAdapterEntry({
      models,
      base: 'qwen-3-6-35b-a3b-text-source-q40-hq6k-af32',
      bytes,
      weightsUrl: WEIGHTS_URL,
      id: 'qwen35b-unpinned',
      name: 'Qwen 35B Unpinned',
      version: '1.0.0',
      config: { r: 4, lora_alpha: 8, base_model_name_or_path: 'Qwen/Qwen3.6-35B-A3B', revision: INKLING_REV }
    }),
    /has no pinned 40-hex sourceRevision/
  );
});

test('rejects projections and layer indices not applied by the target base runtime', async () => {
  for (const unsupported of ['gate_proj', 'up_proj', 'down_proj', 'in_proj_qkv']) {
    const bytes = buildPeftSafetensors([{ moduleName: unsupported, prefix: unsupported === 'in_proj_qkv' ? 'linear_attn' : 'mlp' }]);
    await assert.rejects(
      () => prepareAdapterEntry({
        models,
        base: 'inkling-2-mini-text-bf16-af32',
        bytes,
        weightsUrl: WEIGHTS_URL,
        id: `inkling-${unsupported.replaceAll('_', '-')}`,
        name: 'Unsupported Module',
        version: '1.0.0',
        config: {
          r: 4,
          lora_alpha: 8,
          base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini',
          revision: INKLING_REV,
          target_modules: [unsupported]
        }
      }),
      new RegExp(`does not apply LoRA to projection\\(s\\): ${unsupported}`)
    );
  }

  const outOfRangeLayer = buildPeftSafetensors([{ layer: 24, moduleName: 'q_proj' }]);
  await assert.rejects(
    () => prepareAdapterEntry({
      models,
      base: 'inkling-2-mini-text-bf16-af32',
      bytes: outOfRangeLayer,
      weightsUrl: WEIGHTS_URL,
      id: 'inkling-layer-24',
      name: 'Out of Range Layer',
      version: '1.0.0',
      config: {
        r: 4,
        lora_alpha: 8,
        base_model_name_or_path: 'thinkingmachines/Inkling-2-Mini',
        revision: INKLING_REV,
        target_modules: ['q_proj']
      }
    }),
    /targets layer 24, outside inkling-2-mini-text-bf16-af32 layer count \(24\)/
  );
});

test('enforces architecture-specific projections for dense+linear Qwen and MoE bases', async () => {
  const qwenSupported = [
    { moduleName: 'q_proj' }, { moduleName: 'k_proj' }, { moduleName: 'v_proj' }, { moduleName: 'o_proj' },
    { moduleName: 'in_proj_a', prefix: 'linear_attn' }, { moduleName: 'in_proj_b', prefix: 'linear_attn' },
    { moduleName: 'in_proj_qkv', prefix: 'linear_attn' }, { moduleName: 'in_proj_z', prefix: 'linear_attn' },
    { moduleName: 'out_proj', prefix: 'linear_attn' },
    { moduleName: 'gate_proj', prefix: 'mlp' }, { moduleName: 'up_proj', prefix: 'mlp' }, { moduleName: 'down_proj', prefix: 'mlp' }
  ];
  const entry = await prepareAdapterEntry({
    models,
    base: 'qwen-3-5-0-8b-q4k-ef16-af32-vf16',
    bytes: buildPeftSafetensors(qwenSupported),
    weightsUrl: WEIGHTS_URL,
    id: 'qwen08b-all-12',
    name: 'Qwen 0.8B Supported',
    version: '1.0.0',
    config: {
      r: 4,
      lora_alpha: 8,
      base_model_name_or_path: 'Qwen/Qwen3.5-0.8B',
      revision: QWEN_08B_REV,
      target_modules: qwenSupported.map(item => item.moduleName)
    }
  });
  assert.equal(entry.manifest.targetModules.length, 12);

  await assert.rejects(
    () => prepareAdapterEntry({
      models,
      base: 'qwen-3-5-0-8b-q4k-ef16-af32-vf16',
      bytes: buildPeftSafetensors([{ moduleName: 'o_gate_proj' }]),
      weightsUrl: WEIGHTS_URL,
      id: 'qwen08b-ogate',
      name: 'Qwen 0.8B No O Gate',
      version: '1.0.0',
      config: {
        r: 4,
        lora_alpha: 8,
        base_model_name_or_path: 'Qwen/Qwen3.5-0.8B',
        revision: QWEN_08B_REV,
        target_modules: ['o_gate_proj']
      }
    }),
    /does not apply LoRA to projection\(s\): o_gate_proj/
  );

  await assert.rejects(
    () => prepareAdapterEntry({
      models,
      base: 'qwen-3-6-35b-a3b-text-source-q40-hq6k-af32',
      baseManifest: {
        ...qwen35bManifest,
        artifactIdentity: { ...qwen35bManifest.artifactIdentity, sourceRepo: 'Qwen/Qwen3.6-35B-A3B', sourceRevision: QWEN_08B_REV }
      },
      bytes: buildPeftSafetensors([{ moduleName: 'down_proj', prefix: 'mlp.experts.0' }]),
      weightsUrl: WEIGHTS_URL,
      id: 'qwen35b-moe-down',
      name: 'Qwen 35B MoE Unsupported',
      version: '1.0.0',
      config: {
        r: 4,
        lora_alpha: 8,
        base_model_name_or_path: 'Qwen/Qwen3.6-35B-A3B',
        revision: QWEN_08B_REV,
        target_modules: ['down_proj']
      }
    }),
    /does not apply LoRA to projection\(s\): down_proj/
  );
});
