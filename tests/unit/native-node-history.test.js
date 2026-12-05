// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nativeCommand, shortNames } from '../../server/native-node-commands.js';
import { openNativeGenerationJournal } from '../../server/native-generation-journal.js';
import { HISTORY_SCHEMA, historyText, readServedHistory, resolveServedJournalPaths } from '../../server/native-node-history.js';

const cleanup = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

async function makeTempDir(prefix = 'reploid-history-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanup.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeOutcome({ model, content, prefillMs, decodeMs, firstTokenMs, promptTokens, outputTokens, timestamp, signature }) {
  return {
    type: 'reploid:generation-result',
    payload: {
      response: {
        model,
        modelIdentity: 'sha256:' + 'a'.repeat(64),
        content,
        timing: { prefillMs, decodeMs, firstTokenMs },
        completion: {
          schema: 'doppler.generation-completion/v1',
          promptTokenCount: promptTokens,
          generatedTokenCount: outputTokens,
          stopReason: 'eos-token',
        },
      },
      receipt: {
        version: 2,
        receiptId: `rcpt-${signature}`,
        status: 'completed',
        timestamp,
        providerSignature: signature,
      },
    },
  };
}

describe('reploid history --served', () => {
  it('parses CLI options and validates --served and bounded integer flags', () => {
    expect(nativeCommand(['history', '--served'])).toEqual({
      history: {
        served: true, limit: 20, days: 30, model: null, json: false, journal: null, state: null, identityFile: null,
      },
    });
    expect(nativeCommand(['history', '--served', '--model', 'flash', '--limit', '5', '--days', '7', '--json']).history)
      .toMatchObject({ model: 'qwen-3-8-flash-next-177b-text-source-q40-hq80-af32', limit: 5, days: 7, json: true });
    expect(() => nativeCommand(['history'])).toThrow(/--served/);
    expect(() => nativeCommand(['history', '--served', '--limit', '0'])).toThrow(/--limit/);
    expect(() => nativeCommand(['history', '--served', '--days', '99999'])).toThrow(/--days/);
    expect(() => nativeCommand(['history', '--served', '--journal', '/a.sqlite', '--state', '/dir'])).toThrow(/only one/);
    expect(nativeCommand(['help', 'history']).text).toContain('history --served');
  });

  it('reads migrated and pre-migration legacy SQLite journals without leaking answer or prompt text', async () => {
    const dir = await makeTempDir();
    const migratedFile = path.join(dir, 'generation-journal.sqlite');
    const legacyFile = path.join(dir, 'generation.sqlite');
    const nowMs = 1_796_316_840_000;

    let clock = nowMs - 2 * 24 * 60 * 60 * 1000;
    const journal = await openNativeGenerationJournal({ file: migratedFile, maxResults: 1, maxResultBytes: 65536, now: () => clock });
    cleanup.push(() => journal.close());

    clock = nowMs - 40 * 24 * 60 * 60 * 1000;
    const oldBinding = { provider: 'prov-main', consumer: 'cons-old', requestId: 'req-too-old' };
    await journal.claim(oldBinding);
    await journal.finish(oldBinding, makeOutcome({
      model: 'qwen-3-5-0-8b-q4k-ef16-af32-vf16', content: 'OLD_BODY', prefillMs: 100, decodeMs: 20,
      firstTokenMs: 105, promptTokens: 5, outputTokens: 1, timestamp: clock, signature: 'sig-old',
    }));

    clock = nowMs - 2 * 24 * 60 * 60 * 1000;
    const b1 = { provider: 'prov-main', consumer: 'cons-alpha', requestId: 'req-flash-new' };
    await journal.claim(b1);
    await journal.finish(b1, makeOutcome({
      model: 'qwen-3-8-flash-next-177b-text-source-q40-hq80-af32',
      content: 'TOP_SECRET_ANSWER_BODY_SHOULD_NEVER_PRINT',
      prefillMs: 2430, decodeMs: 109, firstTokenMs: 2440, promptTokens: 42, outputTokens: 2,
      timestamp: clock, signature: 'sig-1',
    }));
    clock = nowMs - 60_000;
    const b2 = { provider: 'prov-main', consumer: 'cons-gamma', requestId: 'req-small-newer' };
    await journal.claim(b2);
    await journal.finish(b2, makeOutcome({
      model: 'qwen-3-5-0-8b-q4k-ef16-af32-vf16',
      content: 'NEWER_BODY_KEEPING_MAXRESULTS_1',
      prefillMs: 50, decodeMs: 10, firstTokenMs: 52, promptTokens: 8, outputTokens: 2,
      timestamp: clock, signature: 'sig-2',
    }));
    journal.close();

    // Seed a pre-migration legacy DB (4 columns only) matching Jupiter's un-migrated schema.
    const legacyDb = new DatabaseSync(legacyFile);
    legacyDb.exec('CREATE TABLE generation (id TEXT PRIMARY KEY, binding TEXT NOT NULL, outcome TEXT, finished INTEGER NOT NULL DEFAULT 0)');
    const bLegacy = { provider: 'prov-main', consumer: 'cons-beta', requestId: 'req-legacy-flash' };
    const legacyTs = nowMs - 60 * 60 * 1000;
    legacyDb.prepare('INSERT INTO generation (id, binding, outcome, finished) VALUES (?, ?, ?, 1)').run(
      JSON.stringify([bLegacy.provider, bLegacy.consumer, bLegacy.requestId]),
      JSON.stringify(bLegacy),
      JSON.stringify(makeOutcome({
        model: 'flash-peer-effective-q8-v2',
        content: 'LEGACY_SECRET_BODY_DO_NOT_EXPDSE',
        prefillMs: 2430, decodeMs: 109, firstTokenMs: 2435, promptTokens: 18, outputTokens: 2,
        timestamp: legacyTs, signature: 'sig-legacy',
      }))
    );
    legacyDb.close();

    const resolved = resolveServedJournalPaths({ home: os.homedir(), state: dir });
    expect(resolved.journals).toEqual([migratedFile, legacyFile]);

    const report = await readServedHistory({ journals: resolved.journals, searchDir: resolved.searchDir, now: nowMs, shortNames });
    expect(report.schema).toBe(HISTORY_SCHEMA);
    expect(report.summary).toMatchObject({ total: 3, completed: 3, failed: 0, cancelled: 0, lastCompletedAt: nowMs - 60_000 });
    expect(report.entries.map(e => e.requestId)).toEqual(['req-small-newer', 'req-legacy-flash', 'req-flash-new']);
    expect(report.entries[0]).toMatchObject({ shortModel: '0.8b', bodyState: 'retained' });
    expect(report.entries[1]).toMatchObject({
      modelId: 'flash-peer-effective-q8-v2',
      outputTokens: 2,
      timings: { prefillMs: 2430, decodeMs: 109, firstTokenMs: 2435 },
      bodyState: 'retained',
    });
    expect(report.entries[2]).toMatchObject({ shortModel: 'flash', bodyState: 'pruned' });

    const serialized = JSON.stringify(report);
    const formatted = historyText(report);
    expect(serialized).not.toContain('TOP_SECRET_ANSWER_BODY_SHOULD_NEVER_PRINT');
    expect(serialized).not.toContain('LEGACY_SECRET_BODY_DO_NOT_EXPDSE');
    expect(formatted).not.toContain('TOP_SECRET_ANSWER_BODY_SHOULD_NEVER_PRINT');
    expect(formatted).not.toContain('LEGACY_SECRET_BODY_DO_NOT_EXPDSE');
    expect(formatted).toContain('2.43 s');
    expect(formatted).toContain('109 ms');

    const flashOnly = await readServedHistory({ journals: resolved.journals, model: 'flash', now: nowMs, shortNames });
    expect(flashOnly.entries.map(e => e.requestId)).toEqual(['req-flash-new']);
    const legacyOnly = await readServedHistory({ journals: resolved.journals, model: 'flash-peer-effective-q8-v2', now: nowMs, shortNames });
    expect(legacyOnly.entries.map(e => e.requestId)).toEqual(['req-legacy-flash']);
  });

  it('handles empty or missing journals cleanly and supports CLI subprocess execution', async () => {
    const dir = await makeTempDir();
    const empty = resolveServedJournalPaths({ home: os.homedir(), state: dir });
    expect(empty.journals).toEqual([]);
    const emptyReport = await readServedHistory({ journals: empty.journals, searchDir: empty.searchDir });
    expect(historyText(emptyReport)).toContain('No served generation journal found');
    expect(() => resolveServedJournalPaths({ home: os.homedir(), journal: path.join(dir, 'missing.sqlite') })).toThrow(/not found/);

    const file = path.join(dir, 'generation-journal.sqlite');
    const nowMs = Date.now();
    const journal = await openNativeGenerationJournal({ file, maxResults: 10, maxResultBytes: 65536, now: () => nowMs });
    cleanup.push(() => journal.close());
    const binding = { provider: 'p1', consumer: 'c1', requestId: 'req-cli' };
    await journal.claim(binding);
    await journal.finish(binding, makeOutcome({
      model: 'qwen-3-5-0-8b-q4k-ef16-af32-vf16', content: 'PRIVATE_CLI_ANSWER', prefillMs: 120, decodeMs: 45,
      firstTokenMs: 130, promptTokens: 9, outputTokens: 3, timestamp: nowMs, signature: 'sig-cli',
    }));
    journal.close();

    const stdout = execFileSync(process.execPath, ['server/native-node.js', 'history', '--served', '--journal', file, '--json'], { encoding: 'utf8' });
    const parsed = JSON.parse(stdout);
    expect(parsed.schema).toBe(HISTORY_SCHEMA);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].timings).toMatchObject({ prefillMs: 120, decodeMs: 45 });
    expect(stdout).not.toContain('PRIVATE_CLI_ANSWER');
  });
});
