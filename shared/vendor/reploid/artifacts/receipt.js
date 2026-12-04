import { canonicalize as stableJson } from './canonical-json.js';
import { wholeModelReceiptFields } from './whole-model-receipt.js';
import { sha256HexUnprefixed } from './signatures.js';
/**
 * @fileoverview Signed receipt primitives for swarm contribution proof.
 */

import {
  encodeBytes,
  getIdentitySignAlgorithm,
  importSigningKey,
  verifyIdentitySignature,
  toBase64Url,
  fromBase64Url,
  createPeerIdFromPublicJwk
} from './identity.js';



const getCryptoApi = (cryptoApi) => {
  const api = cryptoApi || globalThis.crypto;
  if (!api?.subtle) {
    throw new Error('WebCrypto unavailable');
  }
  return api;
};


export function getReceiptPayload(receipt = {}) {
  return {
    version: Number(receipt.version || 1),
    receiptId: String(receipt.receiptId || ''),
    provider: String(receipt.provider || ''),
    consumer: String(receipt.consumer || ''),
    jobHash: String(receipt.jobHash || ''),
    model: String(receipt.model || ''),
    inputTokens: Math.max(0, Number(receipt.inputTokens || 0)),
    outputTokens: Math.max(0, Number(receipt.outputTokens || 0)),
    status: String(receipt.status || 'completed'),
    timestamp: Number(receipt.timestamp || Date.now()),
    // Version 3 adds the signed settings binding to version 2 (see whole-model-receipt.js). Fields
    // not listed for the receipt's version are never signed.
    ...([2, 3].includes(Number(receipt.version)) ? wholeModelReceiptFields({ ...receipt, version: Number(receipt.version) }) : {})
  };
}

export function canonicalizeReceiptPayload(receipt = {}) {
  return stableJson(getReceiptPayload(receipt));
}

export async function createReceiptDraft(input = {}, cryptoApi = globalThis.crypto) {
  const payload = getReceiptPayload({
    ...input,
    receiptId: ''
  });
  const digest = await sha256HexUnprefixed(canonicalizeReceiptPayload(payload), getCryptoApi(cryptoApi));

  return {
    ...payload,
    receiptId: String(input.receiptId || `receipt:${digest.slice(0, 24)}`)
  };
}

async function signPayload(payload, bundle, cryptoApi = globalThis.crypto) {
  const subtle = getCryptoApi(cryptoApi).subtle;
  const signingKey = await importSigningKey(bundle, cryptoApi);
  const signature = await subtle.sign(
    getIdentitySignAlgorithm(bundle),
    signingKey,
    encodeBytes(canonicalizeReceiptPayload(payload))
  );
  return toBase64Url(signature);
}

const SUPPORTED_RECEIPT_VERSIONS = new Set([1, 2, 3]);

async function verifyPayload(payload, signature, publicJwk, cryptoApi = globalThis.crypto) {
  try {
    return await verifyIdentitySignature(publicJwk, fromBase64Url(signature),
      encodeBytes(canonicalizeReceiptPayload(payload)), cryptoApi);
  } catch {
    return false;
  }
}

export async function signReceiptDraft(draft, providerBundle, cryptoApi = globalThis.crypto) {
  const payload = getReceiptPayload(draft);
  return {
    ...payload,
    providerSignature: await signPayload(payload, providerBundle, cryptoApi),
    providerKey: providerBundle.publicJwk
  };
}

// The countersigned receipt is rebuilt from the signed payload: a field the provider's object
// carried outside its signature is dropped instead of gaining the look of a countersigned fact.
export async function countersignReceipt(receipt, consumerBundle, cryptoApi = globalThis.crypto) {
  const payload = getReceiptPayload(receipt);
  return {
    ...payload,
    providerSignature: receipt.providerSignature,
    providerKey: receipt.providerKey,
    consumerSignature: await signPayload(payload, consumerBundle, cryptoApi),
    consumerKey: consumerBundle.publicJwk
  };
}

async function receiptKeyBindingsValid(payload, receipt, cryptoApi) {
  if (![2, 3].includes(payload.version)) return true;
  try {
    if (await createPeerIdFromPublicJwk(receipt.providerKey, cryptoApi) !== receipt.provider) return false;
    if (receipt.consumerSignature && await createPeerIdFromPublicJwk(receipt.consumerKey, cryptoApi) !== receipt.consumer) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function verifyReceipt(receipt, cryptoApi = globalThis.crypto) {
  const payload = getReceiptPayload(receipt);
  if (!SUPPORTED_RECEIPT_VERSIONS.has(payload.version) || !await receiptKeyBindingsValid(payload, receipt, cryptoApi)) {
    return { providerValid: false, consumerValid: false, valid: false };
  }

  const providerValid = receipt?.providerSignature && receipt?.providerKey
    ? await verifyPayload(payload, receipt.providerSignature, receipt.providerKey, cryptoApi)
    : false;

  const consumerValid = !receipt?.consumerSignature || !receipt?.consumerKey
    ? false
    : await verifyPayload(payload, receipt.consumerSignature, receipt.consumerKey, cryptoApi);

  return {
    providerValid,
    consumerValid,
    valid: providerValid && (!receipt?.consumerSignature || consumerValid)
  };
}

export default {
  canonicalizeReceiptPayload,
  countersignReceipt,
  createReceiptDraft,
  getReceiptPayload,
  signReceiptDraft,
  verifyReceipt
};
