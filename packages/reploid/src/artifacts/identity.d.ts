export interface SigningIdentity {
  version: number; algorithm: 'Ed25519' | 'ECDSA'; peerId: string; publicJwk: JsonWebKey; privateJwk: JsonWebKey;
  [field: string]: unknown;
}
export function createSigningIdentity(options: { algorithm: SigningIdentity['algorithm']; cryptoApi?: Crypto }): Promise<SigningIdentity>;
export function createPeerIdFromPublicJwk(key: JsonWebKey, cryptoApi?: Crypto): Promise<string>;
export function getIdentityImportAlgorithm(value?: object): AlgorithmIdentifier | EcKeyImportParams;
export function getIdentitySignAlgorithm(value?: object): AlgorithmIdentifier | EcdsaParams;
export function importSigningKey(bundle: SigningIdentity, cryptoApi?: Crypto): Promise<CryptoKey>;
export function importVerificationKey(bundle: SigningIdentity | JsonWebKey, cryptoApi?: Crypto): Promise<CryptoKey>;
export function verifyIdentitySignature(key: JsonWebKey, signature: Uint8Array, message: Uint8Array, cryptoApi?: Crypto): Promise<boolean>;
export function encodeBytes(value: unknown): Uint8Array;
export { fromBase64Url, toBase64Url } from './binary.js';
export interface SignedIntroductionBody<B = unknown> { body: B; publicJwk: JsonWebKey; signature: string }
/** A body signed by a participant identity over its canonical JSON, with no domain. */
export function signIntroductionBody<B>(body: B, identity: SigningIdentity): Promise<SignedIntroductionBody<B>>;
/** Throws unless the record is signed by the key whose participant ID is `participantId`. */
export function verifyIntroductionSignature(record: unknown, participantId: string): Promise<void>;
export { PARTICIPANT_ID_PATTERN, isParticipantId } from '../contracts/identifiers.js';
