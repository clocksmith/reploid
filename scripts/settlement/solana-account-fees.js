import assert from 'node:assert/strict';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';

function lamports(value) {
  assert.ok(Number.isSafeInteger(value) && value >= 0, 'Missing or invalid lamport amount');
  return value;
}

/** Read account-funding and network costs for a verified local rehearsal payment. */
export async function readReceivingAccountFees(connection, payment) {
  assert.equal(payment.network, 'localnet');
  const record = await connection.getTransaction(payment.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  assert.ok(record && record.meta?.err === null, 'Missing successful finalized payment');
  assert.ok(record.version === undefined || record.version === 'legacy', 'Expected a legacy payment');
  const { message, signatures } = record.transaction;
  assert.equal(signatures[0], payment.signature);
  assert.equal(record.slot, payment.slot);
  assert.ok(message.isAccountSigner(0) && message.accountKeys[0].toBase58() === payment.feePayer,
    'Unexpected signing fee payer');

  const destination = getAssociatedTokenAddressSync(new PublicKey(payment.mint), new PublicKey(payment.payee));
  const index = message.accountKeys.findIndex(key => key.equals(destination));
  assert.ok(index > 0, 'Missing receiving token account');
  const { preBalances, postBalances, fee } = record.meta;
  assert.equal(preBalances.length, message.accountKeys.length);
  assert.equal(postBalances.length, message.accountKeys.length);
  const feeLamports = lamports(fee);
  assert.equal(feeLamports, payment.feeLamports);
  const preAccountLamports = lamports(preBalances[index]);
  const postAccountLamports = lamports(postBalances[index]);
  const accountFundingLamports = postAccountLamports - preAccountLamports;
  assert.ok(accountFundingLamports >= 0, 'Receiving account lost lamports');
  const feePayerDebitLamports = lamports(preBalances[0]) - lamports(postBalances[0]);
  assert.equal(feePayerDebitLamports, feeLamports + accountFundingLamports,
    'Fee payer debit differs from network fee plus receiving account funding');
  return { receivingAccount: destination.toBase58(), preAccountLamports, postAccountLamports,
    feeLamports, accountFundingLamports, feePayerDebitLamports };
}
