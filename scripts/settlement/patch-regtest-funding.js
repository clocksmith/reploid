/** Settlement checks for a single K=1 patch lease on a fresh, offline Core 29 regtest. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  addEscrowSignature, btc, checkEscrowFunding, escrowPsbt, finalizeEscrow, newKey, prepareEscrowFunding, sats,
} from './bitcoin-regtest-core.js';

const roles = ['buyer', 'provider', 'arbiter'];

export async function preparePatchEscrow(rpc) {
  assert.equal((await rpc('getblockchaininfo')).chain, 'regtest');
  assert.equal(await rpc('getblockcount'), 0, 'use a new regtest per patch lease');
  assert.deepEqual(await rpc('listwallets'), []);
  for (const role of roles) await rpc('createwallet', [role]);
  const keys = await Promise.all(roles.map(role => newKey(rpc, role)));
  const pubkeys = keys.map(key => key.pubkey);
  assert.equal(new Set(pubkeys).size, roles.length);
  const escrow = await rpc('createmultisig', [2, pubkeys, 'bech32']);
  const miner = await rpc('getnewaddress', ['', 'bech32'], 'buyer');
  await rpc('generatetoaddress', [110, miner]);
  const height = await rpc('getblockcount');
  const terms = {
    network: 'bitcoin-regtest', asset: 'sat', buyerKey: pubkeys[0], providerKey: pubkeys[1], arbiterKey: pubkeys[2],
    escrowAddress: escrow.address, payoutAddress: await rpc('getnewaddress', ['', 'bech32'], 'provider'),
    refundAddress: await rpc('getnewaddress', ['', 'bech32'], 'buyer'), amountSats: 100000, spendFee: 1000,
    submitHeight: height + 4, verdictHeight: height + 8, refundHeight: height + 12,
  };
  return { terms, keys, miner };
}

export async function minePatchHeight(rpc, escrow, targetHeight) {
  const height = await rpc('getblockcount');
  assert.ok(Number.isSafeInteger(targetHeight) && targetHeight >= height, 'invalid regtest target height');
  if (targetHeight > height) await rpc('generatetoaddress', [targetHeight - height, escrow.miner]);
  assert.equal(await rpc('getblockcount'), targetHeight);
  return targetHeight;
}

async function checkArbiterOnly(rpc) {
  assert.deepEqual(await rpc('listwallets'), ['arbiter']);
  for (const role of ['buyer', 'provider']) {
    await assert.rejects(rpc('getwalletinfo', [], role), /not loaded|does not exist/);
  }
}

const digestFile = bytes => createHash('sha256').update(bytes).digest('hex');

async function storeSpendAuthorizations(privateDir, leaseDigest, fundingTxid, refund, payoutApproval) {
  const path = join(privateDir, 'spend-authorizations.json');
  const bytes = Buffer.from(JSON.stringify({ leaseDigest, fundingTxid, refund, payoutApproval }));
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
  const directory = await open(privateDir, 'r');
  try { await directory.sync(); } finally { await directory.close(); }
  return { path, digest: digestFile(bytes) };
}

async function readSpendAuthorizations(funding) {
  const bytes = await readFile(funding.deposit.path);
  assert.equal(digestFile(bytes), funding.deposit.digest, 'changed spend authorizations');
  const saved = JSON.parse(bytes);
  assert.equal(saved.leaseDigest, funding.leaseDigest);
  assert.equal(saved.fundingTxid, funding.coins.txid);
  return saved;
}

export async function fundPatchLease(rpc, escrow, leaseDigest, privateDir) {
  const { terms, keys, miner } = escrow;
  const funding = await prepareEscrowFunding(rpc, terms, terms.amountSats, leaseDigest, keys);
  const payoutForm = await escrowPsbt(rpc, funding.coins, [{ [terms.payoutAddress]: btc(terms.amountSats) }]);
  const payoutApproval = await addEscrowSignature(rpc, payoutForm, 'provider', 1);
  const approval = await rpc('decodepsbt', [payoutApproval]);
  assert.deepEqual(Object.keys(approval.inputs[0].partial_signatures), [terms.providerKey]);
  assert.equal((await rpc('finalizepsbt', [payoutApproval])).complete, false);
  const deposit = await storeSpendAuthorizations(privateDir, leaseDigest, funding.coins.txid, funding.refund, payoutApproval);
  assert.equal(await rpc('sendrawtransaction', [funding.hex]), funding.coins.txid);
  const [fundingBlock] = await rpc('generatetoaddress', [1, miner]);
  for (const role of ['buyer', 'provider']) await rpc('unloadwallet', [role]);
  await checkArbiterOnly(rpc);
  await checkEscrowFunding(rpc, terms, terms.amountSats, leaseDigest, funding.coins);
  const [early] = await rpc('testmempoolaccept', [[funding.refund]]);
  assert.equal(early.allowed, false);
  assert.equal(early['reject-reason'], 'non-final');
  const fundingHeight = await rpc('getblockcount');
  assert.ok(fundingHeight < terms.submitHeight);
  return { coins: funding.coins, hex: funding.hex, fundingFeeSats: funding.fundingFeeSats,
    leaseDigest, deposit, fundingBlock, fundingHeight, prematureRefund: early['reject-reason'] };
}

// SIGHASH_ALL binds the provider's advance approval to its own address and the quoted amount.
async function release(rpc, saved) {
  const psbt = await addEscrowSignature(rpc, saved.payoutApproval, 'arbiter', 2);
  return finalizeEscrow(rpc, psbt);
}

export async function settlePatchFunding(rpc, escrow, funding, recipient) {
  assert.ok(['provider', 'buyer'].includes(recipient), 'explicit award or refund required');
  const { terms } = escrow;
  const { coins } = funding;
  await checkArbiterOnly(rpc);
  const saved = await readSpendAuthorizations(funding);
  if (recipient === 'buyer') await minePatchHeight(rpc, escrow, terms.refundHeight);
  const submittedHeight = await rpc('getblockcount');
  if (recipient === 'provider') assert.ok(submittedHeight < terms.refundHeight, 'award missed refund window');
  const settlement = recipient === 'provider' ? await release(rpc, saved) : saved.refund;
  const decoded = await rpc('decoderawtransaction', [settlement]);
  const address = recipient === 'provider' ? terms.payoutAddress : terms.refundAddress;
  assert.equal(decoded.vin.length, 1);
  assert.equal(decoded.vin[0].txid, coins.txid);
  assert.equal(decoded.vin[0].vout, coins.vout);
  assert.equal(decoded.vout.length, 1);
  assert.equal(decoded.vout[0].scriptPubKey.address, address);
  assert.equal(sats(decoded.vout[0].value), terms.amountSats);
  assert.equal(coins.amountSats - sats(decoded.vout[0].value), terms.spendFee);
  const [allowed] = await rpc('testmempoolaccept', [[settlement]]);
  assert.ok(allowed.allowed, JSON.stringify(allowed));
  const txid = await rpc('sendrawtransaction', [settlement]);
  assert.equal(txid, decoded.txid);
  // Repeat the same request while unconfirmed, including the signer's operation for a provider award.
  const repeated = recipient === 'provider' ? await release(rpc, saved) : saved.refund;
  assert.equal(await rpc('sendrawtransaction', [repeated]), txid);
  assert.deepEqual(await rpc('getrawmempool'), [txid]);
  const [settlementBlock] = await rpc('generatetoaddress', [1, escrow.miner]);
  const confirmed = await rpc('getblock', [settlementBlock]);
  assert.equal(confirmed.tx.filter(id => id === txid).length, 1);
  assert.equal(await rpc('gettxout', [coins.txid, coins.vout]), null);
  const paid = await rpc('gettxout', [txid, 0]);
  assert.equal(paid.confirmations, 1);
  assert.equal(paid.scriptPubKey.address, address);
  assert.equal(sats(paid.value), terms.amountSats);

  // On a refund, sign the counterfactual award only after the funds are already spent. On an award,
  // wait until the dated refund is otherwise final so a refusal demonstrates the spent input.
  if (recipient === 'provider') await minePatchHeight(rpc, escrow, Math.max(confirmed.height, terms.refundHeight));
  const conflict = recipient === 'provider' ? saved.refund : await release(rpc, saved);
  const [rejected] = await rpc('testmempoolaccept', [[conflict]]);
  assert.equal(rejected.allowed, false);
  assert.match(rejected['reject-reason'], /missing|spent/);
  assert.deepEqual(await rpc('getrawmempool'), []);
  await checkArbiterOnly(rpc);
  const fundingProof = await rpc('gettxoutproof', [[coins.txid], funding.fundingBlock]);
  const settlementProof = await rpc('gettxoutproof', [[txid], settlementBlock]);
  assert.deepEqual(await rpc('verifytxoutproof', [fundingProof]), [coins.txid]);
  assert.deepEqual(await rpc('verifytxoutproof', [settlementProof]), [txid]);
  return {
    leaseDigest: funding.leaseDigest, fundingTxid: coins.txid, vout: coins.vout,
    fundingHeight: funding.fundingHeight, submittedHeight, confirmedHeight: confirmed.height,
    fundingFeeSats: funding.fundingFeeSats, spendFeeSats: terms.spendFee, paidTo: recipient,
    paidToAddress: address, receivedSats: sats(paid.value), settlementTxid: txid,
    repeatedRequestTxid: (await rpc('decoderawtransaction', [repeated])).txid, confirmationOccurrences: 1,
    prematureRefund: funding.prematureRefund, conflictingSpendRejected: rejected['reject-reason'],
    walletsOnlineDuringSettlement: await rpc('listwallets'),
    transactions: { funding: funding.hex, refund: saved.refund, settlement, conflict },
    inclusion: { fundingBlock: funding.fundingBlock, fundingProof, settlementBlock, settlementProof },
  };
}

// Run after importing the receipt's blocks into a fresh regtest. Nothing below needs a wallet.
export async function verifyPatchPayment(rpc, terms, leaseDigest, receipt, expectedDestination) {
  const { transactions, inclusion } = receipt;
  const keys = [terms.buyerKey, terms.providerKey, terms.arbiterKey];
  assert.equal(new Set(keys).size, 3);
  const script = await rpc('createmultisig', [2, keys, 'bech32']);
  assert.equal(terms.escrowAddress, script.address);
  assert.equal(terms.network, 'bitcoin-regtest');
  assert.equal(terms.asset, 'sat');
  assert.ok(terms.submitHeight < terms.verdictHeight && terms.verdictHeight < terms.refundHeight);
  assert.equal(new Set([script.address, terms.payoutAddress, terms.refundAddress]).size, 3);
  assert.match(leaseDigest, /^[a-f0-9]{64}$/);
  assert.equal(receipt.leaseDigest, leaseDigest);
  assert.ok(['buyer', 'provider'].includes(expectedDestination));
  assert.equal(receipt.paidTo, expectedDestination);
  const address = expectedDestination === 'provider' ? terms.payoutAddress : terms.refundAddress;
  async function confirmed(txid, proof, block, hex, height) {
    assert.deepEqual(await rpc('verifytxoutproof', [proof]), [txid]);
    assert.equal((await rpc('getblockheader', [block])).height, height);
    const tx = await rpc('getrawtransaction', [txid, 2, block]);
    assert.ok(tx.confirmations > 0 && tx.in_active_chain);
    assert.equal(tx.hex, hex);
    return tx;
  }
  const funding = await confirmed(receipt.fundingTxid, inclusion.fundingProof, inclusion.fundingBlock,
    transactions.funding, receipt.fundingHeight);
  assert.ok(receipt.fundingHeight < terms.submitHeight && receipt.fundingHeight < receipt.confirmedHeight);
  const locked = funding.vout.filter(out => out.scriptPubKey.address === script.address);
  assert.equal(locked.length, 1);
  assert.equal(locked[0].n, receipt.vout);
  assert.equal(sats(locked[0].value), terms.amountSats + terms.spendFee);
  assert.equal(sats(funding.fee), receipt.fundingFeeSats);
  const data = funding.vout.filter(out => out.scriptPubKey.type === 'nulldata');
  assert.equal(data.length, 1);
  assert.equal(data[0].value, 0);
  assert.equal(data[0].scriptPubKey.hex, '6a20' + leaseDigest);
  const settlement = await confirmed(receipt.settlementTxid, inclusion.settlementProof, inclusion.settlementBlock,
    transactions.settlement, receipt.confirmedHeight);
  function checkSpend(tx, destination) {
    assert.equal(tx.vin.length, 1);
    assert.equal(tx.vin[0].txid, funding.txid);
    assert.equal(tx.vin[0].vout, receipt.vout);
    assert.equal(tx.vin[0].txinwitness.at(-1), script.redeemScript);
    assert.equal(tx.vout.length, 1);
    assert.equal(tx.vout[0].scriptPubKey.address, destination);
    assert.equal(sats(tx.vout[0].value), terms.amountSats);
  }
  checkSpend(settlement, address);
  const refund = await rpc('decoderawtransaction', [transactions.refund]);
  checkSpend(refund, terms.refundAddress);
  assert.equal(refund.locktime, terms.refundHeight);
  assert.equal(refund.vin[0].sequence, 0xfffffffe);
  if (expectedDestination === 'buyer') {
    assert.equal(transactions.settlement, transactions.refund);
    assert.equal(receipt.submittedHeight, terms.refundHeight);
  } else {
    assert.equal(settlement.locktime, 0);
    assert.ok(receipt.submittedHeight < terms.refundHeight);
  }
  assert.equal(receipt.submittedHeight + 1, receipt.confirmedHeight);
  assert.equal(sats(settlement.fee), terms.spendFee);
  assert.equal(receipt.spendFeeSats, terms.spendFee);
  assert.equal(receipt.receivedSats, terms.amountSats);
  assert.equal(receipt.paidToAddress, address);
  assert.equal(receipt.repeatedRequestTxid, settlement.txid);
  assert.equal(receipt.confirmationOccurrences, 1);
  assert.equal(await rpc('gettxout', [funding.txid, receipt.vout]), null);
  const utxo = await rpc('gettxout', [settlement.txid, 0]);
  assert.ok(utxo?.confirmations > 0);
  assert.equal(utxo.scriptPubKey.address, address);
  assert.equal(sats(utxo.value), terms.amountSats);
  const competing = await rpc('decoderawtransaction', [transactions.conflict]);
  assert.notEqual(competing.txid, settlement.txid);
  checkSpend(competing, expectedDestination === 'buyer' ? terms.payoutAddress : terms.refundAddress);
  const [duplicate] = await rpc('testmempoolaccept', [[transactions.conflict]]);
  assert.equal(duplicate.allowed, false);
  assert.match(duplicate['reject-reason'], /missing|spent/);
  assert.equal(duplicate['reject-reason'], receipt.conflictingSpendRejected);
  return { paidTo: expectedDestination, receivedSats: terms.amountSats, settlementTxid: settlement.txid };
}
