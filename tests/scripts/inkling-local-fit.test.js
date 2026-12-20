import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLoRAFromManifest } from 'dopplerx/training';
import engine from '../../shared/config/doppler-package.json' with { type: 'json' };
import { createModelAdapterResolver } from '../../shared/vendor/reploid/adapters/resident.js';
import { prepareStudy, checkFitBindings } from '../../scripts/inkling-adapter-study.js';
import { loadLocalFit, restoreLocalFit } from '../../scripts/inkling-local-fit.js';
import { makeWeightFactory, sha } from '../../scripts/inkling-projected-weights.js';

test('private draft uses the selected tensor identity in the normal resolver and rejects substitutions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'inkling-fit-check-'));
  try {
    const task = 'dependency-range', study = prepareStudy(task), { base, targetModules } = study.contract;
    const manifest = JSON.parse(await readFile(new URL('../../shared/config/model-manifests/' + base.identity.slice(7) + '.json', import.meta.url)));
    const seed = 1789368711, factory = makeWeightFactory(manifest, seed), coefficients = [0.04, ...Array(9).fill(0)];
    const bytes = factory.render(coefficients), checksum = sha(bytes);
    const name = 'inkling-' + task + '-' + checksum.slice(0, 16);
    const runtimeManifest = { id: name, name, version: '0.1.0', baseModel: base.id, rank: 1, alpha: 1, targetModules, weightsFormat: 'safetensors',
      weightsPath: 'in-memory-test.safetensors', checksum, weightsSize: bytes.length, checksumAlgorithm: 'sha256' };
    const tensor = await loadLoRAFromManifest(runtimeManifest, { weightsLayout: 'peft', readFile: async () => bytes });
    const selected = { coefficients, iteration: 0, sha256: checksum, validationNll: 1 };
    const adapter = { name, digest: tensor.identity.digest, weightsSha256: checksum };
    const scores = { bare: [1, 1], zero: [1, 1], plus: [1, 1], minus: [1.1, 1.1], plusRepeat: [1, 1], restored: [1, 1] };
    const indices = study.splits.validation.map((_, i) => i);
    const report = { task, baseModel: base.id, baseIdentity: base.identity, source: base.repo, revision: base.revision, runtime: engine,
      finished: new Date().toISOString(), outcome: { fitted: true, bestLoss: 1 }, targets: targetModules, rank: 1, alpha: 1, selected, seed, adapterBytes: bytes.length,
      splitHashes: ['a7d18816b48470fa684092f3abe84a0a0f4c6e97809bb24bda333264af3e590c', '85a30dd4c4850ab5c71aec73b1e943adc7a5708eefdf39d0454bb3594304fd8b'],
      events: [{ kind: 'sensitivity', passed: true, scores }, { kind: 'objective', phase: 'validate-0', coefficients, adapter, indices, losses: indices.map(() => 1) }] };
    const config = { peft_type: 'LORA', task_type: 'CAUSAL_LM', base_model_name_or_path: base.repo, revision: base.revision, r: 1,
      lora_alpha: 1, target_modules: targetModules, lora_dropout: 0, bias: 'none', inference_mode: true };
    const save = r => writeFile(join(directory, 'training.json'), JSON.stringify(r));
    await Promise.all([save(report), writeFile(join(directory, 'adapter_config.json'), JSON.stringify(config, null, 2) + '\n'),
      writeFile(join(directory, 'adapter_model.safetensors'), bytes)]);
    const fit = await loadLocalFit(study, directory);
    await t.test('restores exact bytes using only the two archived receipts and never publishes altered or unrelated data', async () => {
      const archive = join(directory, 'archive'), output = join(directory, 'recovered');
      await mkdir(archive);
      const training = await readFile(join(directory, 'training.json'));
      await writeFile(join(archive, 'training.json'), training);
      await writeFile(join(archive, 'fit.json'), JSON.stringify(fit.binding));
      assert.deepEqual(await restoreLocalFit(study, archive, output), fit.binding);
      assert.deepEqual(await readFile(join(output, 'adapter_model.safetensors')), bytes);
      assert.deepEqual(await readFile(join(output, 'adapter_config.json')), await readFile(join(directory, 'adapter_config.json')));
      await assert.rejects(restoreLocalFit(study, archive, output), /new output directory/);
      const occupied = join(directory, 'occupied');
      await writeFile(occupied, 'keep me');
      await assert.rejects(restoreLocalFit(study, archive, occupied), /new output directory/);
      assert.equal(await readFile(occupied, 'utf8'), 'keep me');
      const rejected = join(directory, 'rejected');
      await writeFile(join(archive, 'training.json'), Buffer.concat([training, Buffer.from(' ')]));
      await assert.rejects(restoreLocalFit(study, archive, rejected), /Archived training record/);
      await writeFile(join(archive, 'training.json'), training);
      await writeFile(join(archive, 'fit.json'), JSON.stringify({ ...fit.binding, adapter: 'sha256:' + 'f'.repeat(64) }));
      await assert.rejects(restoreLocalFit(study, archive, rejected), /retained execution binding/);
      await assert.rejects(stat(rejected), { code: 'ENOENT' });
    });
    assert.equal(fit.entry.artifact.url, undefined);
    assert.equal(fit.binding.adapter, adapter.digest);
    const resolve = createModelAdapterResolver({ models: [{ availableAdapters: [fit.entry] }], acquire: () => readFile(fit.adapterFile) });
    const resolved = await resolve(fit.entry, { signal: new AbortController().signal });
    assert.equal((await loadLoRAFromManifest(resolved.manifest, resolved.options)).identity.digest, adapter.digest);
    checkFitBindings(fit.binding, [{ studyBinding: fit.binding }]);
    assert.throws(() => checkFitBindings(fit.binding, [{ studyBinding: { ...fit.binding, trainingHash: 'other' } }]));
    assert.throws(() => checkFitBindings(fit.binding, [{}]));
    for (const mutate of [
      r => { r.selected.coefficients[0] = 0.08; }, r => { r.events[1].adapter.digest = 'wrong'; },
      r => { r.splitHashes[1] = 'wrong'; }, r => { r.task = 'cache-repair'; }, r => { r.outcome.fitted = false; },
      r => { r.runtime.integrity = 'wrong'; }, r => { r.events[0].scores.minus = [1, 1]; }
    ]) {
      const changed = structuredClone(report); mutate(changed); await save(changed);
      await assert.rejects(loadLocalFit(study, directory));
    }
    await save(report);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(join(directory, 'adapter_model.safetensors'), bytes);
    await assert.rejects(loadLocalFit(study, directory), /Export hash/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
