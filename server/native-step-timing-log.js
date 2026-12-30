/** Append-only JSONL sink for split-model step timings (`--step-timing-log`). Diagnostic, off unless the operator names
 * an absolute path. The starting computer writes one `starter` row per completed step; a computer that serves a later
 * stage writes one `stage` row per step it answered. A row holds numbers from fixed fields: this process's own run
 * counter, the step and stage numbers, durations, and the event-loop delay and garbage collection since the previous
 * row. It never holds text, token IDs, prompt sizes, grants, or thread, attempt, peer or address identities.
 * Observers never throw into a step, and a failed or slow disk drops rows instead of holding a step. */
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import { openNativeReadinessLog } from './native-readiness-log.js';

export const STEP_TIMING_SCHEMA = 'reploid.step-timing/v1';
const LOOP_RESOLUTION_MS = 10, MAX_RUNS = 64, MAX_PENDING_ROWS = 4096;
const RECEIVE_KEYS = Object.freeze(['admissionMs', 'payloadArrivalMs', 'readyToExecuteWaitMs', 'receiveToExecuteMs',
  'preServeAuthorizationMs', 'serveMs', 'responseAuthorizationMs', 'responsePreparationMs', 'replyQueueAndEnqueueMs', 'totalMs']);
const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) / 1000 : null;
const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, measured(source?.[key])]));
const measuredFields = source => pick(source, Object.keys(source));

/** Event-loop delay and garbage collection of this process between two reads. */
function watchProcess() {
  const delay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  let since = performance.now(), collections = [];
  const collect = entries => { for (const entry of entries) collections.push(entry.duration); };
  const observer = new PerformanceObserver(list => collect(list.getEntries()));
  observer.observe({ entryTypes: ['gc'] });
  delay.enable();
  return {
    read() {
      collect(observer.takeRecords());
      const now = performance.now(), row = { sinceMs: measured(now - since),
        maxEventLoopDelayMs: delay.count ? measured(delay.max / 1e6) : null,
        gcCount: collections.length, gcMs: measured(collections.reduce((total, value) => total + value, 0)),
        longestGcMs: measured(Math.max(0, ...collections)) };
      since = now; collections = []; delay.reset();
      return row;
    },
    stop() { observer.disconnect(); delay.disable(); }
  };
}

export async function openNativeStepTimingLog({ file, onError = () => {}, now = Date.now, openLog = openNativeReadinessLog, watch = watchProcess }) {
  let reported = false, pending = 0, dropped = 0, closing = null;
  // One report is enough: a full disk would otherwise print a line for every step.
  const report = error => { if (!reported) { reported = true; onError(error); } };
  const log = await openLog({ file, option: '--step-timing-log', onError: report, onSettled: () => { pending--; } });
  const host = watch(), runs = new Map();
  let started = 0;
  // Attempt identities stay in memory, only to number this process's runs.
  const runOf = attemptId => {
    if (!runs.has(attemptId)) {
      if (runs.size >= MAX_RUNS) runs.delete(runs.keys().next().value);
      runs.set(attemptId, ++started);
    }
    return runs.get(attemptId);
  };
  const append = (role, attemptId, fields) => {
    if (closing) return;
    if (pending >= MAX_PENDING_ROWS) { dropped++; report(new Error('Step timing rows dropped: the disk is too slow')); return; }
    const row = { schema: STEP_TIMING_SCHEMA, at: now(), role, run: runOf(attemptId), ...fields, process: host.read(),
      ...(dropped ? { droppedRows: dropped } : {}) };
    pending++; dropped = 0; log.write(row);
  };
  const guarded = record => (...args) => { try { record(...args); } catch (error) { report(error); } };
  return Object.freeze({
    /** The starting computer's view of one completed step, every stage included. */
    onStepTiming: guarded((timing, identity) => append('starter', identity.attemptId, { step: timing.step, totalMs: measured(timing.totalMs),
      stages: timing.stages.map(stage => ({ stage: stage.partitionIndex, elapsedMs: measured(stage.elapsedMs),
        runtime: measuredFields(stage.runtime), ...(stage.transport ? { transport: measuredFields(stage.transport) } : {}) })) })),
    /** This computer's view of one request it answered for a stage it serves. */
    onReceiveTiming: guarded((timing, metadata) => {
      if (metadata.operation !== 'step') return;
      append('stage', metadata.identity.attemptId, { step: metadata.step, stage: metadata.partitionIndex, receive: pick(timing, RECEIVE_KEYS) });
    }),
    /** Stops both observers, waits for accepted rows, then closes the file. */
    close() {
      if (!closing) { host.stop(); closing = log.close().catch(report); }
      return closing;
    }
  });
}
