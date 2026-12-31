/** The identity check of split-model channels, with a log line that says what happened. A channel that closes before the
 * check ends gives no verdict on the peer: a computer that serves no stage closes every such channel, and is dialed again.
 * So a close is named as one, once per peer until a check succeeds. Refusals and timeouts are always logged. */
const MAX_REMEMBERED = 256;

export function createLoggedPeerVerification({ verify, logger, isClosed = () => false }) {
  const dropped = new Set();
  return async (peerId, signal) => {
    try {
      const participantId = await verify(peerId, signal);
      dropped.delete(peerId);
      return participantId;
    } catch (error) {
      if (error?.code !== 'PARTITION_CHANNEL_CLOSED') {
        logger.warn('Native participant identity verification failed', peerId, error?.message);
      } else if (!isClosed() && !dropped.has(peerId)) {
        if (dropped.size >= MAX_REMEMBERED) dropped.delete(dropped.values().next().value);
        dropped.add(peerId);
        logger.warn('Native participant split-model channel closed before its identity check ended', peerId, error.message);
      }
      throw error;
    }
  };
}
