// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { describe, it, expect } from 'vitest';
import { createUsdcQuote, verifyUsdcQuote } from '@reploid/payments';
import { rememberPaymentAuthorization } from '../../scripts/settlement/solana-authorization.js';

const provider = Keypair.generate();
const sign = bytes => nacl.sign.detached(bytes, provider.secretKey);
const terms = {
  jobId: '37'.repeat(16), network: 'devnet', usd: '1.27',
  payer: Keypair.generate().publicKey.toBase58(), payee: provider.publicKey.toBase58(),
  expiresAt: Math.floor(Date.now() / 1000) + 300,
};

describe('portable job quote', () => {
  it('verifies after transport with the agreed parties and exact units; wall-clock expiry only affects new authorizations', async () => {
    const original = await createUsdcQuote(terms, sign);
    const received = JSON.parse(JSON.stringify(original));
    const quote = await verifyUsdcQuote(received, { expectedPayer: terms.payer, expectedPayee: terms.payee });
    expect(quote.amountMicros).toBe('1270000');
    expect(quote.reference).toMatch(/^sha256:[0-9a-f]{64}$/);
    received.terms = Object.fromEntries(Object.entries(received.terms).reverse());
    expect(await verifyUsdcQuote(received, { now: null })).toEqual(quote);
    await expect(verifyUsdcQuote(received, { now: terms.expiresAt + 1 })).rejects.toThrow(/Expired/);
    await expect(verifyUsdcQuote(received, { expectedPayee: terms.payer })).rejects.toThrow(/wallet/);
  });

  it('binds the job, mint, cluster, both wallets, expiry and amount to the payee signature', async () => {
    const good = await createUsdcQuote(terms, sign);
    for (const change of [{ usd: '1.28' }, { jobId: '55'.repeat(16) }, { expiresAt: terms.expiresAt + 1 },
      { payer: Keypair.generate().publicKey.toBase58() }, { payee: terms.payer }, { mint: terms.payer },
      { network: 'mainnet-beta' }, { genesisHash: undefined }, { foreign: 'unsupported' }]) {
      await expect(verifyUsdcQuote({ ...good, terms: { ...good.terms, ...change } })).rejects.toThrow();
    }
    const other = Keypair.generate();
    await expect(createUsdcQuote(terms, m => nacl.sign.detached(m, other.secretKey))).rejects.toThrow(/signature/);
  });

  it('rejects zero, fractional cents, ambiguous amounts, floating point numbers and SPL overflow', async () => {
    for (const usd of ['0.00', '01.00', '1', '1e3', '1.234', '-1.00', 1.10, '18446744073709.56']) {
      await expect(createUsdcQuote({ ...terms, usd }, sign)).rejects.toThrow();
    }
    const max = await createUsdcQuote({ ...terms, usd: '18446744073709.55' }, sign);
    expect((await verifyUsdcQuote(max)).amountMicros).toBe('18446744073709550000');
  });
});

it('persists one payer authorization across racing preparations and identical-message retries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reploid-usdc-authorizations-'));
  try {
    const quote = await verifyUsdcQuote(await createUsdcQuote(terms, sign));
    const messages = [Uint8Array.of(1), Uint8Array.of(2)];
    const attempt = messageBytes => rememberPaymentAuthorization({ quote, messageBytes, directory });
    const race = await Promise.allSettled(messages.map(attempt));
    expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const won = race.findIndex(r => r.status === 'fulfilled');
    await expect(attempt(messages[won])).resolves.toBeUndefined();
    await expect(attempt(messages[1 - won])).rejects.toThrow(/already authorized/);
    const revised = await verifyUsdcQuote(await createUsdcQuote({ ...terms, expiresAt: terms.expiresAt + 1 }, sign));
    await expect(rememberPaymentAuthorization({ quote: revised, messageBytes: messages[won], directory })).rejects.toThrow(/already authorized/);
    expect(await readdir(directory)).toHaveLength(1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
