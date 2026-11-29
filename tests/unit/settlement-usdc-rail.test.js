// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import bs58 from 'bs58';
import {
  assertUsdcTransaction, buildUsdcTransaction, resolveUsdcNetwork, SOLANA_USDC_NETWORKS, verifyUsdcPayment,
} from '../../packages/reploid-payments/solana.js';

import { verifyUsdcQuote } from '@reploid/payments';
import { checkChosenPurchase } from '../../scripts/settlement/solana-rehearsal-choice.js';

const stringKey = () => Keypair.generate().publicKey.toBase58();

async function setup({ sponsorRecipient = true } = {}) {
  const payer = Keypair.generate(), payee = Keypair.generate();
  const sponsor = sponsorRecipient ? payee : payer;
  const network = 'devnet';
  const quote = { network, ...SOLANA_USDC_NETWORKS[network], payer: payer.publicKey.toBase58(),
    payee: payee.publicKey.toBase58(), reference: 'sha256:' + 'ab'.repeat(32), amountMicros: '1000001', expiresAt: 500 };
  const connection = { getGenesisHash: vi.fn(async () => quote.genesisHash),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: stringKey(), lastValidBlockHeight: 22 })) };
  const tx = await buildUsdcTransaction({ connection, quote, feePayer: sponsor.publicKey });
  tx.sign(...new Set([payer, sponsor]));
  const message = tx.compileMessage();
  const signatures = tx.signatures.map(({ signature }) => bs58.encode(signature));
  const tokenBalance = (owner, amount) => ({
    accountIndex: message.accountKeys.findIndex(k => k.equals(getAssociatedTokenAddressSync(new PublicKey(quote.mint), owner))),
    owner: owner.toBase58(), programId: TOKEN_PROGRAM_ID.toBase58(), mint: quote.mint, uiTokenAmount: { amount, decimals: 6 },
  });
  const record = { transaction: { message, signatures }, meta: { err: null, fee: 10000,
    preTokenBalances: [tokenBalance(payer.publicKey, '2000000')],
    postTokenBalances: [tokenBalance(payer.publicKey, '999999'), tokenBalance(payee.publicKey, '1000001')] },
  slot: 17, blockTime: 490, version: 'legacy' };
  connection.getTransaction = vi.fn(async () => record);
  const input = { connection, quote, signature: signatures[0] };
  return { input, tx, record, sponsor };
}

describe('direct native USDC settlement', () => {
  it.each([false, true])('checks sender debit, receiver credit and independent finality (receiver sponsors: %s)', async flag => {
    const { input, sponsor } = await setup({ sponsorRecipient: flag });
    await expect(verifyUsdcPayment(input)).resolves.toMatchObject({ signature: input.signature, slot: 17,
      blockTime: 490, quoteTiming: 'on-time', amountMicros: '1000001', feePayer: sponsor.publicKey.toBase58() });
    expect(input.connection.getTransaction).toHaveBeenCalledWith(input.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  });

  it('encodes ordinary wallet bytes identical to both official SPL instruction factories', async () => {
    const { input: { quote }, tx, sponsor } = await setup();
    const mint = new PublicKey(quote.mint), payer = new PublicKey(quote.payer), payee = new PublicKey(quote.payee);
    const source = getAssociatedTokenAddressSync(mint, payer), destination = getAssociatedTokenAddressSync(mint, payee);
    const official = new Transaction({ feePayer: sponsor.publicKey, recentBlockhash: tx.recentBlockhash }).add(
      createAssociatedTokenAccountIdempotentInstruction(sponsor.publicKey, destination, payee, mint),
      createTransferCheckedInstruction(source, mint, destination, payer, BigInt(quote.amountMicros), 6),
      tx.instructions[2]);
    expect(official.serializeMessage()).toEqual(tx.serializeMessage());
  });

  it('rejects non-native mint, mismatched RPC, and a local label on a public genesis', async () => {
    const { input } = await setup();
    await expect(buildUsdcTransaction({ ...input, quote: { ...input.quote, mint: stringKey() } })).rejects.toThrow(/mint/);
    input.connection.getGenesisHash.mockResolvedValue(SOLANA_USDC_NETWORKS['mainnet-beta'].genesisHash);
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/genesis/);
    expect(input.connection.getTransaction).not.toHaveBeenCalled();
    expect(() => resolveUsdcNetwork('localnet', input.quote.genesisHash)).toThrow(/own genesis/);
  });

  it('checks the full signed message before a sponsor or payer signs', async () => {
    const { input, tx, sponsor } = await setup();
    const feePayer = sponsor.publicKey.toBase58();
    const wire = Transaction.from(tx.serialize());
    expect(() => assertUsdcTransaction({ transaction: wire, quote: input.quote, feePayer })).not.toThrow();
    for (const change of [{ amountMicros: '1000000' }, { reference: 'sha256:' + 'de'.repeat(32) }, { payee: stringKey() }]) {
      expect(() => assertUsdcTransaction({ transaction: wire, quote: { ...input.quote, ...change }, feePayer })).toThrow(/differs/);
    }
    expect(() => assertUsdcTransaction({ transaction: wire, quote: input.quote, feePayer: input.quote.payer })).toThrow(/differs/);
    wire.add(SystemProgram.transfer({ fromPubkey: sponsor.publicKey, toPubkey: new PublicKey(input.quote.payer), lamports: 1 }));
    expect(() => assertUsdcTransaction({ transaction: wire, quote: input.quote, feePayer })).toThrow(/differs/);
  });

  it('rejects wrong recipient credit, missing debits, unsupported precision and unsuccessful transactions', async () => {
    const { input, record } = await setup();
    const credit = record.meta.postTokenBalances[1];
    credit.uiTokenAmount.amount = '1000000';
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/movements/);
    credit.uiTokenAmount.amount = input.quote.amountMicros;
    credit.uiTokenAmount.decimals = 9;
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/balance/);
    credit.uiTokenAmount.decimals = 6;
    const [debit] = record.meta.preTokenBalances.splice(0);
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/balance/);
    record.meta.preTokenBalances.push(debit);
    record.meta.err = { InstructionError: [1, 'InsufficientFunds'] };
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/succeeded/);
  });

  it('reports settled funds separately from compliance with the quote deadline', async () => {
    const { input, record } = await setup();
    for (const [blockTime, quoteTiming] of [[500, 'on-time'], [501, 'late'], [null, 'unknown']]) {
      record.blockTime = blockTime;
      await expect(verifyUsdcPayment(input)).resolves.toMatchObject({ signature: input.signature, blockTime,
        amountMicros: input.quote.amountMicros, quoteTiming });
    }
    record.blockTime = '500';
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/block time/);
  });

  it('rejects a substituted transaction and invalid sender signature', async () => {
    const { input, record } = await setup();
    const altered = bs58.encode(Buffer.alloc(64, 2));
    await expect(verifyUsdcPayment({ ...input, signature: altered })).rejects.toThrow(/different/);
    record.transaction.signatures[1] = altered;
    await expect(verifyUsdcPayment(input)).rejects.toThrow(/signatures/);
  });
});

it('rechecks the signed purchase choice and all three exact transactions in the retained rehearsal offline', async () => {
  const receipt = JSON.parse(await readFile(new URL('../../scripts/settlement/receipts/solana-usdc-earned-purchase-v2.json', import.meta.url), 'utf8'));
  const [earn, spend] = receipt.transfers;
  const control = receipt.feeOnlyControl;
  await checkChosenPurchase(receipt.jobs, receipt.wallets, earn.envelope, spend.envelope);
  for (const transfer of [earn, spend, control]) {
    const quote = await verifyUsdcQuote(transfer.envelope, { now: null });
    const transaction = Transaction.from(Buffer.from(transfer.transactionBase64, 'base64'));
    const feePayer = transfer === earn ? receipt.wallets.a : receipt.wallets.c;
    assertUsdcTransaction({ transaction, quote, feePayer });
    expect(transaction.verifySignatures()).toBe(true);
    expect(bs58.encode(transaction.signature)).toBe(transfer.payment.signature);
    expect(transfer.payment.reference).toBe(quote.reference);
  }
  expect(earn.payment.slot).toBeLessThan(spend.payment.slot);
  expect(spend.payment.slot).toBeLessThan(control.payment.slot);
  expect(control.fees.receivingAccount).toBe(receipt.firstUse.receivingAccount);
  expect(control.fees.preAccountLamports).toBe(receipt.firstUse.postAccountLamports);
  expect(control.fees.preAccountLamports).toBeGreaterThan(0);
  expect(control.fees.accountFundingLamports).toBe(0);
});
