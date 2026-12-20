import { expect, it } from 'vitest';
import { defineEngine } from '../../packages/reploid/src/engine/index.js';
import { createTabInference } from '../../shared/host/tab-inference.js';

const digest = 'a'.repeat(64), pin = { id: 'toy-model', identity: 'sha256:' + digest };
const event = fields => ({ schema: 'doppler.generation-event/v1', ...fields });

/** An engine with nothing of Doppler in it: it answers with the question, upside down. */
function toyEngine() {
  const opened = [];
  const engine = defineEngine({ name: 'toy', capabilities: {}, wholeModel: () => ({
    async open({ source }) {
      opened.push(source);
      return { loaded: true, modelId: pin.id, manifestHash: digest, activeLoRA: null, resetGenerationState: async () => {},
        async *stream(messages) {
          const outputText = [...messages.at(-1).content].reverse().join('');
          yield event({ type: 'text-delta', text: outputText });
          yield event({ type: 'complete', outputText });
        } };
    },
    async close() {}
  }) });
  return { engine, opened, model: { ...pin, name: 'Toy', provider: 'doppler' } };
}

// Two names an engine still has to take over from Doppler: its event schema, and `provider: 'doppler'` on its models.
it('a browser tab answers with another engine in place of Doppler', async () => {
  const { engine, opened, model } = toyEngine();
  const tab = createTabInference({ models: [model], service: engine.wholeModel(),
    held: { has: () => true, list: async () => [model], source: async () => 'toy-source', close: async () => {} } });
  const plan = await tab.inference.prepare({ model: pin, execution: { protection: 'plaintext', route: 'local',
    allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] } });
  const run = await tab.inference.run({ planId: plan.id, requestId: 'toy', input: { messages: [{ role: 'user', content: 'abc' }] } });
  const result = await run.result;
  expect(result.error ?? null).toBeNull();
  expect(result).toMatchObject({ status: 'completed', output: { text: 'cba' } });
  expect(opened).toHaveLength(1);
  await tab.close();
});
