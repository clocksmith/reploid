export const DELIVERY_ATTESTATION_SCHEMA: 'reploid.custody-delivery-attestation/v1';
type Hash = (value: any) => string | Promise<string>;
export interface DeliveryAttestation { schema: typeof DELIVERY_ATTESTATION_SCHEMA; authorizationHash: string; signature: string; [field: string]: unknown }
export function deliveryAttestationBody(input: { receipt: any; attestedAt: string; hash: Hash }): Promise<Omit<DeliveryAttestation, 'signature'>>;
export function signDeliveryAttestation(input: { receipt: any; attestedAt: string; privateKey: CryptoKey; hash: Hash }): Promise<DeliveryAttestation>;
export function verifyDeliveryAttestation(input: { attestation: unknown; receipt: any; publicKey: string; hash: Hash }): Promise<boolean>;
export function deliveryEvidenceId(input: { authorizationHash: string; artifactId: string }): Promise<string>;
export function deliveryEvidenceFromRecord(record: any, artifactId?: string): Record<string, unknown> | null;
declare const api: Record<string, unknown>;
export default api;
