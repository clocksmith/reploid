import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CONFIG, classifyRoute, classifySupplier, nextAlert, nextUsageAlert, parseAsk, parsePeers, parseServedHistory, readEnvFile,
  rememberSeen, reminderInterval, routePresence, summarizeUse, triageEntries, usageText,
} from '../../scripts/network-check.js';

// Trimmed from `node server/native-node.js peers --json` on the public room, 2026-12-11.
const row = (fields) => ({ identityVerified: true, role: 'consumer', model: null, serves: null, stage: null, sharesFiles: false,
  reploidVersion: '0.2.11', ...fields });
const roster = {
  schema: 'reploid.peers/v1', capturedAt: '2026-12-11T17:45:15.808Z', summary: { computers: 7, ready: 3 },
  rows: [
    row({ participantId: 'peer:80cfbab80044b93e44a758c1', role: 'provider', model: 'inkling-2-mini-text-bf16-af32', serves: 'whole', state: 'ready', sharesFiles: true }),
    row({ participantId: 'peer:7d9ae32ff457b4c1e6c716e4', role: 'provider', model: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', serves: 'whole', state: 'ready', sharesFiles: true, reploidVersion: '0.2.10' }),
    row({ participantId: 'peer:d801587a94d835354900cadd', role: 'provider', model: 'qwen-3-5-2b-q4k-ef16-af32', serves: 'stage', stage: 1, state: 'stage-ready', reploidVersion: '0.2.4' }),
    row({ participantId: null, identityVerified: false, state: 'files-only', sharesFiles: true }),
    row({ participantId: 'peer:ca76a1ac299f011a635556e7', state: 'files-only', sharesFiles: true }),
    row({ participantId: 'peer:fc575b5b02039c2f3cbdeb4c', state: 'connected', reploidVersion: null }),
  ],
};
const askStderr = 'Sending to peer:9a720808645433e5e67878b2, peer:d801587a94d835354900cadd in reploid-swarm-public. Your prompt: read by this computer and the computers that run each stage (peer:9a720808645433e5e67878b2, peer:d801587a94d835354900cadd).\n'
  + 'Native participant identity verification failed b3f22c79 This operation was aborted\n';
const [inkling, , split] = CONFIG.routes;

describe('network check parsing', () => {
  it('summarizes providers, versions and file suppliers', () => {
    const peers = parsePeers(roster);
    assert.equal(peers.providers.length, 3);
    assert.deepEqual(peers.fileSuppliers.map(r => r.id), [null, 'peer:ca76a1ac299f011a635556e7']);
    assert.equal(peers.providers[1].version, '0.2.10');
    assert.throws(() => parsePeers({ schema: 'other' }));
  });

  it('marks a split route not ready while one stage is missing', () => {
    const peers = parsePeers(roster);
    assert.equal(routePresence(peers, inkling).ready, true);
    const presence = routePresence(peers, split);
    assert.equal(presence.ready, false);
    assert.deepEqual(presence.providers.map(p => p.stage), [1]);
  });

  it('reads the answer and every recipient of an ask', () => {
    const ask = parseAsk({ stdout: '56\n', stderr: askStderr, code: 0 });
    assert.equal(ask.answer, '56');
    assert.deepEqual(ask.recipients, ['peer:9a720808645433e5e67878b2', 'peer:d801587a94d835354900cadd']);
    assert.equal(ask.error, null);
    const failed = parseAsk({ stdout: '', stderr: 'reploid: No ready provider for Inkling in room reploid-swarm-public.\n', code: 1 });
    assert.match(failed.error, /No ready provider/);
    assert.equal(parseAsk({ stdout: '', stderr: '', code: -1, timedOut: true }).error, 'timed out');
  });

  it('reads an env file without a shell', () => {
    assert.deepEqual(readEnvFile('/nonexistent/network-check.env'), {});
  });
});

describe('network check classification', () => {
  const ok = parseAsk({ stdout: '56\n', stderr: askStderr });
  it('classifies ok, wrong, slow and down', () => {
    assert.equal(classifyRoute({ ask: ok, latencyMs: 5000 }).status, 'ok');
    assert.equal(classifyRoute({ ask: parseAsk({ stdout: '56.\n' }), latencyMs: 5000 }).status, 'ok');
    assert.equal(classifyRoute({ ask: parseAsk({ stdout: '54\n' }), latencyMs: 5000 }).status, 'wrong');
    assert.equal(classifyRoute({ ask: ok, latencyMs: CONFIG.slowMs + 1 }).status, 'slow');
    assert.equal(classifyRoute({ ask: parseAsk({ stderr: 'reploid: No ready provider\n', code: 1 }), latencyMs: 45000 }).status, 'down');
  });

  it('classifies the Suby file supplier from its own peer ids', () => {
    const peers = parsePeers(roster);
    assert.equal(classifySupplier(peers, ['peer:ca76a1ac299f011a635556e7', 'peer:313f977209bbca7dfc8af138']).status, 'ok');
    assert.equal(classifySupplier(peers, ['peer:313f977209bbca7dfc8af138']).reason, 'absent from peers');
    assert.equal(classifySupplier(peers, ['peer:fc575b5b02039c2f3cbdeb4c']).reason, 'present but not sharing files');
    assert.equal(classifySupplier(peers, []).status, 'down');
  });
});

describe('network check alert backoff', () => {
  const minute = 60_000;
  it('doubles from 15 minutes to 16 hours, then caps at a day', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 20].map(n => reminderInterval(n)), [15, 30, 60, 120, 240, 480, 960, 1440, 1440, 1440]);
  });

  it('alerts on first failure, tapers reminders, and alerts once on recovery', () => {
    let state, now = Date.parse('2026-12-11T00:00:00Z');
    const alerts = [];
    const step = (status) => { const next = nextAlert(state, status, now); state = next.state; alerts.push(next.alert); };
    step('ok');
    for (let i = 0; i < 4 * 24 * 4; i++) { step('down'); now += 15 * minute; } // four days of 15-minute runs
    const sent = alerts.filter(Boolean);
    assert.equal(alerts[0], null);
    assert.equal(sent[0], 'failure');
    assert.ok(sent.slice(1).every(kind => kind === 'reminder'));
    // Reminder offsets from the failure, in minutes: 15, 45, 105, 225, 465, 945, 1905, then each 1440 later.
    assert.equal(sent.length, 1 + 7 + 2);
    step('ok');
    assert.equal(alerts.at(-1), 'recovery');
    step('ok');
    assert.equal(alerts.at(-1), null);
  });

  it('restarts the backoff when the failure class changes', () => {
    const t0 = Date.parse('2026-12-11T00:00:00Z');
    const first = nextAlert(undefined, 'slow', t0);
    const held = nextAlert(first.state, 'slow', t0 + 5 * minute);
    assert.equal(held.alert, null);
    const changed = nextAlert(held.state, 'down', t0 + 10 * minute);
    assert.equal(changed.alert, 'failure');
    assert.equal(changed.state.reminders, 0);
    assert.equal(Date.parse(changed.state.nextAlertAt) - (t0 + 10 * minute), 15 * minute);
  });
});

// Trimmed from `history --served --json` on Orin, 2026-12-11 (metadata only, as the journal reports it).
const served = (requestId, consumer, createdAt, fields = {}) => ({ requestId, provider: 'peer:7d9ae32ff457b4c1e6c716e4', consumer,
  modelId: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', shortModel: 'qwen4', outcome: 'completed', inputTokens: 27, outputTokens: 3,
  timings: { totalMs: 9739 }, finishedAt: createdAt + 9000, createdAt, bodyState: 'retained', ...fields });
const t0 = Date.parse('2026-12-11T17:00:00Z');
const historyOut = '(node:1) ExperimentalWarning: SQLite is an experimental feature\n' + JSON.stringify({
  schema: 'reploid.history/v1', scope: 'served', days: 2, limit: 500, journals: ['/mnt/storage/data/reploid/generation-journal.sqlite'],
  summary: { total: 4 },
  entries: [
    served('r-check', 'peer:54940057f9bc247e1a4fa0d9', t0 + 3000),
    served('r-mars', 'peer:dcc7473f3d419b8604fd733d', t0 + 2000),
    served('r-real', 'peer:0123456789abcdef01234567', t0 + 1000, { outcome: 'failed', inputTokens: 10, outputTokens: 0 }),
    served('r-open', 'peer:0123456789abcdef01234567', t0, { outcome: 'unfinished' }),
  ],
}) + '\n';

describe('network check real use', () => {
  const own = new Set(['peer:54940057f9bc247e1a4fa0d9', ...Object.keys(CONFIG.usage.ownConsumers)]);

  it('parses served history after runtime warnings, without any text fields', () => {
    const history = parseServedHistory(historyOut);
    assert.equal(history.entries.length, 4);
    assert.deepEqual(Object.keys(history.entries[0]).sort(), ['at', 'consumer', 'inputTokens', 'model', 'outcome', 'outputTokens', 'requestId']);
    assert.equal(history.entries[0].model, 'qwen4');
    assert.equal(history.truncated, false);
    assert.throws(() => parseServedHistory('reploid: Unknown option\n'));
    assert.throws(() => parseServedHistory('{"schema":"other"}'));
  });

  it('excludes our check and Mars, skips unfinished and already seen requests', () => {
    const { entries } = parseServedHistory(historyOut);
    const first = triageEntries(entries, {}, own);
    assert.deepEqual(first.fresh.map(e => e.requestId), ['r-check', 'r-mars', 'r-real']);
    assert.deepEqual(first.own.map(e => e.requestId), ['r-check', 'r-mars']);
    assert.deepEqual(first.real.map(e => e.requestId), ['r-real']);
    const seen = rememberSeen({}, first.fresh, t0 + 60_000, 2);
    assert.equal(triageEntries(entries, seen, own).fresh.length, 0);
    // Once finished, the open request counts exactly once.
    const finished = entries.map(e => (e.requestId === 'r-open' ? { ...e, outcome: 'completed' } : e));
    assert.deepEqual(triageEntries(finished, seen, own).real.map(e => e.requestId), ['r-open']);
    assert.deepEqual(Object.keys(rememberSeen({ old: t0 - 3 * 86_400_000, ...seen }, [], t0, 2)).sort(), ['r-check', 'r-mars', 'r-real']);
  });

  it('summarizes counts, tokens and short peer ids only', () => {
    const entries = [
      { requestId: 'a', consumer: 'peer:0123456789abcdef01234567', model: 'qwen4', outcome: 'completed', inputTokens: 27, outputTokens: 3, at: t0 },
      { requestId: 'b', consumer: 'peer:0123456789abcdef01234567', model: 'qwen4', outcome: 'failed', inputTokens: 10, outputTokens: 0, at: t0 + 5000 },
      { requestId: 'c', consumer: 'peer:fedcba9876543210fedcba98', model: 'inkling', outcome: 'completed', inputTokens: 30, outputTokens: 4, at: t0 + 1000 },
    ];
    const summary = summarizeUse(entries);
    assert.deepEqual(summary.models, { qwen4: { requests: 2, completed: 1, failed: 1 }, inkling: { requests: 1, completed: 1, failed: 0 } });
    assert.equal(summary.inputTokens, 67);
    assert.equal(summary.outputTokens, 7);
    assert.equal(summary.peers, 2);
    assert.deepEqual(summary.peerIds, ['012345', 'fedcba']);
    assert.equal(summary.first, new Date(t0).toISOString());
    assert.equal(summary.last, new Date(t0 + 5000).toISOString());
    const text = usageText('first', summary);
    assert.match(text.subject, /first in over an hour/);
    assert.doesNotMatch(text.body, /0123456789abcdef/);
  });

  it('alerts at once after an hour of quiet, then at most one digest an hour', () => {
    const minute = 60_000;
    const use = (at, id = String(at)) => ({ requestId: id, consumer: 'peer:x', model: 'qwen4', outcome: 'completed', inputTokens: 1, outputTokens: 1, at });
    let state;
    const step = (now, entries) => { const next = nextUsageAlert(state, entries, now); state = next.state; return next; };
    assert.equal(step(t0, []).alert, null);
    const first = step(t0 + 15 * minute, [use(t0 + 10 * minute)]);
    assert.equal(first.alert, 'first');
    assert.equal(first.entries.length, 1);
    // Use continues every 15 minutes: held until an hour after the first alert, then one digest.
    assert.equal(step(t0 + 30 * minute, [use(t0 + 25 * minute)]).alert, null);
    assert.equal(step(t0 + 45 * minute, [use(t0 + 40 * minute), use(t0 + 41 * minute)]).alert, null);
    assert.equal(step(t0 + 60 * minute, []).alert, null);
    const digest = step(t0 + 75 * minute, [use(t0 + 70 * minute)]);
    assert.equal(digest.alert, 'digest');
    assert.equal(digest.entries.length, 4);
    // A pending tail flushes an hour later even when use stopped.
    assert.equal(step(t0 + 90 * minute, [use(t0 + 85 * minute)]).alert, null);
    const flush = step(t0 + 135 * minute, []);
    assert.equal(flush.alert, 'digest');
    assert.equal(flush.entries.length, 1);
    assert.equal(step(t0 + 200 * minute, []).alert, null);
    // An hour or more after the last use, the next use is a new first alert.
    const again = step(t0 + 215 * minute, [use(t0 + 210 * minute)]);
    assert.equal(again.alert, 'first');
  });
});
