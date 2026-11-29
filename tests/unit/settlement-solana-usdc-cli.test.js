// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runUsdcCli } from '../../scripts/settlement/solana-usdc.js';
import { SOLANA_USDC_NETWORKS } from '../../packages/reploid-payments/solana.js';

let dir, payer, payee, rpc, flags, draft;
const address = kp => kp.publicKey.toBase58();
const path = file => join(dir, file);
const run = args => runUsdcCli(args, () => rpc);
const walletFile = (name, kp) => writeFile(path(name), JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
const sign = (role, keypair, out, extra = []) => run(['sign', ...flags,
  '--transaction', draft, '--role', role, '--keypair', path(keypair), '--out', path(out),
  '--state-dir', path('journal'), ...(role === 'payer' ? ['--payee', address(payee), '--usd', '1.00'] : []), ...extra]);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reploid-wallet-cli-'));
  payer = Keypair.generate();
  payee = Keypair.generate();
  draft = path('unsigned');
  await Promise.all([walletFile('payer', payer), walletFile('payee', payee)]);
  rpc = {
    getGenesisHash: async () => SOLANA_USDC_NETWORKS.devnet.genesisHash,
    getLatestBlockhash: async () => ({ blockhash: address(Keypair.generate()), lastValidBlockHeight: 123 }),
    isBlockhashValid: async () => ({ value: true }),
    getFeeForMessage: async () => ({ value: 10000 }),
    getMinimumBalanceForRentExemption: async () => 2039280,
    getSignatureStatuses: async () => ({ value: [null] }),
    sendRawTransaction: vi.fn(async wire => bs58.encode(Transaction.from(wire).signature)),
  };
  const quote = path('quote.json');
  await run(['quote', '--network', 'devnet', '--payer', address(payer), '--keypair', path('payee'),
    '--usd', '1.00', '--expires-at', String(Math.ceil(Date.now() / 1000) + 600), '--rpc', 'http://127.0.0.1', '--out', quote]);
  flags = ['--quote', quote, '--fee-payer', address(payee), '--rpc', 'http://127.0.0.1'];
  await run(['prepare', ...flags, '--out', draft]);
});

afterEach(() => rm(dir, { recursive: true, force: true }));

it('lets two ordinary wallet files sign separately and rebroadcasts only the identical transfer', async () => {
  const inspection = await run(['inspect', ...flags, '--transaction', draft]);
  expect(inspection.quote.amountMicros).toBe('1000000');
  expect(inspection.fees.estimatedMaxLamports).toBe(2049280);
  expect(inspection.signedBy).toEqual([]);
  await sign('payer', 'payer', 'payer.signed');
  await sign('fee-payer', 'payee', 'payee.signed', ['--max-fee-lamports', '2050000']);
  await run(['combine', '--quote', path('quote.json'), '--fee-payer', address(payee), '--transaction', path('payer.signed'),
    '--cosigned', path('payee.signed'), '--out', path('complete')]);
  expect(rpc.sendRawTransaction).not.toHaveBeenCalled();

  const args = ['submit', ...flags, '--transaction', path('complete')];
  const sent = await run(args);
  expect(sent.status).toBe('submitted');
  rpc.getSignatureStatuses = async () => ({ value: [{ err: null, confirmationStatus: 'finalized' }] });
  expect(await run(args)).toMatchObject({ signature: sent.signature, status: 'finalized' });
  expect(rpc.sendRawTransaction).toHaveBeenCalledTimes(1);
});

it('rejects a wrong signer, insufficient fee budget, extra instruction and second authorization for a new blockhash', async () => {
  await expect(sign('payer', 'payee', 'out')).rejects.toThrow(/role/);
  await expect(sign('fee-payer', 'payee', 'out')).rejects.toThrow(/max-fee-lamports/);
  await expect(sign('fee-payer', 'payee', 'out', ['--max-fee-lamports', '10000'])).rejects.toThrow(/exceed/);
  const original = draft;
  const tx = Transaction.from(Buffer.from(await readFile(draft, 'utf8'), 'base64'));
  tx.add(SystemProgram.transfer({ fromPubkey: payee.publicKey, toPubkey: payer.publicKey, lamports: 1 }));
  draft = path('foreign');
  await writeFile(draft, tx.serialize({ requireAllSignatures: false }).toString('base64'));
  await expect(sign('payer', 'payer', 'out')).rejects.toThrow(/differs/);
  draft = original;
  await sign('payer', 'payer', 'accepted');
  draft = path('replacement');
  await run(['prepare', ...flags, '--out', draft]);
  await expect(sign('payer', 'payer', 'out')).rejects.toThrow();
  expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
});

it('rejects signer-free submissions and stale or wrong-cluster signing attempts', async () => {
  await expect(run(['submit', ...flags, '--transaction', draft])).rejects.toThrow(/signature/i);
  rpc.isBlockhashValid = async () => ({ value: false });
  await expect(sign('payer', 'payer', 'out')).rejects.toThrow(/blockhash/);
  rpc.getGenesisHash = async () => SOLANA_USDC_NETWORKS['mainnet-beta'].genesisHash;
  await expect(sign('payer', 'payer', 'out')).rejects.toThrow(/genesis/);
  expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
});

it('requires the independently agreed price and recipient before reading the payer key', async () => {
  const args = ['sign', ...flags, '--transaction', draft, '--role', 'payer', '--keypair', path('absent-key'),
    '--out', path('out'), '--state-dir', path('journal')];
  for (const terms of [[], ['--payee', address(payer), '--usd', '1.00'], ['--payee', address(payee), '--usd', '10.00']]) {
    await expect(run([...args, ...terms])).rejects.toThrow(/agreed --payee and --usd/);
  }
  await expect(readFile(path('out'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
});

it('returns the locally derived signature when the RPC loses the broadcast response', async () => {
  await sign('payer', 'payer', 'partial');
  draft = path('partial');
  await sign('fee-payer', 'payee', 'signed', ['--max-fee-lamports', '2050000']);
  const signed = Buffer.from(await readFile(path('signed'), 'utf8'), 'base64');
  const signature = bs58.encode(Transaction.from(signed).signature);
  rpc.sendRawTransaction.mockRejectedValueOnce(new Error('Connection reset'));
  const args = ['submit', ...flags, '--transaction', path('signed')];
  await expect(run(args)).rejects.toThrow(signature);
  await expect(run(args)).resolves.toMatchObject({ signature, status: 'submitted' });
  for (const [sent] of rpc.sendRawTransaction.mock.calls) expect(Buffer.from(sent)).toEqual(signed);
});
