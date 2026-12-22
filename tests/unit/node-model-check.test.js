import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { assertRunsOnNode } from '../../server/jobs/node-model-check.js';
import { runJobsCommand } from '../../server/jobs/jobs-command.js';
import { listPoolModels } from '../../shared/pool/model-contract.js';

const digest = character => `sha256:${character.repeat(64)}`;
const model = { modelId: 'protein', executablePack: { requiredOperation: 'encodeSequence', acceptedTargetPlanDigests: [digest('1'), digest('2')] } };

describe('a signed model on a Node server', () => {
  it('is offered when an accepted plan is signed for its operation there', () => {
    expect(() => assertRunsOnNode(model, new Map([[digest('2'), ['encodeSequence']]]))).not.toThrow();
  });

  it.each([['no plan', []], ['only a plan this release does not accept', [[digest('3'), ['encodeSequence']]]],
    ['only another operation', [[digest('1'), ['generate']]]]])('is refused when %s is', (_name, plans) => {
    expect(() => assertRunsOnNode(model, new Map(plans))).toThrow('protein cannot run on a Node server');
  });

  it('stops provide before it opens a GPU, a room or an executor, and fetches nothing', async () => {
    const opened = [], warnings = [];
    const refuse = name => async () => { opened.push(name); throw new Error(name); };
    const { fetch } = globalThis;
    globalThis.fetch = refuse('fetch');
    try {
      const [enabled] = listPoolModels({ enabledOnly: true });
      const code = await runJobsCommand(['provide', '--allow', digest('a'), '--state', '/nonexistent/reploid-jobs'], { warn: message => warnings.push(message), print: () => {},
        host: { models: async () => [enabled], assertRunsHere: assertRunsOnNode, executor: refuse('executor'), peerConnection: refuse('peerConnection'), engineService: refuse('engineService') } });
      expect({ code, opened }).toEqual({ code: 1, opened: [] });
      expect(warnings).toEqual([`${enabled.modelId} cannot run on a Node server: none of its accepted plans is signed for one`]);
    } finally { globalThis.fetch = fetch; }
  });

  it('is what the guide says of every enabled model', async () => {
    const guide = await readFile('docs/native-participant.md', 'utf8');
    expect(guide).toContain('No enabled model can run this way on a Node server yet');
    for (const enabled of listPoolModels({ enabledOnly: true })) {
      expect(guide).toContain(enabled.modelId);
      expect(() => assertRunsOnNode(enabled)).toThrow();
    }
  });
});
