import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { resolveUsdcNetwork } from './solana.js';

const format = 'reploid.usdc-quote/v1';
const encoder = new globalThis.TextEncoder();
const maxUnits = (1n << 64n) - 1n;
const fields = ['format', 'jobId', 'network', 'genesisHash', 'mint', 'payer', 'payee', 'usd', 'expiresAt'];

function exactFields(value, names) {
  return value && typeof value === 'object' && Object.keys(value).length === names.length
    && names.every(name => Object.hasOwn(value, name));
}

function walletAddress(text) {
  if (typeof text !== 'string' || text.length > 44) throw new Error('Expected a Solana wallet address');
  const key = new PublicKey(text);
  if (key.toBase58() !== text || !PublicKey.isOnCurve(key.toBytes())) throw new Error('Expected a canonical signing wallet');
  return key;
}

// One USD cent buys exactly 10,000 native USDC base units under this quote.
function amountMicros(usd) {
  if (typeof usd !== 'string' || !/^(0|[1-9][0-9]{0,13})\.[0-9]{2}$/.test(usd)) {
    throw new Error('Quote USD as a decimal string with exactly two fractional digits');
  }
  const units = BigInt(usd.replace('.', '')) * 10000n;
  if (units === 0n || units > maxUnits) throw new Error('Payment exceeds the supported positive USDC amount range');
  return units.toString();
}

function checkTerms(terms, now) {
  if (!exactFields(terms, fields) || terms.format !== format || typeof terms.jobId !== 'string'
    || !/^[0-9a-f]{32}$/.test(terms.jobId)) throw new Error('Invalid USDC job quote');
  const profile = resolveUsdcNetwork(terms.network, terms.genesisHash);
  if (terms.mint !== profile.mint || terms.genesisHash !== profile.genesisHash) throw new Error('Unpinned quote asset');
  walletAddress(terms.payer);
  const payee = walletAddress(terms.payee);
  if (terms.payer === terms.payee) throw new Error('Quote requires distinct wallets');
  if (!Number.isSafeInteger(terms.expiresAt) || terms.expiresAt <= 0) throw new Error('Invalid quote expiry');
  if (now !== null && (!Number.isSafeInteger(now) || now < 0 || now > terms.expiresAt)) throw new Error('Expired quote or invalid clock');
  return { payee, units: amountMicros(terms.usd) };
}

// Fixed field order makes signatures independent of how files and wallets order their JSON.
function signingBytes(terms) {
  return encoder.encode(JSON.stringify(Object.fromEntries(fields.map(key => [key, terms[key]]))));
}

const clock = () => Math.floor(Date.now() / 1000);

/** signMessage is the issuing payee wallet's detached Ed25519 signing callback. */
export async function createUsdcQuote({ jobId, payer, payee, network, genesisHash, usd, expiresAt }, signMessage) {
  const terms = { format, jobId, ...resolveUsdcNetwork(network, genesisHash), payer, payee, usd, expiresAt };
  checkTerms(terms, clock());
  const signed = await signMessage(signingBytes(terms));
  const envelope = { terms, signature: bs58.encode(signed) };
  await verifyUsdcQuote(envelope);
  return envelope;
}

/** Pin expectedPayee to the provider wallet agreed for this job. now:null verifies historical terms. */
export async function verifyUsdcQuote(envelope, { expectedPayee, expectedPayer, now = clock() } = {}) {
  if (!exactFields(envelope, ['terms', 'signature']) || typeof envelope.signature !== 'string'
    || envelope.signature.length > 88) throw new Error('Invalid signed quote');
  // Snapshot before asynchronous WebCrypto work or application callbacks.
  const terms = { ...envelope.terms };
  const { payee, units } = checkTerms(terms, now);
  if ((expectedPayee !== undefined && expectedPayee !== terms.payee)
      || (expectedPayer !== undefined && expectedPayer !== terms.payer)) throw new Error('Unexpected job wallet');
  const message = signingBytes(terms);
  const signature = bs58.decode(envelope.signature);
  if (signature.length !== 64 || !nacl.sign.detached.verify(message, signature, payee.toBytes())) throw new Error('Invalid payee signature');
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', message));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return Object.freeze({ ...terms, amountMicros: units, reference: 'sha256:' + hex });
}
