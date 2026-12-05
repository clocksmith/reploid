// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openNativeGenerationJournal } from '../../server/native-generation-journal.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';
const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const fixture = options => createRecoveryMesh(cleanup, options);

it('binds retained context selection to the verified requester and rejects impersonation', async () => {
  const owners = [];
  const f = await fixture({ execute: async (_messages, _update, controls) => {
    owners.push([controls.contextOwner, controls.contextId]);
    return { model: 'model', modelIdentity: 'sha256:' + 'a'.repeat(64), adapterIdentities: [], content: 'answer',
      completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 1, generatedTokenCount: 1, stopReason: 'eos-token' } };
  } });
  await f.requesterMesh.generate(f.messages, null, { modelId: 'model', modelIdentity: 'sha256:' + 'a'.repeat(64),
    privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }),
    requestContext: { contextId: 'thread-a' } });
  expect(owners).toEqual([[f.identities[0].peerId, 'thread-a']]);
  await f.replay({ requestId: 'forged-consumer', consumer: 'someone-else' });
  expect(owners).toHaveLength(1);
  expect(f.wire).toContainEqual(expect.objectContaining({ type: 'reploid:generation-error',
    payload: expect.objectContaining({ error: expect.stringContaining('Verified requester identity required') }) }));
});

it('recovers a lost completion after provider restart, verifies it, and never executes the replay', async () => {
  const f = await fixture(); f.drop(); const controller = new AbortController();
  const running = f.run(controller.signal); const rejected = expect(running).rejects.toThrow('disconnected');
  await vi.waitFor(() => expect(f.wire.some(item => item.type === 'reploid:generation-result')).toBe(true));
  controller.abort(Error('disconnected')); await rejected;
  await f.restartProvider();
  const recovered = await f.recover();
  expect(recovered).toMatchObject({ status: 'completed', response: { content: 'actual answer', executionReceipt: { version: 2, inputTokens: 7, outputTokens: 3 } } });
  expect(recovered.response.operationRoles).toMatchObject({ operation: 'inference', provider: { participantId: recovered.response.executionReceipt.provider } });
  await f.replay(); expect(f.executions).toBe(1); expect(f.errors).toEqual([]);
  await f.replay({ recoverable: false }); expect(f.executions).toBe(1);
  f.tamper(); await expect(f.recover()).rejects.toThrow('Unverified recovered completion');
});
it('takes no delivery record, execution receipt or roles from the provider, on a live answer or a recovered one', async () => {
  const forged = { delivery: { protocol: 2, forged: true }, executionReceipt: { forged: true }, operationRoles: { forged: true } };
  const forge = (type, payload) => {
    if (type === 'reploid:generation-result') Object.assign(payload.response, structuredClone(forged));
    if (type === 'reploid:generation-recovery' && payload.outcome?.payload?.response) Object.assign(payload.outcome.payload.response, structuredClone(forged));
  };
  const f = await fixture({ intercept: forge });
  const live = await f.run();
  expect(live.executionReceipt).toMatchObject({ version: 2, outputTokens: 3 });
  const seen = [], recovered = await f.requesterMesh.recoverGeneration(f.reference, f.messages, undefined, { acceptResult: result => { seen.push(result); return true; } });
  expect(recovered.status).toBe('completed');
  for (const response of [live, recovered.response]) {
    expect(response.delivery?.forged).toBeUndefined();
    expect(response.executionReceipt.forged).toBeUndefined();
    expect(response.operationRoles).toMatchObject({ operation: 'inference' });
  }
  // This requester measured nothing for a recovered answer, so it carries no delivery record at all.
  expect(recovered.response).not.toHaveProperty('delivery');
  // Nor does the caller's own check see the provider's versions.
  for (const key of Object.keys(forged)) expect(seen[0]).not.toHaveProperty(key);
  expect(f.errors).toEqual([]);
});

it('bounds retained result bodies while keeping durable admission fences and immutable terminal outcomes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'journal-retention-'));
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'journal.sqlite');
  let journal = await openNativeGenerationJournal({ file, maxResults: 1, maxResultBytes: 256 });
  cleanup.push(() => journal.close());
  const a = { provider: 'provider', consumer: 'consumer', requestId: 'a' }, b = { ...a, requestId: 'b' };
  expect(await journal.claim(a)).toBe(true); await journal.finish(a, { content: 'first' });
  expect(await journal.claim(b)).toBe(true); await journal.finish(b, { content: 'second' });
  journal.close(); journal = await openNativeGenerationJournal({ file, maxResults: 1, maxResultBytes: 256 });
  expect((await journal.get(a)).outcome).toBeNull(); expect(await journal.claim(a)).toBe(false);
  await expect(journal.finish(a, { content: 'changed' })).rejects.toThrow('already finished');
  expect((await journal.get(b)).outcome).toEqual({ content: 'second' });
  const c = { ...a, requestId: 'c' }; await journal.claim(c);
  await expect(journal.finish(c, { content: 'x'.repeat(300) })).rejects.toThrow('byte limit');
  expect((await journal.get(c)).outcome).toBeNull();
});
it('does not acknowledge cancellation before the executor drains and cleanup confirms settlement', async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); let confirmed = 0;
  const f = await fixture({ execute: async (_messages, _update, controls) => { entered.resolve(); await release.promise; controls.signal.throwIfAborted(); },
    settle: async () => { confirmed++; return true; } });
  const controller = new AbortController(), running = f.run(controller.signal);
  const rejected = expect(running).rejects.toThrow('cancel'); await entered.promise; controller.abort(Error('cancel')); await rejected;
  expect(await f.recover()).toEqual({ status: 'unresolved' }); expect(confirmed).toBe(0);
  release.resolve();
  await vi.waitFor(() => expect(f.wire.some(item => item.payload.terminal)).toBe(true));
  await f.restartProvider();
  expect(await f.recover()).toMatchObject({ status: 'cancelled', terminal: { cleanup: 'settled', usage: null } });
  expect(f.executions).toBe(1);
});
it('retains uncertainty when the owning host cannot confirm cleanup', async () => {
  const f = await fixture({ execute: async () => { throw Error('runtime and cleanup failed'); }, settle: async () => { throw Error('still draining'); } });
  await expect(f.run()).rejects.toThrow('runtime and cleanup failed');
  await f.restartProvider(); expect(await f.recover()).toEqual({ status: 'unresolved' });
  await f.replay(); expect(f.executions).toBe(1);
});

it('keeps the next requester out until a timed-out active executor drains and settles once', async () => {
  const entered = Promise.withResolvers(), aborted = Promise.withResolvers(), release = Promise.withResolvers();
  const terminal = vi.fn(), cleanupConfirmed = vi.fn(() => true);
  const f = await fixture({
    meshConfig: i => ({ generationTimeoutMs: i === 0 ? 1000 : 5000, maxInboundJobs: 1 }),
    onGenerationTerminal: terminal, settle: cleanupConfirmed,
    execute: async (_messages, _update, { signal }) => {
      if (f.executions === 1) {
        signal.addEventListener('abort', () => aborted.resolve(), { once: true });
        entered.resolve();
        await release.promise;
        signal.throwIfAborted();
      }
      return f.response;
    }
  });
  try {
    const expired = expect(f.run()).rejects.toThrow('Timed out waiting for remote host slot response');
    await entered.promise;
    const first = structuredClone(f.reference);
    await expired;
    await aborted.promise;
    const second = f.run();
    // A round trip to the same provider is possible while the original executor still holds its slot.
    expect(await f.requesterMesh.recoverGeneration(first, f.messages)).toEqual({ status: 'unresolved' });
    expect(f.executions).toBe(1);
    expect(terminal).not.toHaveBeenCalled();
    release.resolve();
    await second;
    expect(f.executions).toBe(2);
    expect(cleanupConfirmed).toHaveBeenCalledOnce();
    expect(terminal).toHaveBeenCalledOnce();
    expect(await f.requesterMesh.recoverGeneration(first, f.messages)).toMatchObject({
      status: 'cancelled', terminal: { cleanup: 'settled', usage: null }
    });
    expect(f.wire.filter(row => row.type === 'reploid:receipt')).toHaveLength(1);
  } finally { release.resolve(); }
});

it('scrubs expired answer bodies on an idle host while preventing duplicate execution and preserving timings', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'journal-idle-expiry-'));
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'generation-journal.sqlite');
  const journal = await openNativeGenerationJournal({ file, maxResults: 32, maxResultBytes: 65536, resultTtlMs: 300 });
  cleanup.push(() => journal.close());
  const modelId = 'qwen-3-8-flash-next-177b-text-source-q40-hq80-af32';
  const f = await fixture({
    modelId,
    ports: i => (i ? { generationJournal: journal } : {}),
    result: {
      model: modelId,
      modelIdentity: 'sha256:' + 'a'.repeat(64),
      adapterIdentities: [],
      content: 'SECRET_IDLE_ANSWER_BODY',
      timing: { prefillMs: 2430, decodeMs: 109, firstTokenMs: 2440 },
      completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 12, generatedTokenCount: 2, stopReason: 'eos-token' },
    },
  });
  // Before expiry, an interrupted request can recover its full answer.
  f.drop();
  const controller = new AbortController();
  const running = f.run(controller.signal);
  const rejected = expect(running).rejects.toThrow('disconnected');
  await vi.waitFor(() => expect(f.wire.some(item => item.type === 'reploid:generation-result')).toBe(true));
  controller.abort(Error('disconnected'));
  await rejected;

  const beforeExpiry = await f.recover();
  expect(beforeExpiry).toMatchObject({ status: 'completed', response: { content: 'SECRET_IDLE_ANSWER_BODY' } });

  // Wait idle past resultTtlMs without calling journal.get() or finish(); sweep timer scrubs SQLite on disk.
  await new Promise(resolve => setTimeout(resolve, 420));
  const { DatabaseSync } = await import('node:sqlite');
  const ro = new DatabaseSync(file, { readOnly: true });
  try {
    const row = ro.prepare('SELECT outcome, outcome_expires_at, metadata, finished FROM generation').get();
    expect(row.finished).toBe(1);
    expect(row.outcome).toBeNull();
    expect(row.outcome_expires_at).toBeNull();
    expect(row.metadata).not.toContain('SECRET_IDLE_ANSWER_BODY');
  } finally { ro.close(); }

  expect(await f.recover()).toEqual({ status: 'unresolved' });
  await f.replay();
  expect(f.executions).toBe(1);

  const { readServedHistory, historyText } = await import('../../server/native-node-history.js');
  const report = await readServedHistory({ journals: [file] });
  expect(report.entries[0]).toMatchObject({
    bodyState: 'pruned',
    timings: { prefillMs: 2430, decodeMs: 109, firstTokenMs: 2440 },
    outputTokens: 2,
  });
  const text = historyText(report);
  expect(text).toContain('2.43 s');
  expect(text).toContain('109 ms');
  expect(text).not.toContain('SECRET_IDLE_ANSWER_BODY');
  expect(JSON.stringify(report)).not.toContain('SECRET_IDLE_ANSWER_BODY');
});

it('expires unacknowledged recovery bodies by time cap and metadata by history TTL while keeping admission fences', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'journal-ttl-'));
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'journal.sqlite');
  let clock = 1_700_000_000_000;
  const journal = await openNativeGenerationJournal({
    file, maxResults: 32, maxResultBytes: 4096, resultTtlMs: 5000, historyTtlMs: 20_000, now: () => clock,
  });
  cleanup.push(() => journal.close());
  const binding = { provider: 'prov-1', consumer: 'cons-1', requestId: 'req-ttl' };
  expect(await journal.claim(binding)).toBe(true);
  await journal.finish(binding, {
    type: 'reploid:generation-result',
    payload: {
      response: {
        model: 'flash', content: 'sensitive output text',
        timing: { prefillMs: 2430, decodeMs: 109, firstTokenMs: 2440 },
        completion: { promptTokenCount: 10, generatedTokenCount: 2, stopReason: 'eos-token' },
      },
      receipt: { receiptId: 'rcpt-1', version: 2, status: 'completed', timestamp: clock, providerSignature: 'sig-123' },
    },
  });
  expect((await journal.get(binding)).outcome).not.toBeNull();

  clock += 5000;
  expect((await journal.get(binding)).outcome).toBeNull();
  expect(await journal.claim(binding)).toBe(false);

  const { DatabaseSync } = await import('node:sqlite');
  clock += 15_000;
  expect((await journal.get(binding)).outcome).toBeNull();
  expect(await journal.claim(binding)).toBe(false);
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    const row = raw.prepare('SELECT metadata, outcome, finished FROM generation').get();
    expect(row.finished).toBe(1);
    expect(row.outcome).toBeNull();
    expect(row.metadata).toBeNull();
  } finally { raw.close(); }
});

it('migrates a pre-migration legacy SQLite database, backfills timings metadata, and prunes expired legacy bodies', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'journal-legacy-'));
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'generation-journal.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const legacyDb = new DatabaseSync(file);
  const oldTs = 1_700_000_000_000;
  legacyDb.exec('CREATE TABLE generation (id TEXT PRIMARY KEY, binding TEXT NOT NULL, outcome TEXT, finished INTEGER NOT NULL DEFAULT 0)');
  const binding = { provider: 'prov-1', consumer: 'cons-1', requestId: 'req-legacy' };
  const outcome = {
    type: 'reploid:generation-result',
    payload: {
      response: {
        model: 'flash-peer-effective-q8-v2', content: 'legacy answer text',
        timing: { prefillMs: 2430, decodeMs: 109, firstTokenMs: 2435 },
        completion: { promptTokenCount: 15, generatedTokenCount: 2, stopReason: 'eos-token' },
      },
      receipt: { receiptId: 'rcpt-legacy', version: 2, status: 'completed', timestamp: oldTs, providerSignature: 'sig-legacy' },
    },
  };
  legacyDb.prepare('INSERT INTO generation (id, binding, outcome, finished) VALUES (?, ?, ?, 1)')
    .run(JSON.stringify([binding.provider, binding.consumer, binding.requestId]), JSON.stringify(binding), JSON.stringify(outcome));
  legacyDb.close();

  const journal = await openNativeGenerationJournal({
    file, maxResults: 32, maxResultBytes: 65536, resultTtlMs: 5000, historyTtlMs: 100_000, now: () => oldTs + 10_000,
  });
  cleanup.push(() => journal.close());
  expect((await journal.get(binding)).outcome).toBeNull();

  const inspect = new DatabaseSync(file, { readOnly: true });
  try {
    const row = inspect.prepare('SELECT metadata, outcome, finished_at FROM generation').get();
    expect(row.outcome).toBeNull();
    expect(row.finished_at).toBe(oldTs);
    const meta = JSON.parse(row.metadata);
    expect(meta.timings).toMatchObject({ prefillMs: 2430, decodeMs: 109, firstTokenMs: 2435 });
    expect(meta.outputTokens).toBe(2);
    expect(row.metadata).not.toContain('legacy answer text');
  } finally { inspect.close(); }
});
