#!/usr/bin/env node
/**
 * Live network check for the public replo.id room. One run: `peers --json`, then one fixed prompt per inference
 * route through `ask`. Appends one JSON line per run and alerts on a route's first failure, recovery and tapered
 * reminders while a failure continues. Also reads each whole-model provider's served journal over read-only SSH and
 * alerts when someone other than our own machines used it (metadata only). Alerts only: it never restarts anything.
 *
 *   node scripts/network-check.js [--state-dir DIR] [--env FILE] [--no-alert] [--test-alert]
 *   node scripts/network-check.js --preview-usage FIXTURE.json   (renders the usage email to stdout; sends nothing)
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every tunable in one place. Measured from Mars 2026-12-11: Inkling 5 s, split 10-55 s. Qwen 3.6 4 s on 2026-12-22. */
export const CONFIG = {
  prompt: 'What is 7 multiplied by 8? Reply with only the number.',
  expected: '56',
  slowMs: 90_000,
  askTimeoutMs: 180_000,
  peersWaitMs: 15_000,
  peersTimeoutMs: 45_000,
  routes: [
    { id: 'inkling', label: 'Inkling 2 Mini', model: 'inkling-2-mini-text-bf16-af32', route: null, host: 'Jupiter' },
    { id: '35b', label: 'Qwen 3.6 35B-A3B', model: 'qwen-3-6-35b-a3b-text-source-q40-hq6k-af32', route: null, host: 'Orin' },
    { id: 'split-2b', label: 'Qwen 3.5 2B split', model: 'qwen-3-5-2b-q4k-ef16-af32', route: 'split', host: 'Bee stage 0 + Orin stage 1', stages: [0, 1] },
  ],
  // Suby's storage-only suppliers: their peer ids come from these identity files.
  supplierIdentityGlobDir: path.join(os.homedir(), '.local/share/reploid/weight-supply'),
  supplierCheckId: 'suby-files',
  // Reminder backoff while one failure continues: 15m doubling to 16h, then once a day.
  reminderMinutes: [15, 30, 60, 120, 240, 480, 960],
  reminderCapMinutes: 1440,
  // Consecutive runs a status must persist before its first alert (default 1). A busy provider is serving someone else.
  alertAfterRuns: { busy: 3 },
  busCli: path.join(os.homedir(), 'deco/ouroboros/deco/packages/agent-bus/cli.js'),
  busLane: 'reploid-network',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  usage: {
    // Whole-model providers with a served journal. Split stages keep none, so split use (Bee + Orin) is not visible here.
    providers: [
      { id: 'inkling', host: 'Jupiter', ssh: '128', unit: 'reploid-inkling-jupiter', route: 'whole' },
      { id: '35b', host: 'Orin', ssh: 'orin', unit: 'reploid-qwen35b-orin', route: 'whole' },
    ],
    // Known requester identities, matched by full peer id. kind: fleet (our machines) or monitor (checks and tests).
    // At run time only identities from trusted managed configuration are added: the check's own identity (monitor), Suby's
    // supplier identity files and the provider ids in our managed hosts' served journals, read over SSH (fleet). Presence in
    // the public peers roster is never proof of ownership: it is displayed, never used to filter. Anyone else is an unrecognized requester; a journal row without one is missing.
    knownIdentities: {
      'peer:dcc7473f3d419b8604fd733d': { kind: 'fleet', label: 'Mars default identity' },
      'peer:79ae2d0e6577d6f7f153faeb': { kind: 'monitor', label: 'Mars trial run of this check' },
    },
    timeZone: 'America/New_York',
    listLimit: 25,
    days: 2,
    quietMinutes: 60,
    digestMinutes: 60,
    sshTimeoutMs: 90_000,
  },
};

// ---------- parsing ----------

/** Summarizes a reploid.peers/v1 object: providers per model/stage, versions, states, file suppliers. */
export function parsePeers(roster) {
  if (!roster || roster.schema !== 'reploid.peers/v1' || !Array.isArray(roster.rows)) throw Error('not a reploid.peers/v1 object');
  const rows = roster.rows.map(row => ({
    id: row.participantId ?? null, model: row.model ?? null, serves: row.serves ?? null, stage: row.stage ?? null,
    state: row.state, detail: row.detail ?? null, freeSlots: row.freeSlots ?? null, sharesFiles: row.sharesFiles === true, version: row.reploidVersion ?? null,
  }));
  return {
    capturedAt: roster.capturedAt ?? null, computers: roster.summary?.computers ?? rows.length, ready: roster.summary?.ready ?? null,
    providers: rows.filter(row => row.model),
    fileSuppliers: rows.filter(row => row.sharesFiles && !row.model),
    rows,
  };
}

const isReady = state => state === 'ready' || state === 'stage-ready';

/** What peers says about one route: the providers it lists and whether every needed part is ready. */
export function routePresence(peers, route) {
  const rows = peers.providers.filter(row => row.model === route.model && (route.route === 'split' ? row.serves === 'stage' : row.serves === 'whole'));
  const ready = route.route === 'split'
    ? route.stages.every(stage => rows.some(row => row.stage === stage && isReady(row.state)))
    : rows.some(row => isReady(row.state));
  return { ready, providers: rows.map(row => ({ id: row.id, stage: row.stage, state: row.state, detail: row.detail ?? null,
    freeSlots: row.freeSlots ?? null, version: row.version })) };
}

const PART_RANK = ['absent', 'down', 'not-ready', 'busy', 'ready'];
const isFailed = p => p.state === 'offline' || p.state === 'failed' || (p.state === 'not-serving' && ['failed', 'offline'].includes(p.detail));
const isBusy = p => p.state === 'busy' || p.freeSlots === 0;
const stateText = p => p.state === 'busy' ? `loaded, ${p.detail ?? 'no free slot'}` : p.state === 'stage-ready' ? 'stage ready, no usable route'
  : p.detail ? `${p.state} (${p.detail})` : p.state;

/**
 * What the peers snapshot says about why a route may not answer: absent (nothing listed), down (listed as failed/offline
 * only), busy (listed but no free slot), not-ready (listed, waiting/loading/no usable route) or ready. Split: per stage.
 */
export function observeRoute(presence, route) {
  if (!presence) return { status: 'absent', reason: 'no peers snapshot this run' };
  const parts = (route.route === 'split' ? route.stages : [null]).map(stage => {
    const rows = presence.providers.filter(p => stage === null || p.stage === stage);
    const name = stage === null ? 'provider' : `stage ${stage}`;
    if (!rows.length) return { status: 'absent', text: `${name} absent, not observed in this snapshot` };
    const text = `${name} ${[...new Set(rows.map(stateText))].join('/')}`;
    if (rows.some(p => p.state === 'ready' && p.freeSlots !== 0)) return { status: 'ready', text };
    if (rows.some(isBusy)) return { status: 'busy', text };
    if (rows.every(isFailed)) return { status: 'down', text };
    return { status: 'not-ready', text };
  });
  const status = PART_RANK.find(rank => parts.some(part => part.status === rank));
  return { status, reason: parts.map(part => part.text).join('; ') };
}

/** Parses one `ask` run: answer on stdout, recipients on the "Sending to ..." line of stderr. */
export function parseAsk({ stdout = '', stderr = '', code = 0, timedOut = false }) {
  const sending = stderr.split('\n').find(line => line.startsWith('Sending to '));
  const recipients = sending ? [...sending.slice('Sending to '.length).split(' in ')[0].matchAll(/peer:[0-9a-f]+/g)].map(m => m[0]) : [];
  let failure = null;
  if (timedOut) failure = 'timed out';
  else if (code !== 0) failure = (stderr.split('\n').find(line => line.startsWith('reploid: ')) ?? `exit ${code}`).trim();
  return { answer: stdout.trim() || null, recipients, error: failure };
}

const normalize = text => String(text ?? '').trim().replace(/[.\s]+$/, '');

/**
 * ok | wrong (bad answer) | slow (over CONFIG.slowMs), or when the ask fails, what the same run's peers snapshot observed:
 * absent | busy | not-ready | down (down only when peers lists the provider as failed/offline).
 */
export function classifyRoute({ ask, latencyMs, presence, route = null, config = CONFIG }) {
  if (ask.error || !ask.answer) {
    const failure = ask.error ?? 'no answer';
    const seen = route ? observeRoute(presence, route) : { status: 'absent', reason: 'no route observation' };
    // Listed as ready yet the ask failed: observed, not accepting this request.
    if (seen.status === 'ready') return { status: 'not-ready', reason: `ask failed: ${failure}; peers: ${seen.reason}` };
    return { status: seen.status, reason: `ask failed: ${failure}; peers: ${seen.reason}` };
  }
  if (normalize(ask.answer) !== config.expected) return { status: 'wrong', reason: `answered ${JSON.stringify(ask.answer.slice(0, 80))}` };
  if (latencyMs > config.slowMs) return { status: 'slow', reason: `${Math.round(latencyMs / 1000)} s > ${config.slowMs / 1000} s` };
  return { status: 'ok', reason: null };
}

/** Suby as a storage-only file supplier: ok when at least one of its supplier ids shares files and serves no model. */
export function classifySupplier(peers, supplierIds) {
  const seen = peers.rows.filter(row => row.id && supplierIds.includes(row.id));
  const sharing = seen.filter(row => row.sharesFiles && !row.model);
  let reason = null;
  if (!supplierIds.length) reason = 'no supplier identity files';
  else if (!sharing.length) reason = seen.length ? 'present but not sharing files' : 'absent from peers';
  return { status: reason ? 'down' : 'ok', reason, suppliers: seen.map(row => ({ id: row.id, state: row.state, sharesFiles: row.sharesFiles, version: row.version })),
    missing: supplierIds.filter(id => !seen.some(row => row.id === id)) };
}

// ---------- alert state ----------

/** Minutes to the reminder after `sent` reminders (0 = after the first alert). */
export function reminderInterval(sent, config = CONFIG) {
  return sent < config.reminderMinutes.length ? config.reminderMinutes[sent] : config.reminderCapMinutes;
}

/**
 * One check's alert decision. state: { status, firstFailedAt, runs, lastAlertedAt, reminders, nextAlertAt } or undefined.
 * A status in config.alertAfterRuns alerts only on its Nth consecutive run, then tapers like any other.
 * Returns the next state and the alert to send (null, 'failure', 'reminder' or 'recovery').
 */
export function nextAlert(previous, status, now, config = CONFIG) {
  const at = new Date(now).toISOString();
  const failing = status !== 'ok';
  const wasFailing = previous && previous.status !== 'ok';
  // A recovery is owed only once a failure alert went out (a busy run that never reached its alert threshold owes none).
  const owed = wasFailing && Boolean(previous.lastAlertedAt || previous.recoveryOwed);
  if (!failing) return { state: { status: 'ok', since: wasFailing ? at : previous?.since ?? at }, alert: owed ? 'recovery' : null };
  const after = config.alertAfterRuns?.[status] ?? 1;
  const runs = wasFailing && previous.status === status ? (previous.runs ?? 1) + 1 : 1;
  if (runs < after) {
    return { state: { status, firstFailedAt: runs === 1 ? at : previous.firstFailedAt, runs, lastAlertedAt: null, nextAlertAt: null,
      ...(owed ? { recoveryOwed: true } : {}) }, alert: null };
  }
  if (runs === after) {
    return { state: { status, firstFailedAt: runs === 1 ? at : previous.firstFailedAt, runs, lastAlertedAt: at, reminders: 0,
      nextAlertAt: new Date(now + reminderInterval(0, config) * 60_000).toISOString() }, alert: 'failure' };
  }
  if (now < Date.parse(previous.nextAlertAt)) return { state: { ...previous, runs }, alert: null };
  const reminders = previous.reminders + 1;
  return { state: { ...previous, runs, lastAlertedAt: at, reminders, nextAlertAt: new Date(now + reminderInterval(reminders, config) * 60_000).toISOString() },
    alert: 'reminder' };
}

// ---------- real use ----------

/**
 * Entries of one `history --served --json` run (warnings may precede the JSON line). Keeps metadata only: never the
 * prompt, answer, error text or journal path. `provider` names the config provider whose journal this is.
 */
export function parseServedHistory(stdout, provider = null) {
  const line = String(stdout).split('\n').find(text => text.startsWith('{'));
  if (!line) throw Error('no history JSON');
  const report = JSON.parse(line);
  if (report.schema !== 'reploid.history/v1' || !Array.isArray(report.entries)) throw Error('not a reploid.history/v1 object');
  const entries = report.entries.filter(entry => entry.requestId).map(entry => ({
    requestId: entry.requestId, consumer: entry.consumer ?? null, model: entry.shortModel || entry.modelId || 'unknown',
    modelId: entry.modelId ?? null, outcome: entry.outcome, inputTokens: entry.inputTokens ?? 0, outputTokens: entry.outputTokens ?? 0,
    at: entry.createdAt ?? entry.finishedAt ?? null, providerPeer: entry.provider ?? null,
    providerHost: provider?.host ?? null, route: provider?.route ?? 'whole', operation: entry.operation ?? null,
  }));
  return { entries, truncated: (report.summary?.total ?? 0) > report.entries.length, journals: report.journals ?? [] };
}

/**
 * Every known requester by full peer id, from pinned config and trusted managed sources only: the check's own identity,
 * Suby's supplier identity files, and `managed` provider ids ({ id, host }) read from our hosts' served journals.
 * The public peers roster is deliberately not an input. Returns Map(fullId -> { kind: 'fleet' | 'monitor', label }).
 */
export function knownIdentities({ checkPeerId, suppliers, managed, config = CONFIG } = {}) {
  const known = new Map(Object.entries(config.usage.knownIdentities));
  const add = (id, kind, label) => { if (id && !known.has(id)) known.set(id, { kind, label }); };
  add(checkPeerId, 'monitor', 'this network check');
  for (const id of suppliers ?? []) add(id, 'fleet', 'Suby file supplier');
  for (const item of managed ?? []) add(item.id, 'fleet', `${item.host} provider identity`);
  return known;
}

/** fleet | monitor | unrecognized | missing, by exact full peer id (never a prefix). */
export function classifyRequester(consumer, known) {
  if (!consumer) return { kind: 'missing', label: null };
  const match = known.get(consumer);
  return match ? { kind: match.kind, label: match.label } : { kind: 'unrecognized', label: null };
}

const isOwnKind = kind => kind === 'fleet' || kind === 'monitor';

/** Splits finished entries not seen before into ours (fleet or monitor) and real ones. `seen` maps requestId to entry time. */
export function triageEntries(entries, seen, known) {
  const fresh = entries.filter(entry => entry.outcome !== 'unfinished' && !Object.hasOwn(seen, entry.requestId));
  const own = fresh.filter(entry => isOwnKind(classifyRequester(entry.consumer, known).kind));
  return { fresh, own, real: fresh.filter(entry => !isOwnKind(classifyRequester(entry.consumer, known).kind)) };
}

/** Remembers fresh entries and drops ids older than the read window. */
export function rememberSeen(seen, fresh, now, days) {
  const cutoff = now - days * 86_400_000;
  const next = Object.fromEntries(Object.entries(seen).filter(([, at]) => at === null || at >= cutoff));
  for (const entry of fresh) next[entry.requestId] = entry.at ?? now;
  return next;
}

/** Managed provider ids: the distinct `provider` of entries read from our own hosts' served journals. */
export function managedProviders(entries) {
  const seen = new Map();
  for (const entry of entries) if (entry.providerPeer && entry.providerHost) seen.set(entry.providerPeer, entry.providerHost);
  return [...seen].map(([id, host]) => ({ id, host }));
}

/** Display only: never used to match or count. */
export const shortPeer = (id, length = 8) => (id ? id.replace(/^peer:/, '').slice(0, length) : 'none');

/** Display ids for one email: 8 characters, longer where two different full ids would otherwise look the same. */
export function displayIds(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const shown = new Map();
  for (const id of unique) {
    let length = 8;
    while (unique.some(other => other !== id && shortPeer(other, length) === shortPeer(id, length)) && length < id.length) length += 4;
    shown.set(id, shortPeer(id, length));
  }
  return shown;
}

const outcomeKind = outcome => (outcome === 'completed' || outcome === 'cancelled' ? outcome : 'failed');

/** Counts per model and outcome, tokens, distinct requesters by full id per class, first and last time. Never text. */
export function summarizeUse(entries, known = new Map()) {
  const models = {}, requesters = { fleet: new Set(), monitor: new Set(), unrecognized: new Set(), missing: 0 };
  let inputTokens = 0, outputTokens = 0, first = null, last = null;
  for (const entry of entries) {
    const row = models[entry.model] ??= { requests: 0, completed: 0, failed: 0, cancelled: 0 };
    row.requests += 1;
    row[outcomeKind(entry.outcome)] += 1;
    inputTokens += entry.inputTokens || 0;
    outputTokens += entry.outputTokens || 0;
    if (entry.at !== null) { first = first === null ? entry.at : Math.min(first, entry.at); last = last === null ? entry.at : Math.max(last, entry.at); }
    const { kind } = classifyRequester(entry.consumer, known);
    if (kind === 'missing') requesters.missing += 1; else requesters[kind].add(entry.consumer);
  }
  const distinct = new Set(entries.map(entry => entry.consumer).filter(Boolean));
  return { requests: entries.length, models, inputTokens, outputTokens, peers: distinct.size,
    requesters: { fleet: requesters.fleet.size, monitor: requesters.monitor.size, unrecognized: requesters.unrecognized.size, missingRequests: requesters.missing },
    first: first === null ? null : new Date(first).toISOString(), last: last === null ? null : new Date(last).toISOString() };
}

/**
 * Pacing for real use. state: { lastRealAt, lastAlertAt, pending }. Emails at once on the first real use after
 * quietMinutes without any; while use continues, at most one digest per digestMinutes. Returns the alert and its entries.
 */
export function nextUsageAlert(previous, realEntries, now, config = CONFIG.usage) {
  const state = { lastRealAt: null, lastAlertAt: null, pending: [], ...previous };
  const sorted = [...realEntries].sort((a, b) => (a.at ?? now) - (b.at ?? now));
  let alert = null, entries = [];
  if (sorted.length) {
    const firstAt = sorted[0].at ?? now;
    const quiet = state.lastRealAt === null || firstAt - state.lastRealAt >= config.quietMinutes * 60_000;
    if (quiet) {
      // Anything still pending from the earlier burst rides along with the new first-use alert.
      alert = 'first'; entries = [...state.pending, ...sorted]; state.pending = []; state.lastAlertAt = now;
    } else state.pending = [...state.pending, ...sorted];
    state.lastRealAt = Math.max(state.lastRealAt ?? 0, ...sorted.map(entry => entry.at ?? now));
  }
  if (!alert && state.pending.length && (state.lastAlertAt === null || now - state.lastAlertAt >= config.digestMinutes * 60_000)) {
    alert = 'digest'; entries = state.pending; state.pending = []; state.lastAlertAt = now;
  }
  state.pending = state.pending.slice(-5000);
  return { state, alert, entries };
}

/** "2026-12-11 12:00:05 EST" in the configured zone, abbreviation included. */
export function localTime(at, timeZone = CONFIG.usage.timeZone) {
  const ms = typeof at === 'string' ? Date.parse(at) : at;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'time not recorded';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
    .formatToParts(new Date(ms)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${parts.timeZoneName}`;
}

function routeLabel(model, config = CONFIG) {
  const route = config.routes.find(item => item.model === model || item.id === model);
  return route?.label ?? model ?? 'unknown model';
}

const entryLabel = (entry, config) => routeLabel(entry.modelId && config.routes.some(r => r.model === entry.modelId) ? entry.modelId : entry.model, config);

const REQUESTER_TEXT = {
  fleet: label => `known fleet (${label})`,
  monitor: label => `known monitor/test (${label})`,
  unrecognized: () => 'unrecognized requester',
  missing: () => 'missing (no requester recorded)',
};

/**
 * Readiness of every lineup route in one peers snapshot. A route with no listed provider is absent (not observed in
 * this snapshot); offline only when the snapshot itself says a listed provider is offline.
 */
export function meshHealth(peers, config = CONFIG) {
  return config.routes.map(route => {
    if (!peers) return { id: route.id, label: route.label, status: 'not observed', detail: 'no peers snapshot this run' };
    const presence = routePresence(peers, route);
    const states = presence.providers.map(p => p.state);
    if (!presence.providers.length) return { id: route.id, label: route.label, status: 'absent', detail: 'not observed in this snapshot' };
    if (presence.ready) return { id: route.id, label: route.label, status: 'ready', detail: null };
    if (states.length && states.every(state => state === 'offline')) return { id: route.id, label: route.label, status: 'offline', detail: 'listed as offline' };
    const detail = route.route === 'split'
      ? route.stages.map(stage => {
        const listed = presence.providers.filter(p => p.stage === stage).map(p => p.state);
        return `stage ${stage} ${listed.length ? [...new Set(listed)].join('/') : 'absent, not observed in this snapshot'}`;
      }).join('; ')
      : `listed as ${[...new Set(states)].join(', ')}`;
    return { id: route.id, label: route.label, status: 'not ready', detail };
  });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function usageSubject(entries, summary, config) {
  const totals = { completed: 0, failed: 0, cancelled: 0 };
  for (const row of Object.values(summary.models)) for (const key of Object.keys(totals)) totals[key] += row[key];
  const models = [...new Set(entries.map(entry => entryLabel(entry, config)))];
  const outcomes = Object.entries(totals).filter(([, n]) => n).map(([key, n]) => `${n} ${key}`);
  return `Reploid use: ${models.join(', ') || 'no model'} · ${outcomes.join(' · ') || '0 requests'}`;
}

/** A displayed fact about an unmatched requester, never a filter: is it in this run's public roster? */
function rosterNote(consumer, peers, config) {
  const row = peers?.rows.find(item => item.id === consumer);
  if (!row) return '';
  return row.model ? `; observed public provider of ${routeLabel(row.model, config)} in peers snapshot` : '; observed in peers snapshot';
}

function requestLine(entry, known, ids, peers, config) {
  const who = classifyRequester(entry.consumer, known);
  const provider = [entry.providerHost, ids.get(entry.providerPeer)].filter(Boolean).join(' ') || 'unknown provider';
  const requester = REQUESTER_TEXT[who.kind](who.label) + (entry.consumer ? ` [${ids.get(entry.consumer)}]` : '')
    + (who.kind === 'unrecognized' ? rosterNote(entry.consumer, peers, config) : '');
  return [`  ${localTime(entry.at, config.usage.timeZone)}  ${entryLabel(entry, config)}  ${entry.outcome}`,
    `    requester: ${requester}`,
    `    provider: ${provider}; route: ${entry.route === 'split' ? 'split stage' : 'whole model'}; tokens ${entry.inputTokens} in / ${entry.outputTokens} out`,
    `    operation: ${entry.operation ?? 'not recorded by the journal'}`].join('\n');
}

function countLines(entries, summary, config) {
  const perModel = Object.entries(summary.models).map(([model, row]) => {
    const label = entryLabel(entries.find(entry => entry.model === model) ?? { model }, config);
    return `  ${label}: ${plural(row.requests, 'request')}, ${row.completed} completed, ${row.failed} failed, ${row.cancelled} cancelled`;
  });
  const r = summary.requesters;
  const missing = r.missingRequests ? `; ${plural(r.missingRequests, 'request')} with no requester recorded` : '';
  return [...perModel, `  Tokens: ${summary.inputTokens} in, ${summary.outputTokens} out.`,
    `  Distinct requesters by full id: ${r.unrecognized} unrecognized, ${r.fleet} known fleet, ${r.monitor} known monitor/test${missing}.`];
}

function healthLines(peers, config) {
  const at = peers?.capturedAt ? localTime(peers.capturedAt, config.usage.timeZone) : 'unavailable';
  return [`Mesh readiness, peers snapshot at ${at}:`,
    ...meshHealth(peers, config).map(item => `  ${item.label}: ${item.status}${item.detail ? ` (${item.detail})` : ''}`)];
}

/**
 * The usage email: subject with model and outcome, body of metadata only (no prompt or answer text, no addresses).
 * entries: parsed served entries; peers: this run's parsePeers snapshot or null.
 */
export function usageText({ kind, entries, peers = null, known = new Map(), unreadable = [], config = CONFIG }) {
  const summary = summarizeUse(entries, known);
  const tz = config.usage.timeZone;
  const sorted = [...entries].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const shown = sorted.slice(-config.usage.listLimit);
  const ids = displayIds(entries.flatMap(entry => [entry.consumer, entry.providerPeer]));
  const body = [
    kind === 'first' ? 'First use in over an hour.' : 'Digest of use since the last email.',
    `Window: ${localTime(summary.first, tz)} to ${localTime(summary.last, tz)}.`,
    '', 'Counts:', ...countLines(entries, summary, config),
    '', `Requests${sorted.length > shown.length ? ` (last ${shown.length} of ${sorted.length})` : ''}:`,
    ...shown.map(entry => requestLine(entry, known, ids, peers, config)),
    '', ...healthLines(peers, config),
    unreadable.length ? `\nNot read this run: ${unreadable.join(', ')}.` : null,
    '', 'Metadata only from the providers\' served journals: no prompt or response text. Ids are shortened for display; matching uses full ids. '
      + 'Split route use is not journaled.',
  ].filter(line => line !== null).join('\n');
  return { subject: usageSubject(entries, summary, config), body, summary };
}

// ---------- delivery ----------

/** Reads KEY=VALUE lines (optionally quoted); missing file gives {}. */
export function readEnvFile(file) {
  if (!file || !existsSync(file)) return {};
  const env = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

/** Minimal SMTP submission: STARTTLS then AUTH LOGIN, one recipient, plain text. */
export async function sendSmtp({ host, port, user, password, from, to, subject, body, timeoutMs = 30_000 }) {
  let socket = net.connect({ host, port });
  let buffer = '', waiter = null;
  const onData = chunk => { buffer += chunk; waiter?.(); };
  const attach = s => { s.setEncoding('utf8'); s.on('data', onData); s.setTimeout(timeoutMs, () => s.destroy(Error('SMTP timeout'))); };
  const failed = new Promise((_, reject) => { socket.on('error', reject); });
  attach(socket);
  const reply = () => Promise.race([failed, new Promise((resolve, reject) => {
    const check = () => {
      const lines = buffer.split('\r\n');
      const end = lines.findIndex(line => /^\d{3} /.test(line));
      if (end < 0) return;
      waiter = null;
      buffer = lines.slice(end + 1).join('\r\n');
      resolve({ code: Number(lines[end].slice(0, 3)), text: lines.slice(0, end + 1).join('\n') });
    };
    waiter = check; check();
    socket.once('close', () => reject(Error('SMTP connection closed')));
  })]);
  const expect = async (line, code) => {
    if (line !== null) socket.write(line + '\r\n');
    const response = await reply();
    if (response.code !== code) throw Error(`SMTP ${line?.split(' ')[0] ?? 'greeting'}: ${response.text.replace(/\s+/g, ' ').slice(0, 200)}`);
    return response;
  };
  try {
    await expect(null, 220);
    await expect('EHLO reploid-network-check', 250);
    await expect('STARTTLS', 220);
    socket.removeListener('data', onData);
    socket = tls.connect({ socket, servername: host });
    attach(socket);
    socket.on('error', () => {});
    await new Promise((resolve, reject) => { socket.once('secureConnect', resolve); socket.once('error', reject); });
    await expect('EHLO reploid-network-check', 250);
    await expect('AUTH LOGIN', 334);
    await expect(Buffer.from(user).toString('base64'), 334);
    await expect(Buffer.from(password).toString('base64'), 235);
    await expect(`MAIL FROM:<${from}>`, 250);
    await expect(`RCPT TO:<${to}>`, 250);
    await expect('DATA', 354);
    const message = [`From: Reploid network check <${from}>`, `To: <${to}>`, `Subject: ${subject.replace(/[\r\n]+/g, ' ')}`,
      `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', ...body.split(/\r?\n/)]
      .map(line => line.startsWith('.') ? '.' + line : line).join('\r\n');
    await expect(message + '\r\n.', 250);
    socket.write('QUIT\r\n');
  } finally { socket.end(); }
}

function run(command, args, { timeoutMs, cwd, input } = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: true });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = timeoutMs && setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group already exited */ } }, timeoutMs);
    child.on('close', code => { clearTimeout(timer); resolve({ stdout, stderr, code: code ?? -1, timedOut }); });
    child.on('error', error => { clearTimeout(timer); resolve({ stdout, stderr: String(error), code: -1, timedOut }); });
  });
}

const execQuiet = (file, args) => new Promise(resolve => execFile(file, args, { timeout: 30_000 }, (error, stdout) => resolve({ ok: !error, stdout, error })));

/** Delivers one alert: bus lane always, notify-send when present, email when ALERT_EMAIL_TO and SMTP credentials are set. */
export async function deliver({ subject, body }, env, log, config = CONFIG) {
  const outcome = { bus: false, notify: false, email: false };
  if (existsSync(config.busCli)) {
    const sent = await execQuiet(process.execPath, [config.busCli, 'send', '--to', config.busLane, '--subject', subject, '--body', body]);
    outcome.bus = sent.ok;
    if (!sent.ok) log(`bus send failed: ${sent.error?.message}`);
  } else log(`bus CLI not found at ${config.busCli}`);
  const notify = '/usr/bin/notify-send';
  if (existsSync(notify)) outcome.notify = (await execQuiet(notify, ['Reploid network check', subject])).ok;
  const to = env.ALERT_EMAIL_TO, user = env.ALERT_SMTP_USER || to, password = env.ALERT_SMTP_PASSWORD;
  if (!to || !password) log('email not configured (needs ALERT_EMAIL_TO and ALERT_SMTP_PASSWORD)');
  else {
    try {
      await sendSmtp({ host: env.ALERT_SMTP_HOST || config.smtpHost, port: Number(env.ALERT_SMTP_PORT || config.smtpPort),
        user, password, from: user, to, subject, body });
      outcome.email = true;
    } catch (error) { log(`email failed: ${error.message}`); }
  }
  return outcome;
}

// ---------- run ----------

function supplierIds(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(name => {
    try { return [JSON.parse(readFileSync(path.join(dir, name, 'identity.json'), 'utf8')).peerId]; } catch { return []; }
  }).filter(Boolean);
}

async function observePeers(identityArgs, config) {
  const result = await run(process.execPath, ['server/native-node.js', 'peers', '--json', '--wait-ms', String(config.peersWaitMs), ...identityArgs],
    { cwd: REPO, timeoutMs: config.peersTimeoutMs });
  const line = result.stdout.split('\n').find(text => text.startsWith('{'));
  if (!line) throw Error(result.timedOut ? 'peers timed out' : (result.stderr.trim().split('\n').pop() || `peers exit ${result.code}`));
  return parsePeers(JSON.parse(line));
}

export function alertText(check, kind, result, state) {
  const label = check === CONFIG.supplierCheckId ? 'Suby file supplier' : check;
  const subject = kind === 'recovery' ? `Reploid ${label} recovered` : `Reploid ${label} ${result.status}${kind === 'reminder' ? ' (still)' : ''}`;
  const body = [`${subject} at ${new Date().toISOString()}.`, result.reason ? `Reason: ${result.reason}` : null,
    state.firstFailedAt && kind !== 'recovery' ? `${result.status[0].toUpperCase()}${result.status.slice(1)} since ${state.firstFailedAt}; next reminder ${state.nextAlertAt}.` : null,
    result.answer !== undefined ? `Answer: ${JSON.stringify(result.answer)}; latency ${result.latencyMs} ms; providers ${(result.recipients ?? []).join(', ') || 'none'}.` : null,
    'No restart was attempted.'].filter(Boolean).join('\n');
  return { subject, body };
}

async function checkSupplier(peers, identityArgs, peersError) {
  const ids = supplierIds(CONFIG.supplierIdentityGlobDir);
  if (!peers) return { ok: false, status: 'down', reason: `peers failed: ${peersError}`, expected: ids };
  let supplier = classifySupplier(peers, ids);
  if (supplier.status !== 'ok' && ids.length) {
    // A roster snapshot can miss a peer whose identity is still being verified: look once more before calling it down.
    try {
      const retry = classifySupplier(await observePeers(identityArgs, CONFIG), ids);
      if (retry.status === 'ok') supplier = retry;
    } catch (error) { supplier.reason += `; second look failed: ${error.message}`; }
  }
  return { ok: supplier.status === 'ok', ...supplier, expected: ids };
}

async function checkRoute(route, peers, identityArgs) {
  const presence = peers ? routePresence(peers, route) : null;
  const args = ['server/native-node.js', 'ask', route.model, ...(route.route ? ['--route', route.route] : []), ...identityArgs, CONFIG.prompt];
  const began = Date.now();
  const raw = await run(process.execPath, args, { cwd: REPO, timeoutMs: CONFIG.askTimeoutMs });
  const latencyMs = Date.now() - began;
  const ask = parseAsk(raw);
  const verdict = classifyRoute({ ask, latencyMs, presence, route });
  const versions = Object.fromEntries(ask.recipients.map(id => [id, peers?.rows.find(row => row.id === id)?.version ?? null]));
  return { model: route.model, route: route.route ?? 'whole', ok: verdict.status === 'ok', status: verdict.status, reason: verdict.reason,
    answer: ask.answer, latencyMs, recipients: ask.recipients, versions, presence };
}

export async function sendAlerts(record, stateDir, env, log, enabled, send = deliver) {
  const stateFile = path.join(stateDir, 'alert-state.json');
  const alertState = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const sent = [];
  for (const [id, result] of Object.entries(record.checks)) {
    const { state, alert } = nextAlert(alertState[id], result.status, Date.now());
    if (alert && enabled) {
      const outcome = await send(alertText(id, alert, result, state), env, log);
      sent.push({ check: id, kind: alert, ...outcome });
      // An alert no channel delivered is still owed: keep the earlier state so the next run decides and sends it again.
      if (!outcome.bus && !outcome.notify && !outcome.email) continue;
    }
    alertState[id] = state;
  }
  writeFileSync(stateFile + '.tmp', JSON.stringify(alertState, null, 2), { mode: 0o600 });
  renameSync(stateFile + '.tmp', stateFile);
  return sent;
}

// Runs on the provider host over SSH: finds the unit's node process, then runs its own release's read-only `history`.
const REMOTE_HISTORY = String.raw`unit="$1"; days="$2"
cg=$(systemctl --user show -p ControlGroup --value "$unit" 2>/dev/null)
[ -n "$cg" ] || { echo "reploid: $unit has no control group" >&2; exit 3; }
for pid in $(cat "/sys/fs/cgroup$cg/cgroup.procs" 2>/dev/null); do
  mapfile -d '' args < "/proc/$pid/cmdline" 2>/dev/null || continue
  prefix=(); identity=""; script=0
  for ((i = 0; i < ${'$'}{#args[@]}; i++)); do
    a="${'$'}{args[$i]}"
    if [ "$script" = 0 ]; then if [ "$a" = server/native-node.js ]; then script=1; else prefix+=("$a"); fi; continue; fi
    [ "$a" = --identity-file ] && identity="${'$'}{args[$((i + 1))]}"
  done
  [ "$script" = 1 ] && [ -n "$identity" ] || continue
  cd "$(readlink "/proc/$pid/cwd")" || exit 4
  exec "${'$'}{prefix[@]}" server/native-node.js history --served --json --days "$days" --limit 500 --identity-file "$identity"
done
echo "reploid: no native-node.js process with --identity-file in $unit" >&2; exit 5
`;

async function readProviderHistory(provider, config) {
  const result = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', provider.ssh, 'bash', '-s', '--', provider.unit, String(config.days)],
    { input: REMOTE_HISTORY, timeoutMs: config.sshTimeoutMs });
  if (result.code !== 0 || result.timedOut) {
    throw Error(result.timedOut ? 'ssh timed out' : (result.stderr.trim().split('\n').filter(line => !line.startsWith('**')).pop() || `ssh exit ${result.code}`));
  }
  return parseServedHistory(result.stdout, provider);
}

/** Reads every managed provider's served journal; unreadable hosts are named, not fatal. */
async function readUsageHistories(config, usage, unreadable, log) {
  const histories = {};
  for (const provider of config.providers) {
    try { histories[provider.id] = await readProviderHistory(provider, config); } catch (error) {
      unreadable.push(`${provider.host} (${provider.id})`);
      usage.providers[provider.id] = { host: provider.host, error: error.message };
      log(`usage read failed for ${provider.id}: ${error.message}`);
    }
  }
  return histories;
}

async function checkUsage(record, peers, stateDir, env, log, enabled) {
  const config = CONFIG.usage;
  const stateFile = path.join(stateDir, 'usage-state.json');
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { providers: {} };
  const now = Date.now(), real = [], unreadable = [], usage = { providers: {} };
  const histories = await readUsageHistories(config, usage, unreadable, log);
  // Provider ids from our managed hosts' journals, remembered so one unreadable host keeps its id known.
  const managed = { ...state.managedProviders };
  for (const item of managedProviders(Object.values(histories).flatMap(history => history.entries))) managed[item.id] = item.host;
  state.managedProviders = managed;
  const ids = knownIdentities({ checkPeerId: record.checkPeerId, suppliers: supplierIds(CONFIG.supplierIdentityGlobDir),
    managed: Object.entries(managed).map(([id, host]) => ({ id, host })) });
  usage.knownIdentities = ids.size;
  const isOwn = entry => isOwnKind(classifyRequester(entry.consumer, ids).kind);
  for (const provider of config.providers) {
    const history = histories[provider.id];
    if (!history) continue;
    const known = state.providers[provider.id];
    const { fresh, own, real: found } = triageEntries(history.entries, known?.seen ?? {}, ids);
    const windowReal = history.entries.filter(entry => entry.outcome !== 'unfinished' && !isOwn(entry)).length;
    // The first read only learns what is already there, so a new install never mails old history.
    if (known) real.push(...found);
    state.providers[provider.id] = { seen: rememberSeen(known?.seen ?? {}, fresh, now, config.days), readAt: new Date(now).toISOString() };
    usage.providers[provider.id] = { host: provider.host, entries: history.entries.length, truncated: history.truncated,
      new: fresh.length, own: own.length, real: known ? found.length : 0, windowReal, seeded: !known };
  }
  const { state: pacing, alert, entries } = nextUsageAlert(state.pacing, real, now, config);
  state.pacing = pacing;
  if (alert) {
    const text = usageText({ kind: alert, entries, peers, known: ids, unreadable });
    usage.alert = { kind: alert, subject: text.subject, summary: text.summary };
    if (enabled) usage.alert.delivered = await deliver(text, env, log);
  }
  writeFileSync(stateFile + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(stateFile + '.tmp', stateFile);
  return usage;
}

/**
 * Renders a usage email from a fixture without reading any host or sending anything. Fixture: { kind, checkPeerId,
 * suppliers, peers: reploid.peers/v1, history: { <provider id>: reploid.history/v1 }, unreadable }.
 */
export function previewUsage(fixture, config = CONFIG) {
  const peers = fixture.peers ? parsePeers(fixture.peers) : null;
  const read = config.usage.providers.filter(provider => fixture.history?.[provider.id])
    .flatMap(provider => parseServedHistory(JSON.stringify(fixture.history[provider.id]), provider).entries);
  const known = knownIdentities({ checkPeerId: fixture.checkPeerId ?? null, suppliers: fixture.suppliers ?? [], managed: managedProviders(read), config });
  const entries = triageEntries(read, {}, known).real;
  return usageText({ kind: fixture.kind ?? 'first', entries, peers, known, unreadable: fixture.unreadable ?? [], config });
}

async function main() {
  const argv = process.argv.slice(2);
  const option = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const stateDir = option('--state-dir') ?? path.join(os.homedir(), '.local/state/reploid/network-check');
  const env = { ...readEnvFile(option('--env') ?? path.join(os.homedir(), '.config/reploid/network-check.env')), ...process.env };
  const log = message => console.error(`network-check: ${message}`);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  const preview = option('--preview-usage');
  if (preview) {
    const { subject, body } = previewUsage(JSON.parse(readFileSync(preview, 'utf8')));
    console.log(`Subject: ${subject}\n\n${body}`);
    return;
  }

  if (argv.includes('--test-alert')) {
    const outcome = await deliver({ subject: 'Reploid network check test alert', body: `Test alert from ${os.hostname()} at ${new Date().toISOString()}.` }, env, log);
    console.log(JSON.stringify(outcome));
    process.exitCode = outcome.email ? 0 : 1;
    return;
  }

  // Its own identity, so the check never shares one with a provider or supplier on this computer.
  const identityFile = path.join(stateDir, 'participant', 'identity.json');
  const identityArgs = ['--identity-file', identityFile];
  const startedAt = Date.now();
  const record = { schema: 'reploid.network-check/v1', startedAt: new Date(startedAt).toISOString(), host: os.hostname(),
    reploidVersion: JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')).version, slowMs: CONFIG.slowMs, checks: {} };
  let peers = null;
  try { peers = await observePeers(identityArgs, CONFIG); } catch (error) { record.peersError = error.message; }
  if (peers) record.peers = { capturedAt: peers.capturedAt, computers: peers.computers, ready: peers.ready,
    providers: peers.providers.map(row => ({ id: row.id, model: row.model, serves: row.serves, stage: row.stage, state: row.state,
      detail: row.detail, freeSlots: row.freeSlots, version: row.version })),
    fileSuppliers: peers.fileSuppliers.map(row => ({ id: row.id, state: row.state, version: row.version })) };
  for (const route of CONFIG.routes) record.checks[route.id] = await checkRoute(route, peers, identityArgs);
  record.checks[CONFIG.supplierCheckId] = await checkSupplier(peers, identityArgs, record.peersError);
  record.finishedAt = new Date().toISOString();
  record.durationMs = Date.now() - startedAt;
  record.alerts = await sendAlerts(record, stateDir, env, log, !argv.includes('--no-alert'));
  try { record.checkPeerId = JSON.parse(readFileSync(identityFile, 'utf8')).peerId; } catch { /* created by the first ask */ }
  try { record.usage = await checkUsage(record, peers, stateDir, env, log, !argv.includes('--no-alert')); } catch (error) { record.usageError = error.message; }
  appendFileSync(path.join(stateDir, 'results.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(record));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`network-check: ${error.stack ?? error}`); process.exitCode = 1; });
}
