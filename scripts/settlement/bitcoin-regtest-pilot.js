/** Whole-job paid settlement on a disposable, disconnected Bitcoin Core 29 regtest. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createReceiptDraft, countersignReceipt, signReceiptDraft } from '../../packages/reploid/src/artifacts/receipt.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { btc, sats, newKey, signEscrow, withRegtest, prepareEscrowFunding, checkEscrowFunding } from './bitcoin-regtest-core.js';
import { paidJobDigest, signPaidJob, verifyPaidJobAgreement, verifyPaidJobDelivery } from './paid-job.js';

const wallets = ['buyer', 'provider', 'arbiter'];
const now = () => Math.floor(Date.now() / 1000);
const mine = (rpc, address, blocks = 1) => rpc('generatetoaddress', [blocks, address]);

async function offer(rpc, buyer, provider) {
  const keys = await Promise.all(wallets.map(wallet => newKey(rpc, wallet)));
  const escrow = await rpc('createmultisig', [2, keys.map(key => key.pubkey), 'bech32']);
  const terms = {
    schema: 'reploid.paid-job/v1', jobId: randomBytes(16).toString('hex'),
    modelIdentity: await hashJson('pilot-fixture-model'), serviceDigest: await hashJson('one completed fixture answer'),
    buyerId: buyer.peerId, providers: [{ participantId: provider.peerId,
      payoutAddress: await rpc('getnewaddress', ['', 'bech32'], 'provider'), amount: 100000 }],
    rail: { network: 'bitcoin-regtest', asset: 'sat', escrowAddress: escrow.address,
      refundAddress: await rpc('getnewaddress', ['', 'bech32'], 'buyer'),
      refundHeight: await rpc('getblockcount') + 4, spendFee: 1000,
      buyerKey: keys[0].pubkey, providerKey: keys[1].pubkey, arbiterKey: keys[2].pubkey },
    acceptBy: now() + 300,
  };
  const signatures = await Promise.all([buyer, provider].map(party => signPaidJob(terms, party)));
  return { agreement: { terms, signatures }, keys };
}

async function fund(rpc, agreement, keys) {
  const digest = await verifyPaidJobAgreement(agreement, { at: now() });
  const { rail, providers: [provider] } = agreement.terms;
  return prepareEscrowFunding(rpc, rail, provider.amount, digest, keys);
}

async function admit(rpc, agreement, coins) {
  const digest = await verifyPaidJobAgreement(agreement, { at: now() });
  const { rail, providers: [provider] } = agreement.terms;
  await checkEscrowFunding(rpc, rail, provider.amount, digest, coins);
}

async function acceptedDelivery(agreement, buyer, provider) {
  const digest = await paidJobDigest(agreement.terms);
  const draft = await createReceiptDraft({ version: 2, provider: provider.peerId, consumer: buyer.peerId,
    jobHash: 'request:' + digest, model: 'regtest-fixture', modelIdentity: agreement.terms.modelIdentity,
    inputDigest: await hashJson('fixture input'), outputDigest: await hashJson('fixture output'), adapterIdentities: [],
    inputTokens: 2, outputTokens: 1, status: 'completed', usage: 'raw-model-tokens/v1',
    stopReason: 'eos', cleanup: 'settled', ownerPolicyDigest: null });
  const signed = await signReceiptDraft(draft, provider);
  await assert.rejects(verifyPaidJobDelivery(agreement, signed), /both execution signatures/);
  return countersignReceipt(signed, buyer);
}

async function rehearse(rpc, path, buyer, provider, miner) {
  const { agreement, keys } = await offer(rpc, buyer, provider);
  const { coins, hex, refund, fundingFeeSats } = await fund(rpc, agreement, keys);
  const { rail, providers: [payee] } = agreement.terms;
  await assert.rejects(admit(rpc, agreement, coins), /confirmed unspent/);
  assert.equal(await rpc('sendrawtransaction', [hex]), coins.txid);
  await assert.rejects(admit(rpc, agreement, coins), /confirmed unspent/);
  const [fundingBlock] = await mine(rpc, miner);
  await admit(rpc, agreement, coins);
  const [early] = await rpc('testmempoolaccept', [[refund]]);
  assert.equal(early.allowed, false);
  assert.equal(early['reject-reason'], 'non-final');
  let executionReceipt = null;
  let settlement = refund;
  let recipient = rail.refundAddress;
  let wallet = 'buyer';
  if (path === 'timeout') {
    await assert.rejects(verifyPaidJobDelivery(agreement, null));
    await mine(rpc, miner, rail.refundHeight - await rpc('getblockcount'));
    await assert.rejects(admit(rpc, agreement, coins), /refund already available/);
  } else {
    executionReceipt = await acceptedDelivery(agreement, buyer, provider);
    await verifyPaidJobDelivery(agreement, executionReceipt);
    const coSigner = path === 'arbitrated' ? 'arbiter' : 'buyer';
    settlement = await signEscrow(rpc, coins, [{ [payee.payoutAddress]: btc(payee.amount) }], ['provider', coSigner]);
    recipient = payee.payoutAddress;
    wallet = 'provider';
  }
  const [allowed] = await rpc('testmempoolaccept', [[settlement]]);
  assert.ok(allowed.allowed, JSON.stringify(allowed));
  const settlementTxid = await rpc('sendrawtransaction', [settlement]);
  const [settlementBlock] = await mine(rpc, miner);
  await assert.rejects(admit(rpc, agreement, coins), /confirmed unspent/);
  const received = await rpc('getreceivedbyaddress', [recipient, 1], wallet);
  assert.equal(sats(received), payee.amount);
  // A new validly signed, conflicting payment from the already spent output cannot enter the mempool.
  const conflict = await signEscrow(rpc, coins, [{ [miner]: btc(payee.amount) }], ['provider', 'buyer']);
  const [duplicate] = await rpc('testmempoolaccept', [[conflict]]);
  assert.equal(duplicate.allowed, false);
  assert.match(duplicate['reject-reason'], /missing|spent/);
  const fundingProof = await rpc('gettxoutproof', [[coins.txid], fundingBlock]);
  const settlementProof = await rpc('gettxoutproof', [[settlementTxid], settlementBlock]);
  assert.deepEqual(await rpc('verifytxoutproof', [fundingProof]), [coins.txid]);
  assert.deepEqual(await rpc('verifytxoutproof', [settlementProof]), [settlementTxid]);
  return { path, agreement, executionReceipt, agreementDigest: await paidJobDigest(agreement.terms),
    fundingTxid: coins.txid, vout: coins.vout, fundingFeeSats, settlementTxid,
    transactions: { funding: hex, refund, settlement, conflict },
    inclusion: { fundingBlock, fundingProof, settlementBlock, settlementProof },
    presignedRefundTxid: (await rpc('decoderawtransaction', [refund])).txid,
    refundRejectedBeforeHeight: early['reject-reason'], duplicateSpendRejected: duplicate['reject-reason'],
    paidTo: wallet, receivedSats: sats(received), spendFeeSats: rail.spendFee };
}

const receipt = await withRegtest(async (rpc, version) => {
  for (const wallet of wallets) await rpc('createwallet', [wallet]);
  const buyer = await createSigningIdentity({ algorithm: 'Ed25519' });
  const provider = await createSigningIdentity({ algorithm: 'Ed25519' });
  const miner = await rpc('getnewaddress', ['', 'bech32'], 'buyer');
  await mine(rpc, miner, 110);
  const deals = [];
  for (const outcome of ['cooperative', 'arbitrated', 'timeout']) {
    deals.push(await rehearse(rpc, outcome, buyer, provider, miner));
  }
  // Raw blocks let another offline node check proof of work and both accepted spends from genesis.
  const blocks = [];
  const tip = await rpc('getblockcount');
  for (let height = 1; height <= tip; height++) {
    const hash = await rpc('getblockhash', [height]);
    blocks.push(await rpc('getblock', [hash, 0]));
  }
  return { schema: 'reploid.bitcoin-regtest-pilot/v1', network: 'regtest', bitcoinCore: version,
    delivery: 'synthetic signed fixture', operators: 1, blocks, deals };
});
console.log(JSON.stringify(receipt, null, 2));
