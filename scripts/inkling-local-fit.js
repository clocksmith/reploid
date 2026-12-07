// An owned projected fit can be evaluated directly from disk before it has a publication or an origin.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadLoRAFromManifest } from 'dopplerx/training';
import { checkSensitivity, makeWeightFactory, sha } from './inkling-projected-weights.js';
import enginePin from '../shared/config/doppler-package.json' with { type: 'json' };

const artifactName = 'adapter_model.safetensors';

export async function loadLocalFit(study, directory) {
  const contract = study.contract, pin = contract.base;
  const adapterFile = join(directory, artifactName);
  const [trainingBytes, configBytes, bytes, baseBytes] = await Promise.all([
    readFile(join(directory, 'training.json')), readFile(join(directory, 'adapter_config.json')), readFile(adapterFile),
    readFile(new URL('../shared/config/model-manifests/' + pin.identity.slice(7) + '.json', import.meta.url))
  ]);
  assert.equal('sha256:' + sha(baseBytes), pin.identity);
  const report = JSON.parse(trainingBytes), config = JSON.parse(configBytes);
  assert.equal(report.task, contract.task, 'Wrong training task');
  assert.deepEqual([report.baseModel, report.baseIdentity, report.source, report.revision], [pin.id, pin.identity, pin.repo, pin.revision]);
  assert.deepEqual(report.runtime, enginePin, 'Training runtime differs from the shipped package');
  assert(report.finished && !report.error && !report.cleanupErrors?.length && report.outcome?.fitted === true && report.selected,
    'A completed fitted export is required');
  const sensitivity = report.events.filter(event => event.kind === 'sensitivity');
  assert.equal(sensitivity.length, 1, 'Missing completed sensitivity check');
  assert(checkSensitivity(sensitivity[0].scores).passed && sensitivity[0].passed, 'Recorded sensitivity gate failed');
  assert.deepEqual(report.splitHashes, ['train', 'validation'].map(name => {
    const lines = study.splits[name].map(({ messages, expected }) => JSON.stringify({
      messages: [...messages, { role: 'assistant', content: JSON.stringify(expected) }]
    }));
    return sha(lines.join('\n') + '\n');
  }), 'Training inputs differ from the frozen task');
  assert.deepEqual(config, { peft_type: 'LORA', task_type: 'CAUSAL_LM', base_model_name_or_path: pin.repo, revision: pin.revision,
    r: 1, lora_alpha: 1, target_modules: contract.targetModules, lora_dropout: 0, bias: 'none', inference_mode: true });
  assert.deepEqual([report.rank, report.alpha, report.targets, report.seed], [1, 1, contract.targetModules, 1789368711]);
  const selected = report.selected, checksum = sha(bytes);
  assert.equal(checksum, selected.sha256, 'Export hash differs from selected checkpoint');
  assert.equal(bytes.length, report.adapterBytes, 'Export length differs from training');
  const factory = makeWeightFactory(JSON.parse(baseBytes), report.seed);
  assert.equal(sha(factory.render(selected.coefficients)), checksum, 'Selected coefficients do not reproduce the exact export');
  const objectives = report.events.filter(event => event.kind === 'objective' && event.phase === 'validate-' + selected.iteration);
  assert.equal(objectives.length, 1, 'Missing recorded validation execution for the selected checkpoint');
  const [objective] = objectives;
  assert.deepEqual(objective.coefficients, selected.coefficients);
  assert.deepEqual(objective.indices, study.splits.validation.map((_, i) => i));
  assert.equal(objective.losses.length, objective.indices.length);
  assert(objective.losses.every(Number.isFinite));
  assert.equal(objective.losses.reduce((sum, n) => sum + n, 0) / objective.losses.length, selected.validationNll);
  assert.equal(report.outcome.bestLoss, selected.validationNll);
  const name = 'inkling-' + contract.task + '-' + checksum.slice(0, 16);
  const manifest = { id: name, name, version: '0.1.0', baseModel: pin.id, rank: config.r, alpha: config.lora_alpha,
    targetModules: config.target_modules, weightsFormat: 'safetensors', weightsPath: artifactName, weightsSize: bytes.length,
    checksum, checksumAlgorithm: 'sha256' };
  const loaded = await loadLoRAFromManifest(manifest, { weightsLayout: 'peft', readFile: async path => {
    assert.equal(path, artifactName, 'Only the selected local bytes may be read');
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  } });
  assert.deepEqual(objective.adapter, { name, digest: loaded.identity.digest, weightsSha256: checksum },
    'Recorded validation runtime identity differs from the executed tensor identity');
  const binding = { schema: 'reploid.inkling-local-fit/v1', task: contract.task, base: pin.identity,
    studyHash: 'sha256:' + sha(JSON.stringify(contract)), trainingHash: 'sha256:' + sha(trainingBytes), configHash: 'sha256:' + sha(configBytes),
    weightsHash: 'sha256:' + checksum, adapter: loaded.identity.digest, selectedIteration: selected.iteration,
    engine: { version: enginePin.version, integrity: enginePin.integrity } };
  // This in-memory selection has no origin. runPrompts reads only the supplied local file and rechecks its digest.
  const entry = { id: name, name, identity: binding.adapter, baseModelIdentity: pin.identity, weightsLayout: 'peft', manifest,
    artifact: { artifactId: name, role: 'adapter', path: artifactName, sizeBytes: bytes.length, hash: binding.weightsHash } };
  return { entry, adapterFile, binding };
}
