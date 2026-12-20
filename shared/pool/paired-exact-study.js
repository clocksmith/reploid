/** Shared scoring for the frozen Inkling exact-answer studies, in the browser and offline. */
import { sha256Text } from './adapter-evaluation.js';

const required = (condition, message) => { if (!condition) throw Error(message); };

/** Unchanged downstream HTTP Range consumer: requires JSON.parse(output) to be a bare Range header string. */
export function consumeStrictRangeString(output, expected) {
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { ok: false, reason: 'invalid-json', parsedType: null };
  }
  if (typeof parsed !== 'string') {
    const kind = Array.isArray(parsed) ? 'array' : typeof parsed;
    return { ok: false, reason: 'non-string-json', parsedType: parsed === null ? 'null' : kind };
  }
  if (!/^bytes=\d+-\d+$/.test(parsed)) {
    return { ok: false, reason: 'invalid-range-syntax', parsedType: 'string' };
  }
  if (parsed !== expected) {
    return { ok: false, reason: 'wrong-range-value', parsedType: 'string' };
  }
  return { ok: true, reason: null, parsedType: 'string' };
}

export function evaluationPrompts(study) {
  return [['task', study.splits.heldout], ['retention', study.retention]].flatMap(([suite, rows]) => rows.map(({ id, messages }) => ({ id, suite, messages })));
}

function scoreArm(rows, study, executed, runtimeVersion) {
  const byId = new Map(rows.map(row => [row.suite + ':' + row.id, row]));
  const evaluated = evaluationPrompts(study);
  required(rows.length === evaluated.length && byId.size === rows.length, 'Incomplete or duplicate output rows');
  const strictRange = study.contract.task === 'strict-range-string';
  return evaluated.map(({ suite, id }, i) => {
    const row = byId.get(suite + ':' + id);
    required(row && row.modelIdentity === study.contract.base.identity && JSON.stringify(row.adapterIdentities) === JSON.stringify(executed)
      && row.runtimeVersion === runtimeVersion && typeof row.text === 'string', 'Wrong executed identity, version or missing output: ' + id);
    const text = row.text.trim();
    if (suite === 'retention') return { ok: text === study.retention[i - study.splits.heldout.length].expected, reason: null };
    if (strictRange) return consumeStrictRangeString(text, study.splits.heldout[i].expected);
    try { return { ok: JSON.parse(text) === study.splits.heldout[i].expected, reason: null }; } catch { return { ok: false, reason: 'invalid-json' }; }
  });
}

function summarizeConsumer(outcomes) {
  const summary = { passed: 0, invalidJson: 0, nonStringJson: 0, invalidSyntax: 0, wrongValue: 0 };
  for (const outcome of outcomes) {
    if (outcome.ok) summary.passed++;
    else if (outcome.reason === 'invalid-json') summary.invalidJson++;
    else if (outcome.reason === 'non-string-json') summary.nonStringJson++;
    else if (outcome.reason === 'invalid-range-syntax') summary.invalidSyntax++;
    else if (outcome.reason === 'wrong-range-value') summary.wrongValue++;
  }
  return summary;
}

export function studyScore(study, adapter, baseRows, candidateRows, version) {
  const baseIdentity = study.contract.base.identity;
  required(/^sha256:[a-f0-9]{64}$/.test(adapter.identity) && adapter.baseModelIdentity === baseIdentity
    && JSON.stringify([...adapter.manifest.targetModules].sort()) === JSON.stringify(study.contract.targetModules), 'Adapter must match the exact base and five targets');
  const baseOutcomes = scoreArm(baseRows, study, [], version);
  const candidateOutcomes = scoreArm(candidateRows, study, [adapter.identity], version);
  const base = baseOutcomes.map(item => item.ok);
  const candidate = candidateOutcomes.map(item => item.ok);
  const n = study.splits.heldout.length;
  const wins = candidate.slice(0, n).filter((yes, i) => yes && !base[i]).length;
  const losses = base.slice(0, n).filter((yes, i) => yes && !candidate[i]).length;
  const sum = xs => xs.filter(Boolean).length;
  const retentionLosses = base.slice(n).filter((yes, i) => yes && !candidate[n + i]).length;
  const byGroup = {};
  study.splits.heldout.forEach(({ group }, i) => {
    const scores = byGroup[group] ??= { count: 0, baseCorrect: 0, candidateCorrect: 0 };
    scores.count++;
    scores.baseCorrect += Number(base[i]);
    scores.candidateCorrect += Number(candidate[i]);
  });
  const downstreamConsumer = study.contract.task === 'strict-range-string'
    ? { base: summarizeConsumer(baseOutcomes.slice(0, n)), candidate: summarizeConsumer(candidateOutcomes.slice(0, n)) }
    : null;
  return { task: study.contract.task, adapter: adapter.identity, base: baseIdentity, runtimeVersion: version, evaluated: n,
    baseCorrect: sum(base.slice(0, n)), candidateCorrect: sum(candidate.slice(0, n)), wins, losses, byGroup,
    ...(downstreamConsumer ? { downstreamConsumer } : {}),
    retention: { evaluated: study.retention.length, baseCorrect: sum(base.slice(n)), candidateCorrect: sum(candidate.slice(n)), losses: retentionLosses },
    passedStudy: wins - losses >= study.contract.gate.minNetTaskWins && retentionLosses <= study.contract.gate.maxRetentionLosses };
}

export const PAIRED_STUDY_SCHEMA = 'reploid.inkling-paired-exact-study/v1';

export async function verifyPairedStudy({ spec, receipt, specSha256, adapter, baseModel }) {
  const { contract } = spec;
  required(spec.schema === PAIRED_STUDY_SCHEMA && spec.id === contract.task, 'Invalid paired study');
  required(receipt.schema === 'reploid.inkling-paired-exact-answers/v1' && receipt.specSha256 === specSha256, 'Wrong paired study receipt');
  required(baseModel.id === contract.base.id && baseModel.identity === contract.base.identity, 'Wrong study base');
  const fit = receipt.fit;
  required(fit.schema === 'reploid.inkling-local-fit/v1' && fit.base === baseModel.identity && fit.task === contract.task
    && fit.adapter === adapter.identity && fit.weightsHash === adapter.artifact.hash
    && fit.studyHash === await sha256Text(JSON.stringify(contract)), 'Wrong study, weights or executed identity');
  required(typeof fit.engine.version === 'string' && fit.engine.version.length > 0, 'Missing execution version');
  required(Number.isSafeInteger(contract.gate.minNetTaskWins) && contract.gate.minNetTaskWins > 0
    && Number.isSafeInteger(contract.gate.maxRetentionLosses) && contract.gate.maxRetentionLosses >= 0, 'Invalid paired study gate');
  for (const [key, rows] of [['heldout', spec.splits.heldout], ['retention', spec.retention]]) {
    const frozen = contract.splits[key];
    required(rows.length > 0 && frozen.count === rows.length && new Set(rows.map(row => row.id)).size === rows.length
      && frozen.sha256 === await sha256Text(rows.map(row => JSON.stringify(row)).join('\n') + '\n'), 'Wrong frozen study items');
  }
  const metrics = studyScore(spec, adapter, receipt.base, receipt.candidate, fit.engine.version);
  return { verdict: metrics.passedStudy ? 'passed' : 'failed', metrics, failures: [],
    summary: `Held-out ${spec.task.description}: ${metrics.candidateCorrect}/${metrics.evaluated} correct with adapter, ${metrics.baseCorrect}/${metrics.evaluated} with base. Arithmetic controls: ${metrics.retention.candidateCorrect}/${metrics.retention.evaluated} with adapter, ${metrics.retention.baseCorrect}/${metrics.retention.evaluated} with base.` };
}
