/** Pre-authorized ordered fallback execution with valid-continuation deduplication and single charge. */

export const PREAUTHORIZED_FALLBACK_SCHEMA = 'reploid.preauthorized-fallback-plan/v1';

const PEER_LIST_LIMIT = 8;
const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;

const assert = (ok, message) => {
  if (!ok) throw new Error(`Pre-authorized failover: ${message}`);
};

export function createPreauthorizedFallbackPlan({ peers, maxCredits, modelIdentity, scope = 'owned-fleet' } = {}) {
  assert(Array.isArray(peers) && peers.length >= 1 && peers.length <= PEER_LIST_LIMIT,
    `between 1 and ${PEER_LIST_LIMIT} approved peer IDs are required`);
  const normalized = peers.map(peer => (typeof peer === 'string' ? peer.trim() : ''));
  assert(normalized.every(Boolean) && new Set(normalized).size === normalized.length,
    'approved peer IDs must be non-empty and unique');
  assert(Number.isFinite(maxCredits) && maxCredits > 0, 'positive maxCredits is required');
  assert(typeof modelIdentity === 'string' && DIGEST_PATTERN.test(modelIdentity),
    'exact sha256 modelIdentity is required');
  assert(typeof scope === 'string' && scope.trim().length > 0, 'explicit scope is required');
  return Object.freeze({
    schema: PREAUTHORIZED_FALLBACK_SCHEMA,
    peers: Object.freeze(normalized),
    maxCredits,
    modelIdentity,
    scope: scope.trim(),
  });
}

export async function executeWithPreauthorizedFailover({
  plan,
  messages,
  executeOnPeer,
  onDelta = () => {},
  onFailover = () => {},
  now = () => performance.now(),
  signal,
} = {}) {
  assert(plan?.schema === PREAUTHORIZED_FALLBACK_SCHEMA && Array.isArray(plan.peers) && plan.peers.length > 0,
    'valid pre-authorized fallback plan is required');
  assert(Array.isArray(messages), 'messages array is required');
  assert(typeof executeOnPeer === 'function', 'executeOnPeer callback is required');

  let prefix = '';
  const attempts = [];
  const failovers = [];

  for (let index = 0; index < plan.peers.length; index++) {
    signal?.throwIfAborted?.();
    const peerId = plan.peers[index];
    const isFallback = index > 0;
    const prefixBeforeAttempt = prefix;
    const startedAt = now();
    let attemptRaw = '';
    let streamedNovel = '';
    let streamMode = isFallback && prefixBeforeAttempt.length > 0 ? 'pending' : 'suffix-direct';
    let replacementPrefillMs = null;

    const emitNovel = text => {
      if (!text) return;
      if (isFallback && replacementPrefillMs === null) {
        replacementPrefillMs = Math.max(0, now() - startedAt);
      }
      streamedNovel += text;
      prefix += text;
      onDelta(text, { peerId, attemptIndex: index, continuation: isFallback });
    };

    const handleDelta = chunk => {
      const text = typeof chunk === 'string' ? chunk : '';
      if (!text) return;
      attemptRaw += text;
      if (streamMode === 'pending') {
        if (attemptRaw.length < prefixBeforeAttempt.length) {
          if (prefixBeforeAttempt.startsWith(attemptRaw)) return;
          streamMode = 'suffix-direct';
          emitNovel(attemptRaw);
          return;
        }
        if (attemptRaw.startsWith(prefixBeforeAttempt)) {
          streamMode = 'strip-prefix';
          emitNovel(attemptRaw.slice(prefixBeforeAttempt.length));
          return;
        }
        streamMode = 'suffix-direct';
        emitNovel(attemptRaw);
        return;
      }
      emitNovel(text);
    };

    try {
      const result = await executeOnPeer({
        peerId,
        attemptIndex: index,
        messages,
        prefix: prefixBeforeAttempt,
        continuation: isFallback && prefixBeforeAttempt.length > 0,
        maxCredits: plan.maxCredits,
        modelIdentity: plan.modelIdentity,
        scope: plan.scope,
        onDelta: handleDelta,
        signal,
      });

      const rawText = typeof result === 'string' ? result : String(result?.text ?? result?.content ?? '');
      const targetNovel = isFallback && prefixBeforeAttempt.length > 0 && rawText.startsWith(prefixBeforeAttempt)
        ? rawText.slice(prefixBeforeAttempt.length)
        : rawText;
      if (targetNovel.length > streamedNovel.length && targetNovel.startsWith(streamedNovel)) {
        emitNovel(targetNovel.slice(streamedNovel.length));
      } else if (streamedNovel.length === 0 && targetNovel.length > 0 && attemptRaw.length === 0) {
        emitNovel(targetNovel);
      }
      if (isFallback && replacementPrefillMs === null) {
        replacementPrefillMs = Math.max(0, now() - startedAt);
      }

      const rawCharge = typeof result === 'object' && result !== null
        ? (result.charge ?? result.outputTokens ?? 0)
        : 0;
      const charge = Number(rawCharge);
      assert(Number.isFinite(charge) && charge >= 0 && charge <= plan.maxCredits,
        `invalid charge ${charge} for peer ${peerId}`);

      attempts.push(Object.freeze({
        peerId,
        attemptIndex: index,
        status: 'completed',
        charge,
        prefixLength: prefixBeforeAttempt.length,
        replacementPrefillMs,
      }));

      return Object.freeze({
        text: prefix,
        completedByPeerId: peerId,
        attempts: Object.freeze(attempts),
        failovers: Object.freeze(failovers),
        totalCharge: charge,
        chargeCount: 1,
        replacementPrefillMs,
        receipt: typeof result === 'object' && result !== null ? (result.receipt ?? null) : null,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const message = String(error?.message || error || 'Peer execution failed');
      attempts.push(Object.freeze({
        peerId,
        attemptIndex: index,
        status: 'failed',
        charge: 0,
        prefixLength: prefix.length,
        error: message,
      }));
      const nextPeerId = plan.peers[index + 1] ?? null;
      if (nextPeerId) {
        const event = Object.freeze({
          fromPeerId: peerId,
          toPeerId: nextPeerId,
          attemptIndex: index,
          prefixLength: prefix.length,
          reason: message,
        });
        failovers.push(event);
        onFailover(event);
      }
    }
  }

  const summary = attempts.map(item => `${item.peerId}: ${item.error}`).join('; ');
  const failure = new Error(`All pre-authorized peers failed (${summary})`);
  Object.assign(failure, { attempts, failovers, chargeCount: 0, totalCharge: 0 });
  throw failure;
}
