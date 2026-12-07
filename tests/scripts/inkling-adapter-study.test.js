import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consumeStrictRangeString } from '../../apps/poolday/pool/paired-exact-study.js';
import { prepareStudy, studyScore, validateProjectionCoverage } from '../../scripts/inkling-adapter-study.js';

const identity = 'sha256:' + 'a'.repeat(64);
for (const [task, count] of Object.entries({ 'dependency-range': 91, 'tensor-byte-range': 96, 'cache-repair': 96, 'strict-range-string': 96 })) {
  test(task + ' uses reproducible disjoint training, validation and task records', () => {
    const { splits, contract, retention } = prepareStudy(task);
    assert.deepEqual(prepareStudy(task).contract, contract);
    assert.deepEqual(Object.values(splits).map(rows => rows.length), [count, 16, 24]);
    assert.equal(retention.length, 8);
    const groups = new Map();
    for (const [split, rows] of Object.entries(splits)) {
      for (const { group, expected, messages } of rows) {
        assert.equal(groups.get(group) ?? split, split);
        groups.set(group, split);
        assert.equal(typeof expected, 'string');
        assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
      }
    }
  });
}

test('scoring checks executed arms, completeness and retention before reporting a gain', () => {
  const study = prepareStudy('cache-repair');
  const version = '0.2.10';
  const adapter = { identity, baseModelIdentity: study.contract.base.identity, manifest: { targetModules: study.contract.targetModules } };
  const arm = enabled => [...study.splits.heldout, ...study.retention].map(({ id, expected }, index) => {
    const isTask = index < study.splits.heldout.length;
    return { id, suite: isTask ? 'task' : 'retention', text: isTask ? JSON.stringify(enabled || index >= 6 ? expected : 'incorrect') : expected,
      runtimeVersion: version, modelIdentity: study.contract.base.identity, adapterIdentities: enabled ? [identity] : [] };
  });
  const base = arm(false), candidate = arm(true);
  const score = () => studyScore(study, adapter, base, candidate, version);
  assert.equal(score().wins, 6);
  assert.equal(score().passedStudy, true);
  candidate.at(-1).text = 'incorrect';
  assert.equal(score().passedStudy, false);
  candidate[0].runtimeVersion = 'test';
  assert.throws(score, /Wrong executed/);
  candidate[0].runtimeVersion = version;
  candidate[0].adapterIdentities = [];
  assert.throws(score, /Wrong executed/);
  candidate.pop();
  assert.throws(score, /Incomplete/);
});

test('PEFT export must match every physical layer including the distinct output gate', () => {
  const header = {}, rank = 8;
  for (let layer = 0; layer < 24; layer++) {
    for (const [name, [output, input]] of Object.entries({ 'q_proj.linear': [3072, 2304], 'k_proj.linear': [1024, 2304],
      'v_proj.linear': [1024, 2304], 'o_proj.linear': [2304, 3072], 'o_proj.gate_proj': [3072, 2304] })) {
      const path = 'model.layers.' + layer + '.self_attn.' + name;
      header[path + '.lora_A.weight'] = { shape: [rank, input] };
      header[path + '.lora_B.weight'] = { shape: [output, rank] };
    }
  }
  validateProjectionCoverage(header, rank);
  const key = 'model.layers.7.self_attn.o_proj.gate_proj.lora_B.weight';
  header[key].shape = [2304, rank];
  assert.throws(() => validateProjectionCoverage(header, rank), /wrong-shape/);
  delete header[key];
  assert.throws(() => validateProjectionCoverage(header, rank), /Missing trained projections/);
});

test('strict-range-string downstream consumer rejects wrapped objects and accepts bare Range strings', () => {
  assert.deepEqual(consumeStrictRangeString('{"range":"bytes=1200-1220"}', 'bytes=1200-1220'),
    { ok: false, reason: 'non-string-json', parsedType: 'object' });
  assert.deepEqual(consumeStrictRangeString('"bytes=1200-1220"', 'bytes=1200-1220'),
    { ok: true, reason: null, parsedType: 'string' });
  assert.deepEqual(consumeStrictRangeString('bytes=1200-1220', 'bytes=1200-1220'),
    { ok: false, reason: 'invalid-json', parsedType: null });
  const study = prepareStudy('strict-range-string');
  const version = '0.2.10';
  const adapter = { identity, baseModelIdentity: study.contract.base.identity, manifest: { targetModules: study.contract.targetModules } };
  const makeArm = (enabled, wrapObjects) => [...study.splits.heldout, ...study.retention].map(({ id, expected }, index) => {
    const isTask = index < study.splits.heldout.length;
    const text = !isTask ? expected : wrapObjects && index < 10 ? JSON.stringify({ range: expected }) : JSON.stringify(expected);
    return { id, suite: isTask ? 'task' : 'retention', text, runtimeVersion: version, modelIdentity: study.contract.base.identity,
      adapterIdentities: enabled ? [identity] : [] };
  });
  const score = studyScore(study, adapter, makeArm(false, true), makeArm(true, false), version);
  assert.equal(score.baseCorrect, 14);
  assert.equal(score.candidateCorrect, 24);
  assert.equal(score.wins, 10);
  assert.equal(score.losses, 0);
  assert.equal(score.downstreamConsumer.base.nonStringJson, 10);
  assert.equal(score.downstreamConsumer.candidate.passed, 24);
  assert.equal(score.passedStudy, true);
});
