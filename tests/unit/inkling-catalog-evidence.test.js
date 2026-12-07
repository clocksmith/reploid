import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createAdapterEvidence } from '../../apps/poolday/host/adapter-evidence.js';
import { projectModelDirectory } from '../../apps/poolday/host/decisions/models.js';
import { verifyPairedStudy } from '../../apps/poolday/pool/paired-exact-study.js';
import { prepareStudy } from '../../scripts/inkling-adapter-study.js';
import { resolveServedFile } from '../../server/browser-roots.js';

const evidenceDir = 'docs/evidence/inkling-adapter-studies/tensor-byte-range/';
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const [baseModel] = (await read(resolveServedFile('config/chat-models.json'))).filter(model => model.id === 'inkling-2-mini-text-bf16-af32');
const adapter = baseModel.availableAdapters.find(entry => entry.id === 'inkling-tensor-byte-range-723d55cd6fd306fc');
const spec = await read(resolveServedFile(adapter.evaluation.spec.url));
const receipt = await read(resolveServedFile(adapter.evaluation.receipt.url));
const context = { spec, receipt, specSha256: adapter.evaluation.spec.sha256, adapter, baseModel };

describe('manual Inkling Tensor Byte Range catalog selection', () => {
  it('binds the enrolled answers to the frozen items, actual fit, and unmodified raw arm output', async () => {
    expect(adapter.publication).toBeUndefined();
    const study = prepareStudy(spec.id);
    expect(spec.contract).toEqual(study.contract);
    expect(spec.splits.heldout).toEqual(study.splits.heldout);
    expect(spec.retention).toEqual(study.retention);
    expect(receipt.fit).toEqual(await read(evidenceDir + 'fit.json'));
    for (const arm of ['base', 'candidate']) {
      const originals = (await readFile(evidenceDir + arm + '.jsonl', 'utf8')).trim().split('\n').map(JSON.parse);
      expect(receipt[arm]).toHaveLength(originals.length);
      originals.forEach((row, i) => {
        expect(row.studyBinding).toEqual(receipt.fit);
        expect(row).toMatchObject(receipt[arm][i]);
      });
    }
    const comparison = await read(evidenceDir + 'comparison.json');
    const { metrics } = await verifyPairedStudy(context);
    expect(comparison).toMatchObject(metrics);
    expect(metrics).toMatchObject({ evaluated: 24, baseCorrect: 4, candidateCorrect: 15, wins: 11, losses: 0,
      retention: { evaluated: 8, baseCorrect: 7, candidateCorrect: 7, losses: 0 } });
  });

  it('shows checked task and control counts in the model directory only after replay', async () => {
    const models = [baseModel];
    const host = createAdapterEvidence({ models, fetchImpl: async url => new Response(await readFile(resolveServedFile(url))) });
    const row = () => projectModelDirectory({ models, adapterEvidence: host.snapshot() }).models[0].adapters.find(entry => entry.id === adapter.id);
    expect(row().hasReceipt).toBe(false);
    await host.ready;
    expect(host.snapshot()[adapter.identity].status).toBe('passed');
    expect(row()).toMatchObject({ name: 'Tensor Byte Range', hasReceipt: true,
      evaluationLabel: 'Held-out tensor byte ranges: 15/24 correct with adapter, 4/24 with base. Arithmetic controls: 7/8 with adapter, 7/8 with base.' });
  });

  it('rejects substituted weights, changed expectations and an answer recorded on a different base', async () => {
    await expect(verifyPairedStudy({ ...context, adapter: { ...adapter, artifact: { ...adapter.artifact, hash: baseModel.identity } } })).rejects.toThrow('Wrong study');
    const changed = structuredClone(spec);
    changed.splits.heldout[0].expected = 'bytes=0-0';
    await expect(verifyPairedStudy({ ...context, spec: changed })).rejects.toThrow('Wrong frozen study items');
    const other = structuredClone(receipt);
    other.candidate[0].modelIdentity = adapter.identity;
    await expect(verifyPairedStudy({ ...context, receipt: other })).rejects.toThrow('Wrong executed identity');
  });

  it('fails the original gate if the candidate only repeats the base answers', async () => {
    const other = structuredClone(receipt);
    other.candidate.forEach((row, index) => { row.text = other.base[index].text; });
    expect((await verifyPairedStudy({ ...context, receipt: other })).verdict).toBe('failed');
  });
});
