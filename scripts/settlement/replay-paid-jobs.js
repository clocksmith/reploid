/** Replay the disposable pilot on a fresh Bitcoin Core node with no keys or Reploid service. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sats, withRegtest } from './bitcoin-regtest-core.js';
import { verifyPaidJobAgreement, verifyPaidJobDelivery } from './paid-job.js';

async function checkDeal(rpc, deal) {
  const { agreement, executionReceipt, inclusion, transactions, path } = deal;
  const digest = await verifyPaidJobAgreement(agreement);
  assert.equal(digest, deal.agreementDigest);
  const { rail, providers: [provider] } = agreement.terms;
  const keys = [rail.buyerKey, rail.providerKey, rail.arbiterKey];
  const escrow = await rpc('createmultisig', [2, keys, 'bech32']);
  assert.equal(escrow.address, rail.escrowAddress);

  async function confirmed(txid, blockHash, proof, hex) {
    assert.deepEqual(await rpc('verifytxoutproof', [proof]), [txid]);
    const tx = await rpc('getrawtransaction', [txid, true, blockHash]);
    assert.ok(tx.confirmations >= 1);
    assert.equal(tx.hex, hex);
    return tx;
  }
  const funding = await confirmed(deal.fundingTxid, inclusion.fundingBlock, inclusion.fundingProof, transactions.funding);
  const settlement = await confirmed(deal.settlementTxid, inclusion.settlementBlock, inclusion.settlementProof, transactions.settlement);
  const fundingHeight = (await rpc('getblockheader', [inclusion.fundingBlock])).height;
  const settlementHeight = (await rpc('getblockheader', [inclusion.settlementBlock])).height;
  assert.ok(fundingHeight < rail.refundHeight && fundingHeight < settlementHeight);
  const commitments = funding.vout.filter(out => out.scriptPubKey.type === 'nulldata');
  assert.equal(commitments.length, 1);
  assert.equal(commitments[0].scriptPubKey.hex, '6a20' + digest);
  assert.equal(commitments[0].value, 0);
  const locked = funding.vout.filter(out => out.scriptPubKey.address === escrow.address);
  assert.equal(locked.length, 1);
  assert.equal(locked[0].n, deal.vout);
  assert.equal(sats(locked[0].value), provider.amount + rail.spendFee);
  function checkSpend(tx, address) {
    assert.equal(tx.vin.length, 1);
    assert.equal(tx.vin[0].txid, funding.txid);
    assert.equal(tx.vin[0].vout, deal.vout);
    assert.equal(tx.vout.length, 1);
    assert.equal(tx.vout[0].scriptPubKey.address, address);
    assert.equal(sats(tx.vout[0].value), provider.amount);
  }
  const refund = await rpc('decoderawtransaction', [transactions.refund]);
  checkSpend(refund, rail.refundAddress);
  assert.equal(refund.locktime, rail.refundHeight);
  assert.equal(refund.vin[0].sequence, 0xfffffffe);
  assert.equal(refund.txid, deal.presignedRefundTxid);
  if (path === 'timeout') {
    assert.equal(executionReceipt, null);
    assert.equal(transactions.settlement, transactions.refund);
    assert.ok(settlementHeight > rail.refundHeight);
  } else {
    assert.ok(['cooperative', 'arbitrated'].includes(path));
    await verifyPaidJobDelivery(agreement, executionReceipt);
    checkSpend(settlement, provider.payoutAddress);
  }
  return { agreement: digest, funding: funding.txid, settlement: settlement.txid, destination: path === 'timeout' ? 'buyer' : 'provider',
    receivedSats: provider.amount, spendFeeSats: rail.spendFee };
}

if (process.argv.length !== 3) throw Error('Usage: node scripts/settlement/replay-paid-jobs.js <regtest-receipt.json>');
const record = JSON.parse(await readFile(process.argv[2], 'utf8'));
assert.equal(record.schema, 'reploid.bitcoin-regtest-pilot/v1');
assert.equal(record.network, 'regtest');
assert.deepEqual(record.deals.map(deal => deal.path).sort(), ['arbitrated', 'cooperative', 'timeout']);
const results = await withRegtest(async rpc => {
  for (const block of record.blocks) assert.equal(await rpc('submitblock', [block]), null);
  assert.equal(await rpc('getblockcount'), record.blocks.length);
  const results = [];
  for (const deal of record.deals) results.push(await checkDeal(rpc, deal));
  for (const field of ['agreement', 'funding', 'settlement']) {
    assert.equal(new Set(results.map(result => result[field])).size, results.length);
  }
  return results;
});
console.log(JSON.stringify({ network: 'regtest', blocks: record.blocks.length, verified: results }, null, 2));
