// The first quote is signed by B. Its job ID commits to the exact purchase B selected from C.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyUsdcQuote } from '@reploid/payments';

export function rehearsalJobId(kind, ...parts) {
  const bytes = JSON.stringify(['reploid.earn-spend/v2', kind, ...parts]);
  return createHash('sha256').update(bytes).digest('hex').slice(0, 32);
}

export async function checkChosenPurchase(jobs, wallets, earningEnvelope, purchaseEnvelope) {
  const earning = await verifyUsdcQuote(earningEnvelope, { expectedPayer: wallets.a, expectedPayee: wallets.b, now: null });
  const purchase = await verifyUsdcQuote(purchaseEnvelope, { expectedPayer: wallets.b, expectedPayee: wallets.c, now: null });
  assert.equal(earning.genesisHash, purchase.genesisHash);
  assert.equal(earning.mint, purchase.mint);
  assert.equal(purchase.jobId, rehearsalJobId('purchase', jobs.purchase), 'Purchase job differs from the chosen work');
  assert.equal(earning.jobId, rehearsalJobId('earn', jobs.earning, purchase.reference), 'Earning quote omits the chosen purchase');
}
