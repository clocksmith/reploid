import type { SwarmTransport } from './swarm.js';

export const CIRCLE_OWNER_REQUEST: 'reploid:circle-owner-request';
export const CIRCLE_OWNER_RESULT: 'reploid:circle-owner-result';
type Channel = {
  transport: Required<Pick<SwarmTransport, 'getPeerBinding' | 'onMessage' | 'sendToPeer'>>;
  currentPeer(peer: string): string | null;
};
type InviteCommand =
  | { op: 'circle-invites.issue'; expiresAt: number; maxRequests: number; maxOutputTokens: number }
  | { op: 'circle-invites.list' }
  | { op: 'circle-invites.revoke'; inviteId: string };

export function receiveCircleOwnerCommands(options: Channel & {
  verifyPeer(peer: string, signal: AbortSignal): Promise<string | null>;
  isOwner(participant: string): boolean;
  handle(command: unknown): Record<string, unknown> | Record<string, unknown>[] | null;
}): void;
export function requestCircleOwner(options: Channel & {
  hostPeer: string;
  hostParticipantId: string;
  command: InviteCommand;
  signal?: AbortSignal;
}): Promise<unknown>;
