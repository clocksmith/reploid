import type { SigningIdentity } from './identity.js';
export const REGISTRATION_PROOF_SCHEMA: 'reploid.device-registration-proof/v1';
export const SESSION_BINDING_SCHEMA: 'reploid.device-session-binding/v1';
export const DEVICE_HOSTS: readonly ['browser', 'native'];
export type DeviceHost = typeof DEVICE_HOSTS[number];
export interface RegistrationChallenge { challengeId: string; nonce: string; accountId: string; audience: string; [field: string]: unknown }
export interface SessionChallenge { challengeId: string; nonce: string; accountId: string; sessionId: string; [field: string]: unknown }
export interface DeviceRegistrationProof {
  schema: typeof REGISTRATION_PROOF_SCHEMA; challengeId: string; nonce: string; accountId: string; audience: string;
  participantId: string; publicJwk: JsonWebKey; host: DeviceHost; signature: string;
}
export interface SessionBinding {
  schema: typeof SESSION_BINDING_SCHEMA; challengeId: string; nonce: string; accountId: string; sessionId: string;
  participantId: string; signature: string;
}
/** The key's canonical public members, or null when it is not a supported public key. */
export function normalizeParticipantPublicKey(jwk: unknown): JsonWebKey | null;
export function isCanonicalBase64Url(text: unknown, bytes: number): boolean;
export function isLowSP256Signature(signature: string): boolean;
export function isCanonicalParticipantProof(publicJwk: unknown, signature: unknown): boolean;
export function participantIdFor(publicJwk: JsonWebKey): Promise<string>;
export function signAsParticipant(identity: SigningIdentity, domain: string, body: unknown): Promise<string>;
export function verifyParticipantSignature(publicJwk: JsonWebKey, domain: string, body: unknown, signature: unknown): Promise<boolean>;
export function registrationProofBody(input: { challenge: RegistrationChallenge; participantId: string; publicJwk: JsonWebKey;
  host: DeviceHost }): Omit<DeviceRegistrationProof, 'signature'>;
export function createDeviceRegistrationProof(input: { identity: SigningIdentity; challenge: RegistrationChallenge;
  host: DeviceHost }): Promise<DeviceRegistrationProof>;
export function sessionBindingBody(input: { challenge: SessionChallenge; participantId: string }): Omit<SessionBinding, 'signature'>;
export function createSessionBinding(input: { identity: SigningIdentity; challenge: SessionChallenge }): Promise<SessionBinding>;
export function checkSessionBinding(binding: unknown, context: { publicJwk: JsonWebKey; challenge: SessionChallenge }): Promise<boolean>;
/** `problem` is null when the proof is valid. Challenge freshness and ownership are the store's checks. */
export function checkDeviceRegistrationProof(proof: unknown): Promise<{ problem: string; publicJwk?: undefined; participantId?: undefined }
  | { problem: null; publicJwk: JsonWebKey; participantId: string }>;
declare const api: Record<string, unknown>;
export default api;
