// @vitest-environment node
import { expect, it } from 'vitest';
import { summarizeNativePartitionState } from '../../server/native-participant.js';
import { createServingWatch, summarizeNativeNetwork } from '../../server/native-participant-state.js';

it('logs live connections and the totals of each file offer, never every piece', () => {
  const files = Array.from({ length: 1024 }, (_, i) => ({ hashAlgorithm: 'sha256', hash: String(i).padStart(64, '0'), sizeBytes: 10 }));
  const offer = { kind: 'weight-supply', connectionId: 'one', readiness: 'ready', scope: { modelIdentities: ['sha256:m'], files } };
  const network = { peerCount: 1, connections: [{ id: 'one', phase: 'connected' }, { id: 'gone', phase: 'disconnected' }, { id: 'lost', phase: 'failed' }] };
  const line = summarizeNativeNetwork(network, { sharing: true, offers: [offer] });
  expect(line).toEqual({ peerCount: 1, connections: [{ id: 'one', phase: 'connected' }], endedConnections: 2, files: { sharing: true, offers: [
    { kind: 'weight-supply', connectionId: 'one', readiness: 'ready', modelIdentities: ['sha256:m'], fileCount: 1024, sizeBytes: 10240 }] } });
  expect(summarizeNativeNetwork(network, null).files).toBeNull();
});

it('ends the host once when a model that was answering fails, and not while it loads, stops or never served', () => {
  const failures = [], watch = createServingWatch(error => failures.push(error.message));
  const state = (phase, error = null) => ({ mode: 'whole-model', phase, error });
  for (const phase of ['idle', 'loading']) watch(state(phase));
  watch(state('failed', 'never loaded'));
  watch({ mode: 'partition', phase: 'ready' }); watch({ mode: 'partition', phase: 'failed' });
  expect(failures).toEqual([]);
  for (const phase of ['ready', 'executing', 'stopping', 'idle']) watch(state(phase));
  expect(failures).toEqual([]);
  watch(state('failed', 'GPU memory budget exceeded')); watch(state('failed', 'again'));
  expect(failures).toEqual(['The model stopped answering: GPU memory budget exceeded']);
});

it('bounds routine CLI status without visiting Capsule/source bodies or losing settlement state', () => {
  const receipt = { openingMode: 'signed-capsule', memory: { allocatedBytes: 120, maxBytes: 140 },
    preparation: { openMs: 10, acquisitionAndMaterializationMs: 8 } };
  Object.defineProperty(receipt, 'capsuleVerification', { enumerable: true, get() { throw Error('whole Capsule visited'); } });
  Object.defineProperty(receipt, 'sourceAcquisition', { enumerable: true, get() { throw Error('source body visited'); } });
  const state = { phase: 'failed', error: 'queue failed', offering: true, modelId: 'model', unsettledOwners: 1,
    progress: { stage: 'loading', message: 'piece verified', loaded: 2, total: 4 },
    placement: ['local', 'remote'], descriptor: { modelIdentity: 'sha256:model', planId: 'sha256:plan', index: 1,
      ready: true, residentWeightBytes: 42, generationDigest: 'sha256:generation', canonicalGenerationId: null },
    reservations: { active: 1, availableSlots: 0, closed: true, records: [
      { identity: { attemptId: 'a', privateInput: 'must not log' }, phase: 'settling', failure: 'queue failed', settledAt: null } ] },
    attempts: [{ attemptId: 'a', status: 'cancelled', text: 'private generated text' }], acquisition: receipt };
  const log = summarizeNativePartitionState(state);
  expect(log).toMatchObject({ event: 'partition-state', phase: 'failed', error: 'queue failed', unsettledOwners: 1,
    placement: ['local', 'remote'], descriptor: { modelIdentity: 'sha256:model', index: 1, residentWeightBytes: 42 },
    reservations: { active: 1, availableSlots: 0, closed: true, count: 1,
      records: [{ attemptId: 'a', phase: 'settling', failure: 'queue failed', settledAt: null }] } });
  expect(log.acquisition).toEqual({ openingMode: 'signed-capsule', memory: { allocatedBytes: 120, maxBytes: 140 },
    preparation: { openMs: 10, acquisitionAndMaterializationMs: 8 } });
  expect(JSON.stringify(log)).not.toMatch(/capsuleVerification|sourceAcquisition|privateInput|private generated/);
  expect(state.reservations.records[0].identity.privateInput).toBe('must not log');
});

it('has bounded strings and collections and explicitly reports omitted records', () => {
  const huge = 'x'.repeat(100_000);
  const row = { identity: { attemptId: huge }, phase: huge, failure: huge };
  const log = summarizeNativePartitionState({ phase: huge, error: huge, modelId: huge, placement: Array(1000).fill(huge),
    progress: { message: huge }, descriptor: { modelIdentity: huge, planId: huge },
    reservations: { records: Array(1000).fill(row) }, attempts: Array(1000).fill({ attemptId: huge, status: huge }) });
  expect(log.reservations.count).toBe(1000); expect(log.reservations.omitted).toBe(984);
  expect(log.attempts.count).toBe(1000); expect(log.attempts.omitted).toBe(984);
  expect(log.error.endsWith('…')).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(log))).toBeLessThan(50_000);
});

it('logs GPU pipeline preparation progress, including outstanding compilation, while a stage is loading', () => {
  const log = summarizeNativePartitionState({ phase: 'stopping', offering: false, unsettledOwners: 0,
    progress: { stage: 'preparing', status: 'cancelling', prepared: 3, total: 22, key: 'attention_paired.wgsl#main',
      elapsedMs: 812.5, startedAt: 1760000000000, maxDurationMs: 1200000, outstanding: true,
      message: 'Stopping after the current GPU pipeline finishes compiling' } });
  expect(log.progress).toEqual({ stage: 'preparing', status: 'cancelling', prepared: 3, total: 22, key: 'attention_paired.wgsl#main',
    elapsedMs: 812.5, startedAt: 1760000000000, maxDurationMs: 1200000, outstanding: true,
    message: 'Stopping after the current GPU pipeline finishes compiling' });
});

it('stamps each status line with its observation time in ISO 8601 UTC', () => {
  expect(summarizeNativePartitionState({ phase: 'ready' }, { at: Date.UTC(2026, 9, 15, 22, 0, 1, 250) }).at).toBe('2026-10-15T22:00:01.250Z');
  expect(Date.parse(summarizeNativePartitionState({ phase: 'ready' }).at)).toBeGreaterThan(0);
});

it('keeps unknown cleanup state unknown and safely summarizes idle status', () => {
  const log = summarizeNativePartitionState({ phase: 'idle', offering: false, unsettledOwners: 0 });
  expect(log).toMatchObject({ phase: 'idle', offering: false, unsettledOwners: 0, descriptor: null, acquisition: null, reservations: null });
  expect(log.routes).toEqual({ count: 0, omitted: 0, records: [] });
  expect(log.attempts).toEqual({ count: 0, omitted: 0, records: [] });
});

it('reports discovered split and whole-model routes so connect-only logs show ready routes', () => {
  const log = summarizeNativePartitionState({
    phase: 'idle',
    offering: false,
    unsettledOwners: 0,
    models: [
      {
        id: 'qwen-3-8-27b-text-q4k-ef16-af32',
        identity: 'sha256:model',
        availability: 'ready',
        placement: 'ordered-layer-partition',
        partition: {
          schema: 'reploid.partition-selection/v2',
          planId: 'sha256:plan',
          route: { stages: [{ participantId: 'peer:a' }, { participantId: 'peer:b' }] },
        },
      },
      {
        id: 'qwen-3-5-2b-q4k-ef16-af32',
        identity: 'sha256:whole',
        availability: 'ready',
        placement: 'whole-model',
        providerIds: ['peer:c'],
      },
    ],
  });
  expect(log.routes).toEqual({
    count: 2,
    omitted: 0,
    records: [
      { id: 'qwen-3-8-27b-text-q4k-ef16-af32', identity: 'sha256:model', availability: 'ready', placement: 'ordered-layer-partition', planId: 'sha256:plan', stages: ['peer:a', 'peer:b'] },
      { id: 'qwen-3-5-2b-q4k-ef16-af32', identity: 'sha256:whole', availability: 'ready', placement: 'whole-model', planId: null, stages: ['peer:c'] },
    ],
  });
});
