import { ownerPairingRoomId, receiveCircleOwnerCommands } from '../../packages/reploid/src/transport/index.js';
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };

const REVOCATION_POLICIES = new Set(['finish', 'stop']);

/** Invoked by the owner's authenticated desktop control channel. */
export async function handleCircleInviteOwnerCommand({ ownerPairing, authenticatePeer, peerId, ...options }) {
  const owner = await authenticatePeer(peerId);
  if (!owner || !ownerPairing.isOwner(owner)) throw Error('Only a paired owner can manage invites');
  return runCircleInviteCommand(options);
}

export function attachCircleInviteOwner({ transport, verifyPeer, currentPeer, isOwner, invites, roomId }) {
  receiveCircleOwnerCommands({ transport, verifyPeer, currentPeer, isOwner,
    handle: command => runCircleInviteCommand({ invites, roomId, command }) });
}

/** Synchronous after the HTTP or WebRTC owner check. Only the host supplies the routing room. */
function runCircleInviteCommand({ invites, getQueuedCount, getActiveCount, revocationPolicy = 'finish', roomId, command }) {
  if (!REVOCATION_POLICIES.has(revocationPolicy)) throw Error('Invalid revocation policy');
  switch (command?.op) {
    case 'circle-invites.list':
      return invites.list().map(invite => ({
        ...invite,
        queuedRequests: getQueuedCount?.(invite.inviteId) ?? null,
        activeRequests: getActiveCount?.(invite.inviteId) ?? null,
        revocationPolicy
      }));
    case 'circle-invites.issue':
      return {
        ...invites.issue({
          expiresAt: command.expiresAt,
          maxRequests: command.maxRequests,
          maxOutputTokens: command.maxOutputTokens
        }),
        ...(ownerPairingRoomId(roomId) && roomId !== bootstrap.publicRoomId ? { roomId } : {}),
        revocationPolicy
      };
    case 'circle-invites.revoke': {
      const revoked = invites.revoke(command.inviteId);
      return revoked ? { ...revoked, revocationPolicy } : null;
    }
    default:
      throw Error('Unknown invite operation');
  }
}
