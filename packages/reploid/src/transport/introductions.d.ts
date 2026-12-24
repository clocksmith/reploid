import type { SigningIdentity } from '../artifacts/identity.js';
export interface IntroductionPolicy {
  schema: 'reploid.introductions-policy/v1'; contactTtlMs: number; messageTtlMs: number;
  maxContacts: number; maxPending: number; maxMessageBytes: number; maxMessagesPerWindow: number;
  maxRoutingContacts?: number; contactFanout?: number; directoryWarmupMs?: number;
  windowMs: number; maxBootstrapRoutes: number; maxClockSkewMs: number;
}
export interface PeerContact {
  body: { schema: 'reploid.contact/v1'; participantId: string; peerId: string; roomId: string;
    sequence: number; createdAt: number; expiresAt: number; encryptionKey: JsonWebKey; admission?: { schema: 'reploid.room-admission/v1'; proof: string } };
  publicJwk: JsonWebKey; signature: string;
}
export interface IntroductionEnvelope { record: { body: Record<string, unknown>; publicJwk: JsonWebKey; signature: string }; forwarded: boolean }
export type IntroductionRoute = (envelope: IntroductionEnvelope) => boolean | void | Promise<boolean | void>;
export interface IntroductionGrant { action: 'admit' | 'connect' | 'forward' | 'announce'; roomId: string;
  contact?: PeerContact; from?: PeerContact; to?: string }
export interface DirectoryCapability {
  modelIdentity: string; kind: 'whole-model' | 'model-stage' | 'model-files' | 'web-search'; planId?: string | null;
}
export interface DirectoryCandidate extends DirectoryCapability { peerId: string; participantId: string; ticket: string }
export interface DirectoryCursor { bucket: number; after: string }
export interface CapabilityDirectoryOptions {
  getLocalCapabilities(): DirectoryCapability[] | Promise<DirectoryCapability[]>;
  isBlocked?(id: string): boolean;
}
export interface PeerIntroductions {
  /** Searches reachable directory contacts with bounded coverage. The cursor continues a page of provider buckets. */
  lookupCapabilities(selector: DirectoryCapability, options?: { signal?: AbortSignal; cursor?: DirectoryCursor | null }):
    Promise<{ candidates: DirectoryCandidate[]; nextCursor: DirectoryCursor | null; coverage: 'bounded'; exhausted: boolean }>;
  /** Consumes one lookup ticket; verifies current readiness and the publisher's signature on a live direct channel. */
  connectCapability(candidate: DirectoryCandidate, options?: { signal?: AbortSignal }): Promise<boolean>;
  refreshCapabilities(): Promise<void>;
  getDirectoryState(): { leases: number; candidates: number; publications: (DirectoryCapability & { replicas: number })[] } | null;
  connectKnownPeer(peerId: string, signal?: AbortSignal): Promise<boolean>;
  exportContact(): PeerContact;
  /** The same record, renewed first when it is about to expire. */
  currentContact(): Promise<PeerContact>;
  announce(peerId: string): Promise<void>;
  connect(contact: PeerContact, route: IntroductionRoute, signal?: AbortSignal): Promise<void>;
  receive(via: string | null, type: string, value: unknown, replyRoute?: IntroductionRoute): Promise<void>;
  cancelPending(peerId: string): void;
  retirePeer(peerId: string, attemptId?: string): void; settled(peerId: string): void;
  getState(): { contacts: number; pending: number; closed: boolean }; close(): void;
}
export interface IntroductionExchange { attemptId: string; isActive(): boolean; publish(message: Record<string, unknown>): Promise<void> }
export interface IntroductionTransport {
  getPeerId(): string; getConnectedPeers(): { id: string }[];
  onMessage(type: string, listener: (via: string, value: unknown) => void): void;
  sendToPeer(peerId: string, type: string, payload: unknown): boolean;
  connectIntroducedPeer(peerId: string, exchange: IntroductionExchange): Promise<void>;
  acceptIntroductionSignal(peerId: string, payload: Record<string, unknown>, exchange: IntroductionExchange): Promise<void>;
  cancelIntroduction?(peerId: string, attemptId: string): void;
  /** True while a direct negotiation with the peer through healthy discovery is still opening. */
  isOpeningDirectly?(peerId: string): boolean;
  getPeerAttempt?(peerId: string): string | null;
  getPeerBinding?(peerId: string): { local: string; remote: string } | null;
  canConnectPeer?(peerId: string): boolean; isDirectPeer?(peerId: string): boolean; isPublicMesh?(): boolean;
}
export interface IntroductionOptions {
  getIdentity(): SigningIdentity | Promise<SigningIdentity>;
  createAdmission?: (body: Omit<PeerContact['body'], 'admission'>) => Promise<NonNullable<PeerContact['body']['admission']>>;
  authorize(request: IntroductionGrant): boolean | Promise<boolean>;
  directory?: CapabilityDirectoryOptions; policy?: IntroductionPolicy;
}
export const INTRODUCTION_CONTACT: 'reploid:introduction-contact', INTRODUCTION_SIGNAL: 'reploid:introduction-signal';
export function createPeerIntroductions(options: {
  transport: IntroductionTransport; identity: SigningIdentity; roomId: string;
  authorize: IntroductionOptions['authorize']; createAdmission?: IntroductionOptions['createAdmission']; directory?: CapabilityDirectoryOptions; policy?: IntroductionPolicy;
  now?: () => number; onError?: (error: Error) => void;
}): Promise<PeerIntroductions>;
