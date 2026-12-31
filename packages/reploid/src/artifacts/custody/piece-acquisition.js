/** Coordinates verified acquisition across eligible sources. Existing custody
 * exchanges can supply read(piece); storage and source credentials are host ports.
 */
import { untilAborted } from '../../cancellation.js';
import { countSupplier } from './supplier-summary.js';

export function createPieceAcquisition({ sources, cache, authorize, verify, limits, foregroundIdle }) {
  if (typeof sources !== 'function' || typeof authorize !== 'function' || typeof verify !== 'function'
    || typeof foregroundIdle !== 'function' || !cache?.get || !cache?.put
    || !['maxConcurrent', 'maxQueued', 'maxPieceBytes', 'timeoutMs'].every(k => Number.isSafeInteger(limits?.[k]) && limits[k] > 0)) {
    throw new Error('Explicit acquisition ports and limits required');
  }
  const policy = structuredClone(limits), tasks = new Map(), queue = [], readIdentities = new Set();
  const lifetime = new AbortController();
  let activeWindowStartedAt = null, completedWindowMs = 0;
  const receipt = { transferredBytes: 0, reusedBytes: 0, completedPieces: 0, duplicateReads: 0,
    deduplicatedRequests: 0, backpressureWaits: 0, backpressureWaitMs: 0, failedSources: [], active: 0, suppliers: {} };
  const pump = () => {
    while (!lifetime.signal.aborted && queue.length && receipt.active < policy.maxConcurrent) {
      const task = queue.shift();
      if (receipt.active === 0) activeWindowStartedAt = performance.now();
      receipt.active++;
      run(task).then(task.resolve, task.reject).finally(() => {
        receipt.active--;
        if (receipt.active === 0 && activeWindowStartedAt !== null) {
          completedWindowMs += performance.now() - activeWindowStartedAt;
          activeWindowStartedAt = null;
        }
        tasks.delete(task.piece.identity); pump();
      });
    }
  };
  async function run({ piece }) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(policy.timeoutMs)]);
    const saved = await cache.get(piece.identity);
    if (saved && await verify(piece, saved)) { receipt.reusedBytes += saved.byteLength; return saved; }
    const failures = [];
    for (const source of sources(piece)) {
      signal.throwIfAborted();
      if (await authorize({ sourceId: source.id, piece }) !== true) continue;
      // A source may name the participant that delivered (a custody peer); otherwise its own id.
      let supplier = source.supplier ?? source.id, data;
      try {
        const idleStart = performance.now();
        await foregroundIdle(signal); signal.throwIfAborted();
        const idleMs = performance.now() - idleStart;
        if (idleMs >= 1) { receipt.backpressureWaits++; receipt.backpressureWaitMs += idleMs; }
        if (readIdentities.has(piece.identity)) receipt.duplicateReads++;
        else readIdentities.add(piece.identity);
        data = await source.read(piece, { signal, onSupplier: id => { supplier = id; },
          onBackpressure: waitMs => { if (Number.isFinite(waitMs) && waitMs > 0) { receipt.backpressureWaits++; receipt.backpressureWaitMs += waitMs; } } });
        receipt.transferredBytes += data.byteLength;
        signal.throwIfAborted();
        if (data.byteLength !== piece.size || !await verify(piece, data)) throw new Error('Piece verification failed');
      } catch (error) {
        signal.throwIfAborted(); failures.push(error);
        receipt.failedSources.push({ sourceId: source.id, identity: piece.identity, error: String(error.message) });
        continue;
      }
      // Storing is this host's part: a full or failing cache is not the source's fault, and another source cannot help.
      try { await cache.put(piece.identity, data); } catch (error) { signal.throwIfAborted(); throw error; }
      receipt.completedPieces++; countSupplier(receipt.suppliers, supplier, data.byteLength);
      return data;
    }
    throw new AggregateError(failures, 'No eligible source supplied the verified piece');
  }
  return Object.freeze({
    acquire(piece, { signal } = {}) {
      signal?.throwIfAborted(); lifetime.signal.throwIfAborted();
      if (!/^sha256:[a-f0-9]{64}$/.test(piece?.identity) || !Number.isSafeInteger(piece.size)
        || piece.size < 1 || piece.size > policy.maxPieceBytes) throw new Error('Invalid piece allocation');
      let task = tasks.get(piece.identity);
      if (!task) {
        if (tasks.size >= policy.maxQueued) throw new Error('Acquisition queue is full');
        task = { piece: structuredClone(piece) };
        task.promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
        tasks.set(piece.identity, task); queue.push(task); pump();
      } else if (task.piece.size !== piece.size) throw new Error('Conflicting piece identity');
      else receipt.deduplicatedRequests++;
      // Cancelling one consumer does not discard a shared verified transfer.
      const shared = task.promise;
      if (!signal) return shared.then(bytes => bytes.slice());
      return untilAborted(shared, signal).then(bytes => bytes.slice());
    },
    getReceipt: () => {
      const totalAcquisitionMs = Number((completedWindowMs + (activeWindowStartedAt !== null ? performance.now() - activeWindowStartedAt : 0)).toFixed(3));
      const bytesPerSecond = totalAcquisitionMs > 0 ? Math.round((receipt.transferredBytes * 1000) / totalAcquisitionMs) : 0;
      return structuredClone({ ...receipt, backpressureWaitMs: Number(receipt.backpressureWaitMs.toFixed(3)), totalAcquisitionMs, bytesPerSecond });
    },
    async close() {
      lifetime.abort(new Error('Acquisition closed'));
      for (const task of queue.splice(0)) { task.reject(lifetime.signal.reason); tasks.delete(task.piece.identity); }
      await Promise.allSettled([...tasks.values()].map(task => task.promise));
    },
  });
}
