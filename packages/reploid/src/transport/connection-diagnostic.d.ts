import type { SwarmTransport } from './swarm.js';

export const CONNECTION_ECHO_REQUEST: 'reploid:connection-echo-request';
export const CONNECTION_ECHO_RECEIVED: 'reploid:connection-echo-received';
export const CONNECTION_ECHO_REPLY: 'reploid:connection-echo-reply';

type Path = 'direct' | 'relayed';
type EchoReceipt = { requestId: string; bytes: string };
type PeerIdentity = (peer: string) => string | null;
type BoundTransport = Pick<SwarmTransport, 'sendToPeer' | 'onMessage'> & Required<Pick<SwarmTransport, 'getPeerBinding'>>;

export function receiveConnectionEcho(options: {
  transport: BoundTransport;
  verifyPeer: (peer: string, signal: AbortSignal) => Promise<string | null>;
  currentPeer: PeerIdentity;
  isOwner: (participant: string | null) => boolean;
  onReceipt: (receipt: EchoReceipt) => void;
}): void;
export function sendConnectionEcho(options: {
  transport: BoundTransport & Required<Pick<SwarmTransport, 'observePeerPath'>>;
  peer: string;
  participant: string;
  currentPeer: PeerIdentity;
  requestedPath: Path;
  signal: AbortSignal;
  onProgress: (progress: { requestId: string; stage: 'sent' | 'received'; requestedPath: Path }) => void;
}): Promise<EchoReceipt & { elapsedMs: number; requestedPath: Path; path: Path | null; pathBefore: Path | null; pathAfter: Path | null; passed: boolean }>;
