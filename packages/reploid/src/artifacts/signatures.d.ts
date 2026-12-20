export { sha256Bytes, sha256HexUnprefixed, sha256Digest, sha256Hex } from '../hashing.js';
/** The `sha256:` digest of a value's canonical JSON. */
export function hashJson(value: unknown, cryptoApi?: Crypto): Promise<string>;
export function createSigningKeyPair(): Promise<CryptoKeyPair>;
export function exportPublicKey(publicKey: CryptoKey): Promise<string>;
export function exportPrivateKey(privateKey: CryptoKey): Promise<string>;
export function importPublicKey(publicKeyBase64: string): Promise<CryptoKey>;
export function importPrivateKey(privateKeyBase64: string): Promise<CryptoKey>;
export function importSigningKeyPair(pair: { privateKey: string; publicKey: string }): Promise<CryptoKeyPair>;
export function domainSeparatedPayload(domain: string, payload: unknown): Record<string, unknown>;
export function signCanonical(value: unknown, privateKey: CryptoKey, options?: { domain?: string | null }): Promise<string>;
export function verifyCanonicalSignature(value: unknown, publicKeyBase64: string, signatureBase64: string,
  options?: { domain?: string | null; allowLegacy?: boolean }): Promise<boolean>;
