import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CONFIG, classifyRoute, classifySupplier, nextAlert, parseAsk, parsePeers, readEnvFile, reminderInterval, routePresence,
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
const askStderr = 'Sending to peer:9a720808645433e5e67878b2, peer:d801587a94d835354900cadd in reploid-swarm-public. Your prompt: read by this device and the computers that run each stage (peer:9a720808645433e5e67878b2, peer:d801587a94d835354900cadd).\n'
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
