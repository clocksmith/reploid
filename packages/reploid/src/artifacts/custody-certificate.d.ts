import type { SigningIdentity } from './identity.js';
export const CUSTODY_CERTIFICATE_SCHEMA: 'reploid.custody-key-certificate/v1';
export const CUSTODY_CERTIFICATE_LIFETIME_MS: number;
export interface CustodyKeyCertificate {
  schema: typeof CUSTODY_CERTIFICATE_SCHEMA; certificateId: string; participantId: string; custodyPeerId: string;
  custodyPublicKey: string; issuedAt: string; expiresAt: string; signature: string;
}
export interface CertificateWindow { atMs: number; maxLifetimeMs: number; maxClockSkewMs: number }
export function custodyCertificateBody(certificate: CustodyKeyCertificate): Omit<CustodyKeyCertificate, 'signature'>;
export function createCustodyKeyCertificate(input: { identity: SigningIdentity; custodyPeerId: string; custodyPublicKey: string;
  issuedAtMs: number; lifetimeMs: number; certificateId?: string }): Promise<CustodyKeyCertificate>;
export function certificateWindowProblems(certificate: Pick<CustodyKeyCertificate, 'issuedAt' | 'expiresAt'>, window: CertificateWindow): string[];
/** Problems with the certificate; an empty list means valid. */
export function checkCustodyKeyCertificate(certificate: unknown, context: { publicJwk: JsonWebKey } & CertificateWindow): Promise<string[]>;
export function createCustodyKeyCertifier(options: { identity: SigningIdentity; lifetimeMs?: number; now?: () => number;
  onIssue?: (certificate: CustodyKeyCertificate) => void }): Readonly<{
  certify(key: { custodyPeerId: string; custodyPublicKey: string }): Promise<CustodyKeyCertificate>;
}>;
declare const api: Record<string, unknown>;
export default api;
