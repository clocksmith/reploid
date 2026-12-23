import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CONFIG, classifyRequester, classifyRoute, classifySupplier, knownIdentities, localTime, managedProviders, meshHealth, nextAlert, nextUsageAlert,
  parseAsk, parsePeers, parseServedHistory, previewUsage, readEnvFile, rememberSeen, reminderInterval, routePresence, sendAlerts, summarizeUse,
  triageEntries, usageText,
} from '../../scripts/network-check.js';

// Trimmed from `node server/native-node.js peers --json` on the public room, 2026-12-11; Orin's row names the model it serves now.
const row = (fields) => ({ identityVerified: true, role: 'consumer', model: null, serves: null, stage: null, sharesFiles: false,
  reploidVersion: '0.2.11', ...fields });
const roster = {
  schema: 'reploid.peers/v1', capturedAt: '2026-12-11T17:45:15.808Z', summary: { computers: 7, ready: 3 },
  rows: [
    row({ participantId: 'peer:80cfbab80044b93e44a758c1', role: 'provider', model: 'inkling-2-mini-text-bf16-af32', serves: 'whole', state: 'ready', sharesFiles: true }),
    row({ participantId: 'peer:7d9ae32ff457b4c1e6c716e4', role: 'provider', model: CONFIG.routes[1].model, serves: 'whole', state: 'ready', sharesFiles: true, reploidVersion: '0.2.10' }),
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
  it('classifies ok, wrong and slow; a failed ask with no observation is absent, not down', () => {
    assert.equal(classifyRoute({ ask: ok, latencyMs: 5000 }).status, 'ok');
    assert.equal(classifyRoute({ ask: parseAsk({ stdout: '56.\n' }), latencyMs: 5000 }).status, 'ok');
    assert.equal(classifyRoute({ ask: parseAsk({ stdout: '54\n' }), latencyMs: 5000 }).status, 'wrong');
    assert.equal(classifyRoute({ ask: ok, latencyMs: CONFIG.slowMs + 1 }).status, 'slow');
    assert.equal(classifyRoute({ ask: parseAsk({ stderr: 'reploid: No ready provider\n', code: 1 }), latencyMs: 45000 }).status, 'absent');
  });

  // Rows as `peers --json` printed them on 2026-12-11; the table shows busy as "loaded, no free slot".
  const orinRow = fields => row({ participantId: 'peer:7d9ae32ff457b4c1e6c716e4', role: 'provider', model: CONFIG.routes[1].model,
    serves: 'whole', sharesFiles: true, ...fields });
  const splitRow = (stage, fields) => row({ participantId: `peer:d801587a94d835354900cad${stage}`, role: 'provider', model: 'qwen-3-5-2b-q4k-ef16-af32',
    serves: 'stage', stage, state: 'stage-ready', detail: null, freeSlots: 1, ...fields });
  const orin = CONFIG.routes[1];
  const timedOut = parseAsk({ code: -1, timedOut: true });
  const classify = (rows, route) => {
    const peers = parsePeers({ ...roster, rows });
    return classifyRoute({ ask: timedOut, latencyMs: CONFIG.askTimeoutMs, presence: routePresence(peers, route), route });
  };

  it('calls a provider with no free slot busy, not down', () => {
    const verdict = classify([orinRow({ state: 'busy', detail: 'no free slot', freeSlots: 0 })], orin);
    assert.equal(verdict.status, 'busy');
    assert.match(verdict.reason, /ask failed: timed out; peers: provider loaded, no free slot/);
  });

  it('calls a route with no listed provider absent, naming the absent stage of a split', () => {
    assert.equal(classify([], orin).status, 'absent');
    const split1 = classify([splitRow(1)], split);
    assert.equal(split1.status, 'absent');
    assert.match(split1.reason, /stage 0 absent, not observed in this snapshot; stage 1 stage ready, no usable route/);
    assert.equal(classifyRoute({ ask: timedOut, latencyMs: 1, presence: null, route: orin }).status, 'absent');
  });

  it('calls stages ready with no usable route, loading or waiting not-ready', () => {
    const verdict = classify([splitRow(0), splitRow(1)], split);
    assert.equal(verdict.status, 'not-ready');
    assert.match(verdict.reason, /stage 0 stage ready, no usable route; stage 1 stage ready, no usable route/);
    assert.equal(classify([orinRow({ state: 'loading', detail: 'weights 40%' })], orin).status, 'not-ready');
    assert.equal(classify([splitRow(0, { state: 'not-serving', detail: 'waiting' }), splitRow(1, { state: 'ready' })], split).status, 'not-ready');
  });

  it('calls a route down only when peers lists its provider as failed or offline', () => {
    assert.equal(classify([orinRow({ state: 'not-serving', detail: 'failed' })], orin).status, 'down');
    assert.equal(classify([splitRow(0, { state: 'not-serving', detail: 'failed' }), splitRow(1, { state: 'ready' })], split).status, 'down');
    assert.equal(classify([orinRow({ state: 'not-serving', detail: 'failed' }), orinRow({ state: 'busy', detail: 'no free slot', freeSlots: 0 })], orin).status, 'busy');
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

  it('waits for a third consecutive busy run before alerting, then tapers; no recovery for an unalerted busy spell', () => {
    let state, now = Date.parse('2026-12-11T00:00:00Z');
    const step = status => { const next = nextAlert(state, status, now); state = next.state; now += 15 * minute; return next.alert; };
    assert.deepEqual(['busy', 'busy', 'ok'].map(step), [null, null, null]);
    assert.deepEqual(['busy', 'busy', 'busy', 'busy', 'busy'].map(step), [null, null, 'failure', 'reminder', null]);
    assert.equal(state.runs, 5);
    assert.equal(step('ok'), 'recovery');
    // A busy spell after an alerted failure still owes that failure's recovery.
    assert.deepEqual(['down', 'busy', 'ok'].map(step), ['failure', null, 'recovery']);
    assert.deepEqual(['absent', 'not-ready'].map(step), ['failure', 'failure']);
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

  it('keeps an alert that no channel delivered owed for the next run', async () => {
    const stateDir = mkdtempSync(path.join(os.tmpdir(), 'network-check-alerts-'));
    try {
      const record = { checks: { inkling: { status: 'down', reason: 'peers lists its provider as offline' } } };
      const undelivered = { bus: false, notify: false, email: false };
      const first = await sendAlerts(record, stateDir, {}, () => {}, true, async () => undelivered);
      assert.deepEqual(first.map(row => row.kind), ['failure']);
      const retried = await sendAlerts(record, stateDir, {}, () => {}, true, async () => ({ ...undelivered, bus: true }));
      assert.deepEqual(retried.map(row => row.kind), ['failure']);
      const quiet = await sendAlerts(record, stateDir, {}, () => {}, true, async () => ({ ...undelivered, bus: true }));
      assert.deepEqual(quiet, []);
    } finally { rmSync(stateDir, { recursive: true, force: true }); }
  });
});

// Trimmed from `history --served --json` on Orin, 2026-12-11 (metadata only, as the journal reports it).
const served = (requestId, consumer, createdAt, fields = {}) => ({ requestId, provider: 'peer:7d9ae32ff457b4c1e6c716e4', consumer,
  modelId: 'qwen-3-6-35b-a3b-text-source-q40-hq6k-af32', shortModel: '35b', outcome: 'completed', inputTokens: 27, outputTokens: 3,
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
  const own = knownIdentities({ checkPeerId: 'peer:54940057f9bc247e1a4fa0d9' });

  it('parses served history after runtime warnings, without any text fields', () => {
    const history = parseServedHistory(historyOut, CONFIG.usage.providers[1]);
    assert.equal(history.entries.length, 4);
    assert.deepEqual(Object.keys(history.entries[0]).sort(), ['at', 'consumer', 'inputTokens', 'model', 'modelId', 'operation',
      'outcome', 'outputTokens', 'providerHost', 'providerPeer', 'requestId', 'route']);
    assert.equal(history.entries[0].providerHost, 'Orin');
    assert.equal(history.entries[0].route, 'whole');
    assert.equal(history.entries[0].model, '35b');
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

  it('summarizes counts by outcome, tokens and distinct requesters by full id', () => {
    const entries = [
      { requestId: 'a', consumer: 'peer:0123456789abcdef01234567', model: '35b', outcome: 'completed', inputTokens: 27, outputTokens: 3, at: t0 },
      { requestId: 'b', consumer: 'peer:0123456789abcdef99999999', model: '35b', outcome: 'failed', inputTokens: 10, outputTokens: 0, at: t0 + 5000 },
      { requestId: 'c', consumer: null, model: 'inkling', outcome: 'cancelled', inputTokens: 30, outputTokens: 4, at: t0 + 1000 },
    ];
    const summary = summarizeUse(entries, own);
    assert.deepEqual(summary.models, {
      '35b': { requests: 2, completed: 1, failed: 1, cancelled: 0 }, inkling: { requests: 1, completed: 0, failed: 0, cancelled: 1 } });
    assert.equal(summary.inputTokens, 67);
    assert.equal(summary.outputTokens, 7);
    // Two ids sharing a 16-character prefix are two requesters.
    assert.equal(summary.peers, 2);
    assert.deepEqual(summary.requesters, { fleet: 0, monitor: 0, unrecognized: 2, missingRequests: 1 });
    assert.equal(summary.first, new Date(t0).toISOString());
    assert.equal(summary.last, new Date(t0 + 5000).toISOString());
  });

  it('alerts at once after an hour of quiet, then at most one digest an hour', () => {
    const minute = 60_000;
    const use = (at, id = String(at)) => ({ requestId: id, consumer: 'peer:x', model: '35b', outcome: 'completed', inputTokens: 1, outputTokens: 1, at });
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

const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/network-check/${name}`, import.meta.url), 'utf8'));
// IPv4, full IPv6, or compressed IPv6 (clock times such as 12:20:30 have neither eight groups nor "::").
const IP = /\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){7}\b|[0-9a-f]{0,4}::[0-9a-f]{0,4}/i;

describe('network check usage email', () => {
  it('classifies requesters by exact full id: fleet, monitor, unrecognized, missing', () => {
    const peers = parsePeers(roster);
    const managed = managedProviders(parseServedHistory(historyOut, CONFIG.usage.providers[1]).entries);
    assert.deepEqual(managed, [{ id: 'peer:7d9ae32ff457b4c1e6c716e4', host: 'Orin' }]);
    const known = knownIdentities({ checkPeerId: 'peer:54940057f9bc247e1a4fa0d9', peers, suppliers: ['peer:ca76a1ac299f011a635556e7'], managed });
    assert.equal(classifyRequester('peer:dcc7473f3d419b8604fd733d', known).kind, 'fleet');
    assert.equal(classifyRequester('peer:79ae2d0e6577d6f7f153faeb', known).kind, 'monitor');
    assert.equal(classifyRequester('peer:54940057f9bc247e1a4fa0d9', known).kind, 'monitor');
    assert.equal(classifyRequester('peer:7d9ae32ff457b4c1e6c716e4', known).kind, 'fleet'); // provider id from our Orin journal
    // A lineup provider seen only in the public roster is not ours.
    assert.equal(classifyRequester('peer:80cfbab80044b93e44a758c1', known).kind, 'unrecognized');
    assert.equal(classifyRequester('peer:ca76a1ac299f011a635556e7', known).kind, 'fleet'); // supplier identity file
    assert.equal(classifyRequester(null, known).kind, 'missing');
    // Same 16-character prefix as a known identity, different full id: not matched.
    assert.equal(classifyRequester('peer:dcc7473f3d419b8600000000', known).kind, 'unrecognized');
    assert.equal(classifyRequester('peer:dcc7473f', known).kind, 'unrecognized');
    // Connected peers that serve no lineup route are not fleet just for being in the room.
    assert.equal(classifyRequester('peer:fc575b5b02039c2f3cbdeb4c', known).kind, 'unrecognized');
  });

  it('counts requests from an unknown public provider of a lineup model as unrecognized; a pinned identity still filters', () => {
    const data = fixture('usage-first.json');
    const outsider = 'peer:abcdefabcdefabcdefabcdef';
    data.peers.rows.push({ participantId: outsider, identityVerified: true, role: 'provider', model: CONFIG.routes[0].model, serves: 'whole',
      stage: null, state: 'ready', sharesFiles: true, reploidVersion: '0.2.14' });
    const base = data.history.inkling.entries[0];
    data.history.inkling.entries.push({ ...base, requestId: 'r-outsider', consumer: outsider },
      { ...base, requestId: 'r-pinned', consumer: 'peer:dcc7473f3d419b8604fd733d' });
    const { subject, body } = previewUsage(data);
    assert.equal(subject, 'Reploid use: Inkling 2 Mini · 4 completed');
    assert.match(body, /unrecognized requester \[abcdefab\]; observed public provider of Inkling 2 Mini in peers snapshot/);
    assert.match(body, /Distinct requesters by full id: 2 unrecognized/);
    assert.doesNotMatch(body, /dcc7473f/);
  });

  it('renders a short subject with model and outcome', () => {
    assert.equal(previewUsage(fixture('usage-first.json')).subject, 'Reploid use: Inkling 2 Mini · 3 completed');
    assert.equal(previewUsage(fixture('usage-digest.json')).subject, 'Reploid use: Inkling 2 Mini, Qwen 3.6 35B-A3B · 2 completed · 1 failed · 1 cancelled');
    const failed = usageText({ kind: 'first', entries: [{ requestId: 'x', consumer: 'peer:aa', model: 'inkling', modelId: CONFIG.routes[0].model,
      outcome: 'failed', inputTokens: 1, outputTokens: 0, at: t0 }] });
    assert.equal(failed.subject, 'Reploid use: Inkling 2 Mini · 1 failed');
  });

  it('keeps the body to metadata: no prompt, answer, error text, journal path or addresses', () => {
    const data = fixture('usage-digest.json');
    // Plant text fields in the journal rows; none may reach the email.
    for (const report of Object.values(data.history)) {
      for (const entry of report.entries) Object.assign(entry, { prompt: 'SECRET-PROMPT', response: 'SECRET-ANSWER', text: 'SECRET-TEXT',
        error: 'connect ECONNREFUSED 192.168.1.20:7000', remoteAddress: '10.0.0.5' });
      report.journals = ['/mnt/storage/data/reploid/generation-journal.sqlite'];
    }
    const { subject, body } = previewUsage(data);
    for (const text of [subject, body]) {
      assert.doesNotMatch(text, /SECRET|ECONNREFUSED|journal\.sqlite|prompt:|answer:|response:/i);
      assert.doesNotMatch(text, IP);
    }
    // Full ids never appear; display ids lengthen only to keep two different requesters apart.
    assert.doesNotMatch(body, /0123456789abcdef01234567|0123456789abcdef99999999/);
    assert.match(body, /unrecognized requester \[0123456789abcdef0123\]/);
    assert.match(body, /unrecognized requester \[0123456789abcdef9999\]/);
    assert.match(body, /missing \(no requester recorded\)/);
    assert.match(body, /Distinct requesters by full id: 2 unrecognized/);
    assert.match(body, /provider: Jupiter 80cfbab8; route: whole model/);
    assert.match(body, /operation: not recorded by the journal/);
    assert.doesNotMatch(body, /\ba user\b|someone/i);
    // The fleet request (Mars default identity) was triaged out, not mailed.
    assert.match(body, /Qwen 3.6 35B-A3B: 1 request, 1 completed/);
  });

  it('renders the operation when the journal records one', () => {
    const { body } = usageText({ kind: 'first', entries: [{ requestId: 'x', consumer: 'peer:aa', model: 'inkling', outcome: 'completed',
      inputTokens: 1, outputTokens: 1, at: t0, operation: 'chat' }] });
    assert.match(body, /operation: chat/);
  });

  it('says absent when a route is not in the snapshot, offline only when the snapshot says so', () => {
    const digest = previewUsage(fixture('usage-digest.json')).body;
    assert.match(digest, /Qwen 3.6 35B-A3B: offline \(listed as offline\)/);
    assert.match(digest, /Qwen 3\.5 2B split: absent \(not observed in this snapshot\)/);
    const health = meshHealth(parsePeers(roster));
    assert.deepEqual(health.map(h => h.status), ['ready', 'ready', 'not ready']);
    assert.match(health[2].detail, /stage 0 absent, not observed in this snapshot; stage 1 stage-ready/);
    assert.ok(health.every(h => h.status !== 'offline'));
    assert.deepEqual(meshHealth(null).map(h => h.status), ['not observed', 'not observed', 'not observed']);
    assert.match(previewUsage({ ...fixture('usage-first.json'), peers: null }).body, /peers snapshot at unavailable:\n {2}Inkling 2 Mini: not observed/);
  });

  it('renders local time in America/New_York with the zone abbreviation', () => {
    assert.equal(localTime(Date.parse('2026-12-11T17:20:00Z')), '2026-12-11 12:20:00 EST');
    assert.equal(localTime('2026-07-04T16:00:00Z'), '2026-07-04 12:00:00 EDT');
    assert.equal(localTime(null), 'time not recorded');
    const { body } = previewUsage(fixture('usage-first.json'));
    assert.match(body, /Window: 2026-12-11 12:20:00 EST to 2026-12-11 12:22:00 EST\./);
    assert.match(body, /peers snapshot at 2026-12-11 12:45:15 EST:/);
  });
});
