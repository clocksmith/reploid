import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TokenInstruction, getAssociatedTokenAddressSync,
} from '@solana/spl-token';

// Full hashes from each cluster's getGenesisHash. Mints from Circle's USDC contract directory.
const devnetMint = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const SOLANA_USDC_NETWORKS = Object.freeze({
  'mainnet-beta': Object.freeze({ genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }),
  devnet: Object.freeze({ genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', mint: devnetMint }),
});
const publicHashes = new Set([...Object.values(SOLANA_USDC_NETWORKS).map(profile => profile.genesisHash),
  '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY']);
const memoProgram = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const decimals = 6;
const maxAmount = 2n ** 64n - 1n;

function requirePayment(condition, message) {
  if (!condition) throw new Error(message);
}

export function resolveUsdcNetwork(network, genesisHash) {
  if (network === 'localnet') {
    requirePayment(typeof genesisHash === 'string' && new PublicKey(genesisHash).toBase58() === genesisHash
      && !publicHashes.has(genesisHash), 'Local USDC fixture requires its own genesis hash');
    return { network, genesisHash, mint: devnetMint };
  }
  requirePayment(Object.hasOwn(SOLANA_USDC_NETWORKS, network), 'Unsupported Solana USDC network');
  const profile = SOLANA_USDC_NETWORKS[network];
  requirePayment(genesisHash === undefined || genesisHash === profile.genesisHash, 'Wrong USDC network genesis');
  return { network, ...profile };
}

function validateAsset(quote) {
  const profile = resolveUsdcNetwork(quote.network, quote.genesisHash);
  requirePayment(profile.genesisHash === quote.genesisHash && profile.mint === quote.mint, 'Unpinned USDC network or mint');
}

export async function assertUsdcNetwork({ connection, quote }) {
  validateAsset(quote);
  requirePayment(await connection.getGenesisHash() === quote.genesisHash, 'RPC genesis does not match payment quote');
}

function wallets(quote, feePayer) {
  const payer = new PublicKey(quote.payer);
  const payee = new PublicKey(quote.payee);
  const sponsor = new PublicKey(feePayer);
  requirePayment(!payer.equals(payee) && PublicKey.isOnCurve(sponsor.toBytes()), 'Expected distinct payer/payee and a signing fee payer');
  const mint = new PublicKey(quote.mint);
  return { payer, payee, sponsor, mint, source: getAssociatedTokenAddressSync(mint, payer),
    destination: getAssociatedTokenAddressSync(mint, payee) };
}

// The classic SPL factories assume a global Node Buffer. Use the SPL wire layout on
// both platforms; the interoperability test compares these bytes with the official factories.
function tokenInstructions({ payer, payee, sponsor, mint, source, destination }, amount) {
  const account = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
  const createDestination = new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [account(sponsor, true, true), account(destination, false, true), account(payee, false, false),
      account(mint, false, false), account(SystemProgram.programId, false, false), account(TOKEN_PROGRAM_ID, false, false)],
    data: Uint8Array.of(1), // CreateIdempotent
  });
  const data = new Uint8Array(10);
  data[0] = TokenInstruction.TransferChecked;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  data[9] = decimals;
  const transfer = new TransactionInstruction({ programId: TOKEN_PROGRAM_ID,
    keys: [account(source, false, true), account(mint, false, false), account(destination, false, true), account(payer, true, false)],
    data });
  return [createDestination, transfer];
}

function paymentTransaction(quote, feePayer, recentBlockhash) {
  validateAsset(quote);
  requirePayment(typeof quote.amountMicros === 'string' && /^[1-9][0-9]{0,19}$/.test(quote.amountMicros)
    && BigInt(quote.amountMicros) <= maxAmount, 'Invalid USDC base-unit amount');
  requirePayment(typeof quote.reference === 'string' && /^sha256:[a-f0-9]{64}$/.test(quote.reference), 'Invalid job payment reference');
  requirePayment(Number.isSafeInteger(quote.expiresAt) && quote.expiresAt > 0, 'Missing payment deadline');
  const accounts = wallets(quote, feePayer);
  return new Transaction({ feePayer: accounts.sponsor, recentBlockhash }).add(
    ...tokenInstructions(accounts, BigInt(quote.amountMicros)),
    new TransactionInstruction({ programId: memoProgram, keys: [], data: new globalThis.TextEncoder().encode(quote.reference) }),
  );
}

/** Produce ordinary, unsigned wallet bytes, including the rent payer for a new destination ATA. */
export async function buildUsdcTransaction({ connection, quote, feePayer = quote.payer }) {
  await assertUsdcNetwork({ connection, quote });
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('finalized');
  const transaction = paymentTransaction(quote, feePayer, blockhash);
  transaction.lastValidBlockHeight = lastValidBlockHeight;
  return transaction;
}

/** Call on receipt of a transaction from another party and before adding any wallet signature. */
export function assertUsdcTransaction({ transaction, quote, feePayer = quote.payer }) {
  const expected = paymentTransaction(quote, feePayer, transaction.recentBlockhash);
  requirePayment(expected.serializeMessage().equals(transaction.serializeMessage()), 'Transaction differs from quoted USDC transfer');
}

// A new destination ATA has no pre-transfer token-balance entry. Require both post balances.
function amountAt(balances, index, owner, quote, allowNew = false) {
  requirePayment(Array.isArray(balances) && index >= 0, 'Missing token balance evidence');
  const entries = balances.filter(entry => entry.accountIndex === index);
  if (allowNew && entries.length === 0) return 0n;
  const [entry] = entries;
  requirePayment(entries.length === 1 && entry.owner === owner && entry.mint === quote.mint
    && (!entry.programId || entry.programId === TOKEN_PROGRAM_ID.toBase58())
    && entry.uiTokenAmount?.decimals === decimals && typeof entry.uiTokenAmount.amount === 'string'
    && /^(0|[1-9][0-9]{0,19})$/.test(entry.uiTokenAmount.amount),
  'Unexpected token account or balance');
  return BigInt(entry.uiTokenAmount.amount);
}

/** Verify through the recipient's choice of finalized RPC. Each job digest binds one quote. */
export async function verifyUsdcPayment({ connection, quote, signature, feePayer }) {
  await assertUsdcNetwork({ connection, quote });
  requirePayment(typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature), 'Invalid transaction signature');
  const record = await connection.getTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  requirePayment(record && record.meta?.err === null, 'USDC payment has not succeeded at finality');
  requirePayment(record.version === undefined || record.version === 'legacy', 'Expected legacy USDC payment');
  requirePayment(Number.isSafeInteger(record.slot) && record.slot > 0
    && Number.isSafeInteger(record.meta.fee) && record.meta.fee >= 0, 'Missing settlement slot or fee');
  const blockTime = record.blockTime ?? null;
  requirePayment(blockTime === null || (Number.isSafeInteger(blockTime) && blockTime > 0), 'Invalid transaction block time');
  let quoteTiming = 'unknown';
  if (blockTime !== null) quoteTiming = blockTime <= quote.expiresAt ? 'on-time' : 'late';
  const { message, signatures } = record.transaction;
  requirePayment(signatures[0] === signature, 'RPC returned a different transaction signature');
  const tx = Transaction.populate(message, signatures);
  const signer = feePayer ?? message.accountKeys[0].toBase58();
  assertUsdcTransaction({ transaction: tx, quote, feePayer: signer });
  requirePayment(tx.verifySignatures(), 'Invalid USDC payment signatures');
  const { source, destination } = wallets(quote, signer);
  const sourceIndex = message.accountKeys.findIndex(key => key.equals(source));
  const destIndex = message.accountKeys.findIndex(key => key.equals(destination));
  const pre = record.meta.preTokenBalances;
  const post = record.meta.postTokenBalances;
  const debit = amountAt(pre, sourceIndex, quote.payer, quote) - amountAt(post, sourceIndex, quote.payer, quote);
  const credit = amountAt(post, destIndex, quote.payee, quote) - amountAt(pre, destIndex, quote.payee, quote, true);
  requirePayment(debit === BigInt(quote.amountMicros) && credit === debit, 'Finalized wallet movements differ from quote');
  return { network: quote.network, genesisHash: quote.genesisHash, mint: quote.mint, reference: quote.reference,
    payer: quote.payer, payee: quote.payee, amountMicros: quote.amountMicros, feePayer: tx.feePayer.toBase58(),
    signature, slot: record.slot, blockTime, quoteTiming, feeLamports: record.meta.fee };
}
