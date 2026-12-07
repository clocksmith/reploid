// Prepare the frozen private pilot or score both identity-bound arm outputs from the existing native runner.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { sha256Hex } from '../../../packages/reploid/src/artifacts/signatures.js';
import { computeAdapterEvaluation } from '../../../apps/poolday/pool/adapter-evaluation.js';
import { retentionMessages, scoreEntities, scoreFinalNumber, taskMessages } from '../../../scripts/adapter-evaluation.js';
import catalog from '../../../shared/config/chat-models.json' with { type: 'json' };
import engine from '../../../shared/config/doppler-package.json' with { type: 'json' };

const load = async path => {
  const bytes = await readFile(path);
  return { json: JSON.parse(bytes), hash: await sha256Hex(bytes) };
};
const spec = await load(new URL('../../../apps/poolday/config/adapter-evaluations/ner-json-people-places-dates-v1.json', import.meta.url));
assert.equal(spec.hash, 'sha256:234485846e8648926d93100259e9cc4d67967f739afbb850fd09697c7da7e218');
const panel = await load(new URL('../../../docs/evidence/qwen-ner/qualification-panel.json', import.meta.url));
assert.equal(panel.hash, 'sha256:420a288445e9aa37f5d7b205d480cb2d1467ce0ec57fdd9aa8e5af005559c1a2');
const base = catalog.find(m => m.id === 'qwen-3-5-0-8b-q4k-ef16-af32-vf16');
const adapter = base.availableAdapters.find(a => a.id === 'qwen35-0-8b-ner-json-lora');
const prompts = [];
for (const suite of ['task', 'retention']) {
  for (const item of panel.json[suite]) {
    const messages = (suite === 'task' ? taskMessages : retentionMessages)(spec.json, item);
    const id = await sha256Hex(JSON.stringify([suite, messages]));
    prompts.push({ suite, id, messages, generation: spec.json.generation });
  }
}
const command = process.argv[2];
if (command === 'prompts') {
  await writeFile(process.argv[3], prompts.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ prompts: prompts.length, panelDigest: panel.hash, decodingSpec: spec.hash }));
} else if (command === 'score') {
  const arms = [];
  const outputDigests = [];
  for (const [index, file] of process.argv.slice(3, 5).entries()) {
    const bytes = await readFile(file);
    outputDigests.push(await sha256Hex(bytes));
    const rows = bytes.toString('utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, prompts.length);
    for (const [i, row] of rows.entries()) {
      assert.equal(row.suite, prompts[i].suite);
      assert.equal(row.id, prompts[i].id);
      assert.equal(row.modelIdentity, base.identity);
      assert.deepEqual(row.adapterIdentities, index ? [adapter.identity] : []);
      assert.equal(row.runtimeVersion, engine.version);
      assert.equal(typeof row.text, 'string');
    }
    arms.push(rows);
  }
  assert.equal(arms.length, 2, 'Both arm outputs are required');
  const scored = (suite, offset) => panel.json[suite].map((item, i) => {
    const score = arm => suite === 'task' ? scoreEntities(item.gold, arms[arm][offset + i].text, spec.json.task.output.keys)
      : scoreFinalNumber(item.answer, arms[arm][offset + i].text);
    return { base: score(0), candidate: score(1) };
  });
  const result = computeAdapterEvaluation(spec.json, scored('task', 0), scored('retention', panel.json.task.length));
  console.log(JSON.stringify({ stage: 'private authored pilot', panelDigest: panel.hash, decodingSpec: spec.hash,
    outputDigests, baseIdentity: base.identity, adapterIdentity: adapter.identity, ...result }, null, 2));
} else throw new Error('Use prompts OUTPUT.jsonl or score BASE.jsonl CANDIDATE.jsonl');
