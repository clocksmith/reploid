import { documentText } from '../../scripts/document-text.js';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { assertRunsOnNode } from '../../server/jobs/node-model-check.js';
import { runJobsCommand } from '../../server/jobs/jobs-command.js';
import { signedJobsCapsule } from '../fixtures/node-jobs-capsule.js';
import { listPoolModels } from '../../shared/pool/model-contract.js';

const digest = character => `sha256:${character.repeat(64)}`;
const refusal = 'cannot run on a Node server';

describe('a signed model on a Node server', () => {
  it.each([2, 3])('admits only the verified v%i envelope, accepted digest and qualified operation', async version => {
    const { model, assertRunsHere } = await signedJobsCapsule({ version });
    const binding = model.executablePack;
    expect(binding.schema).toBe('doppler.capsule/v' + version);
    await expect(assertRunsHere(model)).resolves.toBeUndefined();
    await expect(assertRunsHere({ ...model, executablePack: { ...binding,
      acceptedTargetPlanDigests: [digest('1'), ...binding.acceptedTargetPlanDigests] } })).resolves.toBeUndefined();
    expect(() => assertRunsOnNode(model)).toThrow(refusal);
    for (const change of [{ envelopeDigest: digest('3') }, { requiredOperation: 'embed' },
      { acceptedTargetPlanDigests: [digest('4')] }, { acceptedTargetPlanDigests: [] },
      { capsuleId: '' }, { schema: 'unknown' }, { artifacts: [] }]) {
      await expect(assertRunsHere({ ...model, executablePack: { ...binding, ...change } })).rejects.toThrow(refusal);
    }
    const { capsuleId, ...fields } = binding;
    for (const schema of ['doppler.pack/v2', 'doppler.pack/v3']) {
      await expect(assertRunsHere({ ...model, executablePack: { ...fields, schema, packId: capsuleId } })).rejects.toThrow(refusal);
    }
    const qualification = { surface: 'node-webgpu', status: 'passed', operation: binding.requiredOperation };
    for (const change of [{ surface: 'browser-webgpu' }, { status: 'failed' }, { operation: 'embed' }]) {
      const plans = new Map([[binding.acceptedTargetPlanDigests[0], { modelId: model.modelId,
        envelopeDigest: binding.envelopeDigest, qualification: [{ ...qualification, ...change }] }]]);
      expect(() => assertRunsOnNode(model, plans)).toThrow(refusal);
    }
    await expect(assertRunsHere({ ...model, modelId: 'another' })).rejects.toThrow(refusal);
  });

  it.each(['production', 'browser', 'wrong operation', 'unsigned', 'damaged signature'])(
    'stops %s before opening the executor, a room or a GPU, with zero fetches', async kind => {
      const { model, capsule, assertRunsHere } = await signedJobsCapsule({
        surface: kind === 'browser' ? 'browser-webgpu' : 'node-webgpu',
        operation: kind === 'wrong operation' ? 'embed' : 'generate'
      });
      if (kind === 'unsigned') delete capsule.signature;
      if (kind === 'damaged signature') capsule.signature.signatureHex = '0'.repeat(128);
      const [enabled] = listPoolModels({ enabledOnly: true });
      const selected = kind === 'production' ? enabled : model;
      const opened = [], warnings = [];
      const refuse = name => async () => { opened.push(name); throw new Error(name); };
      const { fetch } = globalThis;
      globalThis.fetch = refuse('fetch');
      try {
        const code = await runJobsCommand(['provide', '--allow', digest('a'), '--state', '/nonexistent/reploid-jobs'], {
          warn: message => warnings.push(message), print: () => {},
          host: { models: async () => [selected], assertRunsHere: kind === 'production' ? assertRunsOnNode : assertRunsHere,
            executor: refuse('executor'), peerConnection: refuse('peerConnection'), engineService: refuse('engineService') }
        });
        expect({ code, opened }).toEqual({ code: 1, opened: [] });
        if (kind === 'unsigned' || kind === 'damaged signature') expect(warnings).toEqual([expect.stringMatching(/signature/i)]);
        else expect(warnings).toEqual([`${selected.modelId} cannot run on a Node server: none of its accepted plans is signed for one`]);
      } finally { globalThis.fetch = fetch; }
    });

  it('is what the guide says of every enabled model', async () => {
    const guide = documentText(await readFile('docs/native-participant.json', 'utf8'));
    expect(guide).toContain('No enabled model can run this way on a Node server yet');
    for (const enabled of listPoolModels({ enabledOnly: true })) {
      expect(guide).toContain(enabled.modelId);
      expect(() => assertRunsOnNode(enabled)).toThrow();
    }
  });
});
