import type { IntroductionBootstrapOptions } from './introduction-bootstrap.js';
import type { IntroductionOptions, PeerIntroductions } from './introductions.js';
import type { ResolvedConfig } from '../config/index.js';
export type SwarmDataChannelLabel = 'reploid-custody' | 'reploid-partitions'
  | 'reploid-partitions-input' | 'reploid-partitions-control' | 'reploid-jobs' | 'reploid-partitions-ordered' | 'reploid-training';
export declare const SWARM_AUXILIARY_CHANNELS: readonly SwarmDataChannelLabel[];
export interface SwarmTransport {
  getPeerStates?(): Array<{ id: string; attemptId?: string; authenticated?: boolean; failure?: string | null; phase: string; transport: string; updatedAt: number; iceState: string | null; channelState: string | null;
    /** This computer's own observations: null until the connection's statistics name its path, and until a ping is answered. */
    path?: 'direct' | 'relayed' | null; roundTripMs?: number | null }>;
  observePeerAuthentication?(peerId: string, attemptId: string): void;
  /** Open a public direct channel within the shared pending/live budget. Callers verify remote identity and capability separately. */
  ensurePeer?(peerId: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<boolean>;
  getIntroductions(): PeerIntroductions | null;
  /** `options.path` sends on that open fresh path; otherwise, or once it closes, on the connection's own channel. */
  init(): Promise<boolean>; disconnect(): void; sendToPeer(peerId: string, type: string, payload: unknown, options?: { path?: number }): boolean;
  /** `context.path` is the fresh path a frame arrived on; 0 is the connection's own channel. */
  broadcast(type: string, payload: unknown): number; onMessage(type: string, handler: (peerId: string, payload: Record<string, unknown>, envelope?: object, context?: { path: number }) => void): void;
  /** Fresh-path recovery on the same connection: a new SCTP stream, or an ICE restart through renegotiation. */
  supportsFreshPaths?(): boolean;
  openFreshPath?(peerId: string, options?: { timeoutMs?: number }): Promise<number | null>;
  restartPath?(peerId: string, options?: { timeoutMs?: number }): Promise<boolean>;
  allowPathRecovery?(peerId: string): void;
  getConnectionState(): string; getConnectedPeers(): object[]; getStats(): Record<string, unknown>; getClock(): number; tick(): number;
  getPeerId(): string | null;
  /** Compatibility alias; use getPeerId for new consumers. */
  _getPeerId(): string | null; _getSessionId(): string | null;
  getPeerBinding?(peerId: string): { local: string; remote: string } | null;
  observePeerPath?(peerId: string): Promise<'direct' | 'relayed' | null>;
  onDataChannel(label: SwarmDataChannelLabel, handler: (peerId: string, channel: RTCDataChannel) => void): () => void;
  openDataChannel(peerId: string, label: SwarmDataChannelLabel): RTCDataChannel;
  /** The connection's one unreliable channel for send follow-ups. The peer is not told of it. Throws without a direct connection. */
  openFollowUpChannel?(peerId: string): RTCDataChannel;
}
export interface SwarmOptions {
  config: ResolvedConfig; Utils: { logger: Record<'info'|'debug'|'warn'|'error', (...args: unknown[]) => void>; generateId(prefix: string): string };
  EventBus: { emit(name: string, payload: unknown): void };
  peerId?: string; getSessionId?: () => string; getRoomCredentials?: () => { roomId: string; token: string };
  introductions?: IntroductionOptions;
  introductionBootstrap?: IntroductionBootstrapOptions;
  signalingAdapter?: { publish(message: Record<string, unknown>): unknown | Promise<unknown>;
    subscribe(listener: (message: Record<string, unknown>) => void): () => void };
  getRtcConfig?: () => RTCConfiguration | Promise<RTCConfiguration>;
  rtcConfig?: RTCConfiguration; WebSocket?: typeof WebSocket; RTCPeerConnection?: typeof RTCPeerConnection;
  RTCSessionDescription?: typeof RTCSessionDescription; RTCIceCandidate?: typeof RTCIceCandidate;
}
export function createWebRTCSwarm(options: SwarmOptions): SwarmTransport;
declare const WebRTCSwarm: { metadata: Readonly<Record<string, unknown>>; factory: typeof createWebRTCSwarm };
export default WebRTCSwarm;
