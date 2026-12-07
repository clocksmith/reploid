/** CPU-only preparation and paired scoring; only the explicit run subcommand executes Doppler. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { parseLoRATensorName } from 'dopplerx/training';
import { boundedInklingEvaluation, checkBoundedArms } from './inkling-bounded-evaluation.js';
import { loadLocalFit, restoreLocalFit } from './inkling-local-fit.js';
import { runPrompts } from './adapter-evaluation.js';
import { supportedLoRAModulesForManifest } from './prepare-adapter-entry.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const revision = 'a315a4ce2f79eeccab728956700d1294acf8a9da';
const baseIdentity = 'sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17';
const modelId = 'inkling-2-mini-text-bf16-af32';
const modelManifest = 'shared/config/model-manifests/' + baseIdentity.slice(7) + '.json';
const digest = text => 'sha256:' + createHash('sha256').update(text).digest('hex');
const repoText = file => execFileSync('git', ['show', revision + ':' + file], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const jsonLines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const parseLines = text => text.trim().split('\n').map(line => JSON.parse(line));
const required = (condition, message) => { if (!condition) throw Error(message); };
const key = (...parts) => digest(JSON.stringify(parts));
const ordinal = text => Number.parseInt(text.slice(7, 15), 16);
function order(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
const prompt = (instruction, data) => [{ role: 'system', content: instruction }, { role: 'user', content: JSON.stringify(data) }];

const tasks = {
  'dependency-range': {
    source: 'package-lock.json',
    rows(lock) {
      return Object.entries(lock.packages).filter(([location, entry]) => location.includes('node_modules/') && Object.keys(entry.dependencies ?? {}).length >= 2)
        .map(([location, entry]) => {
          const group = location.split('node_modules/').at(-1);
          const dependencies = Object.entries(entry.dependencies);
          const wanted = dependencies[ordinal(key(location)) % dependencies.length][0];
          return { group, messages: prompt('Return only a JSON string containing the declared version range of the requested direct dependency. Use its declaration exactly, including prefixes.',
            { package: group, version: entry.version, dependencies: Object.fromEntries(dependencies), requested: wanted }), expected: entry.dependencies[wanted] };
        });
    }
  },
  'tensor-byte-range': {
    source: modelManifest,
    rows(manifest) {
      return Object.entries(manifest.tensors).filter(([, t]) => /^layer\.\d+$/.test(t.group) && Number.isSafeInteger(t.offset) && Number.isSafeInteger(t.size))
        .map(([name, t]) => ({ group: t.group, messages: prompt('Return the HTTP byte range header value as a JSON string to read exactly this tensor from its shard. Offsets start at zero and the last byte in a Range header is inclusive.',
          { name, shard: t.shard, offset: t.offset, storedBytes: t.size, dtype: t.dtype, shape: t.shape }), expected: 'bytes=' + t.offset + '-' + (t.offset + t.size - 1) }));
    }
  },
  'cache-repair': {
    source: 'apps/poolday/config/browser-bundle-manifest.json',
    rows(manifest) {
      return manifest.files.map(file => {
        // These cache readings are controlled scenarios. File sizes and expected digests come from the shipped inventory.
        const studyCase = ordinal(key(file.path)) % 4;
        const observed = studyCase === 0 ? null : { bytes: file.byteLength, sha256: file.sha256 };
        if (studyCase === 2) observed.bytes += 1;
        if (studyCase === 3) observed.sha256 = file.sha256.slice(0, -1) + (file.sha256.endsWith('0') ? '1' : '0');
        return { group: file.sha256, messages: prompt('Classify this offline cache entry. Return only one JSON string: "missing" if absent, "wrong-size" if its length differs, "wrong-digest" if only its hash differs, or "verified" if both match.',
          { path: file.path, expected: { bytes: file.byteLength, sha256: file.sha256 }, observed }),
          expected: ['missing', 'verified', 'wrong-size', 'wrong-digest'][studyCase] };
      });
    }
  }
};

export function prepareStudy(taskId) {
  const task = tasks[taskId];
  required(task, 'Unknown task. Choose ' + Object.keys(tasks).join(', '));
  const source = repoText(task.source);
  const sourceRows = task.rows(JSON.parse(source));
  const groups = [...new Set(sourceRows.map(row => row.group))].sort((a, b) => order(key(taskId, a), key(taskId, b)));
  const splits = { train: [], validation: [], heldout: [] };
  const splitCycle = ['train', 'train', 'train', 'validation', 'heldout'];
  const splitByGroup = new Map(groups.map((group, i) => [group, splitCycle[i % splitCycle.length]]));
  const splitSizes = { train: { min: 64, max: 96 }, validation: { min: 16, max: 16 }, heldout: { min: 24, max: 24 } };
  const seen = new Set();
  for (const row of sourceRows) {
    const id = key(taskId, row.messages);
    if (seen.has(id)) continue;
    seen.add(id);
    splits[splitByGroup.get(row.group)].push({ id, ...row });
  }
  for (const [name, rows] of Object.entries(splits)) {
    rows.sort((a, b) => order(a.id, b.id));
    rows.splice(splitSizes[name].max);
    required(rows.length >= splitSizes[name].min, 'Insufficient disjoint records in ' + name);
  }
  const retentionSource = repoText('docs/evidence/grounded-writer/retention.jsonl');
  const retention = parseLines(retentionSource).map(row => ({ id: key('retention', row.question),
    messages: [{ role: 'system', content: 'Return just the numerical answer.' }, { role: 'user', content: row.question }], expected: String(row.answer) }));
  const manifest = JSON.parse(repoText(modelManifest));
  const contract = { task: taskId, sourceRevision: revision, source: task.source, sourceHash: digest(source),
    retentionSourceHash: digest(retentionSource), base: { id: modelId, identity: baseIdentity, repo: 'thinkingmachines/Inkling-2-Mini', revision: 'c9d028302cd0f035fdf8e7e91f089a4ce94d2195' },
    targetModules: supportedLoRAModulesForManifest(manifest), gate: { minNetTaskWins: 6, maxRetentionLosses: 0 }, generation: { maxTokens: 64, useChatTemplate: true },
    splits: Object.fromEntries(Object.entries({ ...splits, retention }).map(([name, rows]) => [name, { count: rows.length, sha256: digest(jsonLines(rows)) }])) };
  return { contract, splits, retention };
}

function evaluationPrompts(study) {
  return [['task', study.splits.heldout], ['retention', study.retention]].flatMap(([suite, rows]) => rows.map(({ id, messages }) => ({ id, suite, messages })));
}

function scoreArm(rows, study, executed, runtimeVersion) {
  const byId = new Map(rows.map(row => [row.suite + ':' + row.id, row]));
  const evaluated = evaluationPrompts(study);
  required(rows.length === evaluated.length && byId.size === rows.length, 'Incomplete or duplicate output rows');
  return evaluated.map(({ suite, id }, i) => {
    const row = byId.get(suite + ':' + id);
    required(row && row.modelIdentity === baseIdentity && JSON.stringify(row.adapterIdentities) === JSON.stringify(executed)
      && row.runtimeVersion === runtimeVersion && typeof row.text === 'string', 'Wrong executed identity, version or missing output: ' + id);
    const text = row.text.trim();
    if (suite === 'retention') return text === study.retention[i - study.splits.heldout.length].expected;
    try { return JSON.parse(text) === study.splits.heldout[i].expected; } catch { return false; }
  });
}

// Exported PEFT tensors are stored in [output, input] order; fixed-loop repeats share physical weights.
const matrices = { q_proj: 'q_proj.linear', k_proj: 'k_proj.linear', v_proj: 'v_proj.linear',
  o_proj: 'o_proj.linear', o_gate_proj: 'o_proj.gate_proj' };

export function validateProjectionCoverage(header, rank) {
  const manifest = JSON.parse(repoText(modelManifest));
  required(Number.isSafeInteger(rank) && rank > 0, 'Invalid LoRA rank');
  const expected = new Map();
  for (let layer = 0; layer < manifest.architecture.numLayers; layer++) {
    for (const [projection, tensor] of Object.entries(matrices)) {
      const [out, input] = manifest.tensors[`model.layers.${layer}.self_attn.${tensor}.weight`].shape;
      expected.set(`${layer}/${projection}/a`, [rank, input]);
      expected.set(`${layer}/${projection}/b`, [out, rank]);
    }
  }
  for (const [name, descriptor] of Object.entries(header)) {
    if (name === '__metadata__') continue;
    const parsed = parseLoRATensorName(name);
    const key = parsed && `${parsed.layer}/${parsed.module}/${parsed.kind}`;
    const shape = expected.get(key);
    required(shape && JSON.stringify(shape) === JSON.stringify(descriptor.shape), 'Unexpected or wrong-shape adapter tensor: ' + name);
    expected.delete(key);
  }
  required(expected.size === 0, 'Missing trained projections: ' + [...expected.keys()].slice(0, 4).join(', '));
}

export function studyScore(study, adapter, baseRows, candidateRows, version) {
  required(/^sha256:[a-f0-9]{64}$/.test(adapter.identity) && adapter.baseModelIdentity === baseIdentity
    && JSON.stringify([...adapter.manifest.targetModules].sort()) === JSON.stringify(study.contract.targetModules), 'Adapter must match the exact base and five targets');
  const base = scoreArm(baseRows, study, [], version);
  const candidate = scoreArm(candidateRows, study, [adapter.identity], version);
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
  return { task: study.contract.task, adapter: adapter.identity, base: baseIdentity, runtimeVersion: version, evaluated: n,
    baseCorrect: sum(base.slice(0, n)), candidateCorrect: sum(candidate.slice(0, n)), wins, losses, byGroup,
    retention: { evaluated: study.retention.length, baseCorrect: sum(base.slice(n)), candidateCorrect: sum(candidate.slice(n)), losses: retentionLosses },
    passedStudy: wins - losses >= study.contract.gate.minNetTaskWins && retentionLosses <= study.contract.gate.maxRetentionLosses };
}

export function checkFitBindings(binding, rows) {
  for (const row of rows) required(isDeepStrictEqual(row.studyBinding, binding), 'Output row belongs to a different local fit');
}

async function main() {
  const [action, taskId, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: { ...Object.fromEntries(['out', 'base', 'candidate', 'arm', 'entry', 'fit-directory', 'model-directory', 'adapter-file', 'context-tokens'].map(name => [name, { type: 'string' }])), 'bounded-prefill': { type: 'boolean' } } });
  const study = prepareStudy(taskId);
  required(values.out, '--out is required');
  required(!values['bounded-prefill'] || values['fit-directory'] && ['run', 'score'].includes(action), '--bounded-prefill requires a local-fit run or score');
  required(values['context-tokens'] === undefined || values['bounded-prefill'], '--context-tokens requires --bounded-prefill');
  if (action === 'prepare') {
    await mkdir(values.out);
    const files = { 'contract.json': JSON.stringify(study.contract, null, 2) + '\n', 'evaluation.jsonl': jsonLines(evaluationPrompts(study)) };
    for (const name of ['train', 'validation']) files[name + '.jsonl'] = jsonLines(study.splits[name].map(({ messages, expected }) => ({
      messages: [...messages, { role: 'assistant', content: JSON.stringify(expected) }] })));
    for (const [name, contents] of Object.entries(files)) await writeFile(path.join(values.out, name), contents, { flag: 'wx' });
    return;
  }
  if (action === 'restore-fit') {
    required(values['fit-directory'] && !values.entry && !values['adapter-file'], 'restore-fit requires --fit-directory with training.json and fit.json');
    const binding = await restoreLocalFit(study, values['fit-directory'], values.out);
    console.log(JSON.stringify(binding));
    return;
  }
  required(['verify-fit', 'run', 'score'].includes(action), 'Choose prepare, restore-fit, verify-fit, run or score');
  required(Boolean(values['fit-directory']) !== Boolean(values.entry), 'Choose exactly one of --fit-directory or --entry');
  required(!values['fit-directory'] || !values['adapter-file'], 'A local fit supplies its own verified export');
  const fit = values['fit-directory'] ? await loadLocalFit(study, values['fit-directory']) : null;
  if (action === 'verify-fit') {
    required(fit, 'verify-fit requires --fit-directory');
    return writeFile(values.out, JSON.stringify(fit.binding, null, 2) + '\n', { flag: 'wx' });
  }
  const entry = fit?.entry ?? JSON.parse(await readFile(values.entry));
  const adapterFile = fit?.adapterFile ?? values['adapter-file'];
  required(entry.baseModelIdentity === baseIdentity && JSON.stringify([...(entry.manifest?.targetModules ?? [])].sort()) === JSON.stringify(study.contract.targetModules),
    'Expected Inkling adapter entry with all five targets');
  const base = JSON.parse(repoText('shared/config/chat-models.json')).find(row => row.id === modelId && row.identity === baseIdentity);
  const evaluation = values['bounded-prefill'] ? boundedInklingEvaluation(base, study.contract.generation.maxTokens,
    values['context-tokens'] === undefined ? undefined : Number(values['context-tokens'])) : null;
  if (action === 'run') {
    required(base && values['model-directory'] && adapterFile, 'Need pinned model directory and candidate safetensors');
    required(!process.env.DOPPLER_SOURCE_URL, 'Unset DOPPLER_SOURCE_URL to evaluate the packaged engine');
    required(entry.weightsLayout === 'peft', 'Expected PEFT layout');
    const bytes = await readFile(adapterFile);
    required(digest(bytes) === entry.artifact.hash, 'Adapter bytes differ from staged entry');
    const headerSize = Number(bytes.readBigUInt64LE(0));
    required(Number.isSafeInteger(headerSize) && headerSize > 0 && headerSize <= bytes.length - 8, 'Invalid safetensors header');
    validateProjectionCoverage(JSON.parse(bytes.subarray(8, 8 + headerSize)), entry.manifest.rank);
    return runPrompts({ spec: study.contract, prompts: evaluationPrompts(study), arm: values.arm, modelDirectory: values['model-directory'],
      adapterFile, out: values.out, evaluation, studyBinding: fit?.binding, localCatalog: { baseModel: { ...base, availableAdapters: [entry] }, adapter: entry } });
  }
  const pin = JSON.parse(repoText('shared/config/doppler-package.json'));
  const baseRows = parseLines(await readFile(values.base, 'utf8')), candidateRows = parseLines(await readFile(values.candidate, 'utf8'));
  const recordedRows = [...baseRows, ...candidateRows];
  if (fit) checkFitBindings(fit.binding, recordedRows);
  else required(recordedRows.every(row => !Object.hasOwn(row, 'studyBinding')), 'Local-fit outputs require their --fit-directory for scoring');
  const boundedEvaluation = checkBoundedArms(evaluation, baseRows, candidateRows);
  const report = studyScore(study, entry, baseRows, candidateRows, pin.version);
  await writeFile(values.out, JSON.stringify({ contract: study.contract, ...(fit ? { studyBinding: fit.binding } : {}), ...(boundedEvaluation ? { boundedEvaluation } : {}), ...report }, null, 2) + '\n', { flag: 'wx' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
