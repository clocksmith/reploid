// @vitest-environment node
import { it, expect } from 'vitest';
import { identityOf } from '../helpers/settlement-golden.js';
import { measureWholeModelReceipt } from '../../packages/reploid/src/artifacts/whole-model-receipt.js';
import { createAttemptEvidenceSigner } from '../../packages/reploid/src/mesh/partitions/partition-attempt-evidence.js';
import { acceptMeshOperationCharge, openMeshOperationCharge, wholeModelOperationPlanDigest } from '../../packages/reploid/src/mesh/operation-envelope.js';

it('counts a sampled stop token in the paid total and refuses a provider close over the signed ceiling', async () => {
  const [payer, worker] = await Promise.all([1, 2].map(identityOf));
  const model = { id: 'qwen', identity: 'sha256:' + 'a'.repeat(64) };
  const planDigest = await wholeModelOperationPlanDigest({ operation: 'generate', modelId: model.id, manifestDigest: model.identity, recipient: worker.peerId });
  const measured = await measureWholeModelReceipt([{ role: 'user', content: 'Say blue' }], {
    modelIdentity: model.identity, content: 'blue', completion: { schema: 'doppler.generation-completion/v1',
      generatedTokenCount: 2, promptTokenCount: 3, stopReason: 'stop-token' }
  });
  const execution = { units: measured.outputTokens, outputDigest: measured.outputDigest, stopReason: measured.stopReason };
  expect(execution).toMatchObject({ units: 2, stopReason: 'stop-token' });
  for (const cap of [1, 2, 8]) {
    const requestId = 'output-' + cap;
    const charge = await openMeshOperationCharge({ signer: createAttemptEvidenceSigner({ identity: payer }), requestId, planDigest,
      recipient: worker.peerId, reservationId: 'test-reservation-' + cap, maxCostUnits: cap,
      policy: { schema: 'reploid.service-credit-policy/v1', version: 'test/1', unit: 'noncash-service-credit',
        creditsPerOutputToken: 1, maxDebt: 8, maxOutputTokens: 8, maxPendingPerComputer: 1, maxClockSkewMs: 1000,
        maxRequestMs: 60000, allowSameOwner: false, wholeModelUnclaimedReleaseMs: 120000, maxUnacknowledgedOutputs: 1 } });
    const accepted = await acceptMeshOperationCharge({ signer: createAttemptEvidenceSigner({ identity: worker }), requestId, planDigest,
      consumer: payer.peerId, settlement: { terms: charge.terms, charge: charge.charge } });
    await charge.accept(accepted.acceptance);
    expect(accepted.maxCostUnits).toBe(cap);
    if (cap === 1) {
      await expect(accepted.close(execution)).rejects.toThrow('Measured output (2 units) exceeds the signed maximum (1)');
      await expect(accepted.fault()).resolves.toMatchObject({ reservationId: 'test-reservation-1' });
    } else {
      const receipt = await accepted.close(execution);
      expect(receipt).toMatchObject({ steps: 2, output: { count: 2, stopReason: 'stop-token' } });
      await expect(charge.acknowledge({ ...execution, receipt })).resolves.toMatchObject({ count: 2 });
    }
  }
});
