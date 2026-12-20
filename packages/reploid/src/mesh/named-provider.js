/**
 * Whether one of the named computers serves a model. A serving computer that has not proved who it is is asked first; the
 * first proof naming one of them decides and the other questions are dropped. After `timeoutMs` without one: false.
 * `candidates` are the serving connections; `getVerified` and `verify` are the mesh's identity proofs.
 */
export async function findNamedProvider({ candidates, recipientIds, getVerified, verify, signal = null, timeoutMs = 5000 }) {
  const named = peerId => recipientIds.includes(getVerified(peerId));
  if (candidates.some(named)) return true;
  const found = new AbortController(), timer = setTimeout(() => found.abort(), timeoutMs);
  const until = signal ? AbortSignal.any([signal, found.signal]) : found.signal;
  try {
    await Promise.any(candidates.filter(peerId => !getVerified(peerId))
      .map(async peerId => { if (!recipientIds.includes(await verify(peerId, until))) throw new Error('Another computer'); }));
    return true;
  } catch { signal?.throwIfAborted(); return false; } finally { clearTimeout(timer); found.abort(); }
}
