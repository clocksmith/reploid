// Run with a local Agave solana-test-validator. All keys are disposable; the genesis mint has no mint authority.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { access, readFile, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { resolveUsdcNetwork } from '@reploid/payments';
import { withLocalValidator } from './solana-local-validator.js';
import { checkChosenPurchase, rehearsalJobId } from './solana-rehearsal-choice.js';
import { readReceivingAccountFees } from './solana-account-fees.js';

// Job descriptions selected before the validator starts. This rehearsal exercises only payment.
const jobs = {
  earning: 'Label a public support ticket as billing, network or hardware. Return the category.',
  purchase: 'Summarize a public release note in one sentence for a support agent.',
};

const mint = new PublicKey(resolveUsdcNetwork('devnet').mint);
const supply = 10_000_000n;
const address = wallet => wallet.publicKey.toBase58();

async function getBalances(connection, wallet) {
  const ata = getAssociatedTokenAddressSync(mint, wallet.publicKey);
  const info = await connection.getAccountInfo(ata, 'finalized');
  const amount = info ? (await connection.getTokenAccountBalance(ata, 'finalized')).value.amount : '0';
  return { amountMicros: amount, lamports: await connection.getBalance(wallet.publicKey, 'finalized') };
}

async function waitForFinalized(connection, signature) {
  for (let i = 0; i < 180; i++) {
    const { value: [state] } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    if (state?.err) throw new Error(JSON.stringify(state.err));
    if (state?.confirmationStatus === 'finalized') return;
    await delay(500);
  }
  throw new Error('Timed out waiting for finalized payment ' + signature);
}

const execute = promisify(execFile);
const walletCli = fileURLToPath(new URL('./solana-usdc.js', import.meta.url));
async function cli(command, flags) {
  const args = Object.entries(flags).flatMap(([key, value]) => ['--' + key, String(value)]);
  const { stdout } = await execute(process.execPath, [walletCli, command, ...args], { timeout: 30000 });
  return JSON.parse(stdout);
}

async function saveWallet(dir, wallet) {
  const keypair = join(dir, address(wallet) + '.json');
  await writeFile(keypair, JSON.stringify([...wallet.secretKey]), { flag: 'wx', mode: 0o600 });
  return { keypair, address: address(wallet) };
}

async function issueQuote(dir, name, rpc, payer, payee, usd, jobId) {
  const path = join(dir, name + '-quote.json');
  const quote = await cli('quote', { network: 'localnet', rpc, payer: payer.address, keypair: payee.keypair, usd,
    'expires-at': Math.floor(Date.now() / 1000) + 600, 'job-id': jobId, out: path });
  return { path, envelope: JSON.parse(await readFile(path, 'utf8')), reference: quote.reference };
}

async function pay(dir, name, rpc, payer, payee, feePayer, usd, agreed) {
  const file = suffix => join(dir, name + '-' + suffix);
  const quote = agreed.path;
  const transaction = file('unsigned.tx');
  const terms = { rpc, quote, 'fee-payer': feePayer.address };
  await cli('prepare', { ...terms, out: transaction });
  const inspected = await cli('inspect', { ...terms, transaction });
  const cap = inspected.fees.estimatedMaxLamports;
  assert.ok(Number.isSafeInteger(cap) && cap > 0 && cap <= 4_000_000);
  const paid = file('payer.tx');
  const signFlags = { ...terms, transaction, 'state-dir': file('authorizations') };
  await cli('sign', { ...signFlags, role: 'payer', keypair: payer.keypair, payee: payee.address, usd, 'max-fee-lamports': cap, out: paid });
  let signed = paid;
  if (feePayer.address !== payer.address) {
    const sponsored = file('sponsor.tx');
    await cli('sign', { ...signFlags, role: 'fee-payer', keypair: feePayer.keypair, 'max-fee-lamports': cap, out: sponsored });
    signed = file('signed.tx');
    await cli('combine', { quote, 'fee-payer': feePayer.address, transaction: paid, cosigned: sponsored, out: signed });
  }
  const { signedBy } = await cli('inspect', { ...terms, transaction: signed });
  assert.deepEqual(signedBy.sort(), [...new Set([payer.address, feePayer.address])].sort());
  const { signature } = await cli('submit', { ...terms, transaction: signed });
  await waitForFinalized(new Connection(rpc, 'finalized'), signature);
  assert.equal((await cli('submit', { ...terms, transaction: signed })).signature, signature);
  const payment = await cli('verify', { ...terms, signature });
  assert.equal(payment.reference, agreed.reference);
  assert.equal(payment.quoteTiming, 'on-time');
  return { envelope: agreed.envelope, transactionBase64: (await readFile(signed, 'utf8')).trim(), payment };
}

async function sourceDigests() {
  const source = {};
  for (const path of ['solana-usdc.js', 'solana-authorization.js', 'solana-local-validator.js', 'solana-usdc-rehearsal.js',
    'solana-rehearsal-choice.js', 'solana-account-fees.js',
    '../../packages/reploid-payments/index.js', '../../packages/reploid-payments/solana.js', '../../packages/reploid-payments/quote.js', '../../package-lock.json']) {
    source[path] = createHash('sha256').update(await readFile(new URL(path, import.meta.url))).digest('hex');
  }
  return source;
}

const [flag, out, ...extra] = process.argv.slice(2);
assert.ok((!flag || (flag === '--out' && out)) && !extra.length, 'Usage: solana-usdc-rehearsal.js [--out NEW_FILE]');
const source = await sourceDigests();
const repo = fileURLToPath(new URL('../../', import.meta.url));
const revision = await execute('git', ['-C', repo, 'rev-parse', '--verify', 'HEAD']).then(r => r.stdout.trim(), () => null);
let aSigner = Keypair.generate();
const a = { publicKey: aSigner.publicKey };
const b = Keypair.generate();
const c = Keypair.generate();
const wallets = { a: address(a), b: address(b), c: address(c) };
const receipt = await withLocalValidator({ mint, a: a.publicKey, c: c.publicKey, supply }, async ({ dir, url, version, connection: recipientRpc }) => {
  const readAll = async () => Object.fromEntries(await Promise.all(Object.entries({ a, b, c })
    .map(async ([name, wallet]) => [name, await getBalances(recipientRpc, wallet)])));
  const start = await readAll();
  assert.deepEqual(start.b, { amountMicros: '0', lamports: 0 });
  assert.equal(start.a.amountMicros, supply.toString());
  assert.equal(start.c.amountMicros, '0');

  const ownedTokenAccounts = async () => (await recipientRpc.getTokenAccountsByOwner(b.publicKey, { mint }, 'finalized'))
    .value.map(account => account.pubkey.toBase58());
  const initialTokenAccounts = await ownedTokenAccounts();
  assert.deepEqual(initialTokenAccounts, []);
  const [sender, earner, seller] = await Promise.all([aSigner, b, c].map(wallet => saveWallet(dir, wallet)));
  aSigner = null;
  const purchase = await issueQuote(dir, 'second', url, earner, seller, '1.00', rehearsalJobId('purchase', jobs.purchase));
  const earning = await issueQuote(dir, 'first', url, sender, earner, '5.00', rehearsalJobId('earn', jobs.earning, purchase.reference));
  await checkChosenPurchase(jobs, wallets, earning.envelope, purchase.envelope);

  const ab = await pay(dir, 'first', url, sender, earner, sender, '5.00', earning);
  await unlink(sender.keypair);
  await assert.rejects(access(sender.keypair), { code: 'ENOENT' });
  const earned = await readAll();
  assert.deepEqual(earned.b, { amountMicros: '5000000', lamports: 0 });
  assert.equal(earned.a.amountMicros, '5000000');
  const bc = await pay(dir, 'second', url, earner, seller, seller, '1.00', purchase);
  assert.ok(ab.payment.slot < bc.payment.slot);
  assert.equal(bc.payment.feePayer, address(c));
  assert.ok(bc.payment.feeLamports > 0);
  const spent = await readAll();
  assert.deepEqual(spent.b, { amountMicros: '4000000', lamports: 0 });
  assert.equal(spent.c.amountMicros, '1000000');
  assert.deepEqual(spent.a, earned.a);

  // B's fresh token account should contain exactly those two transfers in order.
  const bHistory = await recipientRpc.getSignaturesForAddress(getAssociatedTokenAddressSync(mint, b.publicKey), {}, 'finalized');
  assert.deepEqual(bHistory.map(item => item.signature), [bc.payment.signature, ab.payment.signature]);
  await assert.rejects(cli('verify', { rpc: url, quote: purchase.path, signature: ab.payment.signature }), /differs from quoted/);
  await assert.rejects(cli('verify', { rpc: url, quote: purchase.path, signature: bc.payment.signature, 'fee-payer': address(a) }),
    /differs from quoted/);
  const bWalletHistory = await recipientRpc.getSignaturesForAddress(b.publicKey, {}, 'finalized');
  assert.deepEqual(bWalletHistory.map(item => item.signature), [bc.payment.signature, ab.payment.signature]);
  assert.deepEqual(await ownedTokenAccounts(), [getAssociatedTokenAddressSync(mint, b.publicKey).toBase58()]);
  const firstUse = await readReceivingAccountFees(recipientRpc, bc.payment);
  assert.equal(firstUse.preAccountLamports, 0);
  assert.ok(firstUse.accountFundingLamports > 0);

  // Price a repeat transfer separately, after sampling the two-job endpoint.
  const controlQuote = await issueQuote(dir, 'control', url, earner, seller, '1.00', rehearsalJobId('fee-control', purchase.reference));
  const control = await pay(dir, 'control', url, earner, seller, seller, '1.00', controlQuote);
  const repeat = await readReceivingAccountFees(recipientRpc, control.payment);
  assert.ok(bc.payment.slot < control.payment.slot);
  assert.equal(repeat.receivingAccount, firstUse.receivingAccount);
  assert.equal(repeat.preAccountLamports, firstUse.postAccountLamports);
  assert.equal(repeat.accountFundingLamports, 0);
  assert.equal(repeat.feePayerDebitLamports, repeat.feeLamports);
  const afterControl = await readAll();
  assert.deepEqual(afterControl.a, earned.a);
  assert.deepEqual(afterControl.b, { amountMicros: '3000000', lamports: 0 });
  assert.equal(afterControl.c.amountMicros, '2000000');
  assert.equal(spent.c.lamports - afterControl.c.lamports, repeat.feePayerDebitLamports);
  assert.equal(earned.c.lamports - spent.c.lamports, firstUse.feePayerDebitLamports);
  const completeHistory = await recipientRpc.getSignaturesForAddress(getAssociatedTokenAddressSync(mint, b.publicKey), {}, 'finalized');
  assert.deepEqual(completeHistory.map(item => item.signature), [control.payment.signature, bc.payment.signature, ab.payment.signature]);
  assert.deepEqual(await sourceDigests(), source);

  return { schema: 'reploid.solana-usdc-rehearsal/v2', validator: version, generatedAt: new Date().toISOString(),
    network: 'disposable local validator', asset: 'six-decimal SPL fixture at the devnet mint address',
    operators: 1, inferenceJobsExecuted: 0, runtime: process.version, revision, sourceSha256: source, wallets, jobs,
    initialFunding: { aTokenMicros: supply.toString(), bTokenAccounts: initialTokenAccounts, cFeeBudgetLamports: start.c.lamports },
    balances: { start, earned, spent }, bTokenAccountSignatures: bHistory.map(item => item.signature),
    bWalletSignatures: bWalletHistory.map(item => item.signature),
    transfers: [ab, bc], firstUse,
    feeOnlyControl: { ...control, fees: repeat, balances: afterControl },
  };
});
const output = JSON.stringify(receipt, null, 2) + '\n';
if (out) await writeFile(out, output, { flag: 'wx' });
else process.stdout.write(output);
