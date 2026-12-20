// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { openRequestInference } from '../../self/zero/request-inference.js';

const identity = 'sha256:' + 'a'.repeat(64);
const listing = async peers => {
  const host = openRequestInference({ location: new URL('https://replo.id/zero'), storage: null,
    createMesh: () => ({ connect: async () => {}, close: async () => {}, getSwarmSnapshot: () => ({ peers }), hasAvailableProvider: () => true }) });
  try { return (await host.inference.listModels()).models.map(model => model.id); } finally { await host.close(); }
};

describe('the models a request-only tab lists', () => {
  it.each([['an untrimmed name', ' served'], ['a name over 256 characters', 'x'.repeat(257)], ['a name that is not text', 7]])(
    'leaves out a computer that advertises %s and keeps the others', async (_label, model) => {
      expect(await listing([{ peerId: 'bad', model, modelIdentity: identity }, { peerId: 'good', model: 'served', modelIdentity: identity }])).toEqual(['served']);
    });
});
