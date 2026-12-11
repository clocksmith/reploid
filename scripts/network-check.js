#!/usr/bin/env node
/**
 * Live network check for the public replo.id room. One run: `peers --json`, then one fixed prompt per inference
 * route through `ask`. Appends one JSON line per run and alerts on a route's first failure, recovery and tapered
 * reminders while a failure continues. Also reads each whole-model provider's served journal over read-only SSH and
 * alerts when someone other than our own machines used it (metadata only). Alerts only: it never restarts anything.
 *
 *   node scripts/network-check.js [--state-dir DIR] [--env FILE] [--no-alert] [--test-alert]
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

/** Every tunable in one place. Measured from Mars 2026-12-11: Inkling 5 s, Qwen 4 15 s, split 10-55 s. */
export const CONFIG = {
  prompt: 'What is 7 multiplied by 8? Reply with only the number.',
  expected: '56',
  slowMs: 90_000,
  askTimeoutMs: 180_000,
  peersWaitMs: 15_000,
  peersTimeoutMs: 45_000,
  routes: [
    { id: 'inkling', model: 'inkling-2-mini-text-bf16-af32', route: null, host: 'Jupiter' },
    { id: 'qwen4', model: 'qwen-4-35b-a3b-text-q4k-ehf16-af32', route: null, host: 'Orin' },
    { id: 'split-2b', model: 'qwen-3-5-2b-q4k-ef16-af32', route: 'split', host: 'Bee stage 0 + Orin stage 1', stages: [0, 1] },
  ],
  // Suby's storage-only suppliers: their peer ids come from these identity files.
  supplierIdentityGlobDir: path.join(os.homedir(), '.local/share/reploid/weight-supply'),
  supplierCheckId: 'suby-files',
  // Reminder backoff while one failure continues: 15m doubling to 16h, then once a day.
  reminderMinutes: [15, 30, 60, 120, 240, 480, 960],
  reminderCapMinutes: 1440,
  busCli: path.join(os.homedir(), 'deco/ouroboros/deco/packages/agent-bus/cli.js'),
  busLane: 'reploid-network',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  usage: {
    // Whole-model providers with a served journal. Split stages keep none, so split use (Bee + Orin) is not visible here.
    providers: [
      { id: 'inkling', host: 'Jupiter', ssh: '128', unit: 'reploid-inkling-jupiter' },
      { id: 'qwen4', host: 'Orin', ssh: 'orin', unit: 'reploid-qwen35b-orin' },
    ],
    // Requesting peers that are our own machines. The check's own identity and our providers' ids are added at run time.
    ownConsumers: {
      'peer:dcc7473f3d419b8604fd733d': 'Mars default identity (~/.reploid)',
      'peer:79ae2d0e6577d6f7f153faeb': 'Mars trial run of this check, 2026-12-11',
    },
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
    state: row.state, sharesFiles: row.sharesFiles === true, version: row.reploidVersion ?? null,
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
  return { ready, providers: rows.map(row => ({ id: row.id, stage: row.stage, state: row.state, version: row.version })) };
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

/** ok | down (absent, not ready, ask failed) | wrong (bad answer) | slow (over CONFIG.slowMs). */
export function classifyRoute({ ask, latencyMs, presence, config = CONFIG }) {
  if (ask.error || !ask.answer) return { status: 'down', reason: ask.error ?? 'no answer' + (presence && !presence.ready ? '; not ready in peers' : '') };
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
 * One check's alert decision. state: { status, firstFailedAt, lastAlertedAt, reminders, nextAlertAt } or undefined.
 * Returns the next state and the alert to send (null, 'failure', 'reminder' or 'recovery').
 */
export function nextAlert(previous, status, now, config = CONFIG) {
  const at = new Date(now).toISOString();
  const failing = status !== 'ok';
  const wasFailing = previous && previous.status !== 'ok';
  if (!failing) return { state: { status: 'ok', since: wasFailing ? at : previous?.since ?? at }, alert: wasFailing ? 'recovery' : null };
  if (!wasFailing || previous.status !== status) {
    return { state: { status, firstFailedAt: at, lastAlertedAt: at, reminders: 0, nextAlertAt: new Date(now + reminderInterval(0, config) * 60_000).toISOString() },
      alert: 'failure' };
  }
  if (now < Date.parse(previous.nextAlertAt)) return { state: previous, alert: null };
  const reminders = previous.reminders + 1;
  return { state: { ...previous, lastAlertedAt: at, reminders, nextAlertAt: new Date(now + reminderInterval(reminders, config) * 60_000).toISOString() },
    alert: 'reminder' };
}

// ---------- real use ----------

/** Entries of one `history --served --json` run (warnings may precede the JSON line). */
export function parseServedHistory(stdout) {
  const line = String(stdout).split('\n').find(text => text.startsWith('{'));
  if (!line) throw Error('no history JSON');
  const report = JSON.parse(line);
  if (report.schema !== 'reploid.history/v1' || !Array.isArray(report.entries)) throw Error('not a reploid.history/v1 object');
  const entries = report.entries.filter(entry => entry.requestId).map(entry => ({
    requestId: entry.requestId, consumer: entry.consumer ?? null, model: entry.shortModel || entry.modelId || 'unknown',
    outcome: entry.outcome, inputTokens: entry.inputTokens ?? 0, outputTokens: entry.outputTokens ?? 0,
    at: entry.createdAt ?? entry.finishedAt ?? null,
  }));
  return { entries, truncated: (report.summary?.total ?? 0) > report.entries.length, journals: report.journals ?? [] };
}

/** Splits finished entries not seen before into ours and real ones. `seen` maps requestId to entry time. */
export function triageEntries(entries, seen, ownIds) {
  const fresh = entries.filter(entry => entry.outcome !== 'unfinished' && !Object.hasOwn(seen, entry.requestId));
  const own = fresh.filter(entry => ownIds.has(entry.consumer));
  return { fresh, own, real: fresh.filter(entry => !ownIds.has(entry.consumer)) };
}

/** Remembers fresh entries and drops ids older than the read window. */
export function rememberSeen(seen, fresh, now, days) {
  const cutoff = now - days * 86_400_000;
  const next = Object.fromEntries(Object.entries(seen).filter(([, at]) => at === null || at >= cutoff));
  for (const entry of fresh) next[entry.requestId] = entry.at ?? now;
  return next;
}

const shortPeer = id => (id ? id.replace(/^peer:/, '').slice(0, 6) : 'unknown');

/** Counts per model and outcome, tokens, distinct peers (count and short ids), first and last time. Never text. */
export function summarizeUse(entries) {
  const models = {};
  let inputTokens = 0, outputTokens = 0, first = null, last = null;
  for (const entry of entries) {
    const row = models[entry.model] ??= { requests: 0, completed: 0, failed: 0 };
    row.requests += 1;
    if (entry.outcome === 'completed') row.completed += 1; else row.failed += 1;
    inputTokens += entry.inputTokens || 0;
    outputTokens += entry.outputTokens || 0;
    if (entry.at !== null) { first = first === null ? entry.at : Math.min(first, entry.at); last = last === null ? entry.at : Math.max(last, entry.at); }
  }
  const peers = [...new Set(entries.map(entry => shortPeer(entry.consumer)))].sort();
  return { requests: entries.length, models, inputTokens, outputTokens, peers: peers.length, peerIds: peers.slice(0, 10),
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

export function usageText(kind, summary, unreadable = []) {
  const models = Object.entries(summary.models).map(([model, row]) => `  ${model}: ${row.requests} requests, ${row.completed} completed, ${row.failed} failed`);
  const subject = kind === 'first'
    ? `Reploid used: ${summary.requests} request${summary.requests === 1 ? '' : 's'} (first in over an hour)`
    : `Reploid use digest: ${summary.requests} more request${summary.requests === 1 ? '' : 's'}`;
  const body = [subject + '.', 'Per model:', ...models,
    `Tokens: ${summary.inputTokens} in, ${summary.outputTokens} out.`,
    `Requesting peers: ${summary.peers} (${summary.peerIds.join(', ')}${summary.peers > summary.peerIds.length ? ', ...' : ''}).`,
    `First ${summary.first}, last ${summary.last}.`,
    unreadable.length ? `Not read this run: ${unreadable.join(', ')}.` : null,
    'Metadata only, from the providers\' served journals; excludes our own network check and machines. Split route use is not journaled.']
    .filter(Boolean).join('\n');
  return { subject, body };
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
    state.firstFailedAt && kind !== 'recovery' ? `Failing since ${state.firstFailedAt}; next reminder ${state.nextAlertAt}.` : null,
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
  const verdict = classifyRoute({ ask, latencyMs, presence });
  const versions = Object.fromEntries(ask.recipients.map(id => [id, peers?.rows.find(row => row.id === id)?.version ?? null]));
  return { model: route.model, route: route.route ?? 'whole', ok: verdict.status === 'ok', status: verdict.status, reason: verdict.reason,
    answer: ask.answer, latencyMs, recipients: ask.recipients, versions, presence };
}

async function sendAlerts(record, stateDir, env, log, enabled) {
  const stateFile = path.join(stateDir, 'alert-state.json');
  const alertState = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const sent = [];
  for (const [id, result] of Object.entries(record.checks)) {
    const { state, alert } = nextAlert(alertState[id], result.status, Date.now());
    if (alert && enabled) sent.push({ check: id, kind: alert, ...await deliver(alertText(id, alert, result, state), env, log) });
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
  return parseServedHistory(result.stdout);
}

async function checkUsage(record, stateDir, env, log, enabled) {
  const config = CONFIG.usage;
  const stateFile = path.join(stateDir, 'usage-state.json');
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { providers: {} };
  const ownIds = new Set([...Object.keys(config.ownConsumers), record.checkPeerId,
    ...(record.peers?.providers ?? []).map(row => row.id)].filter(Boolean));
  const now = Date.now(), real = [], unreadable = [], usage = { providers: {}, ownConsumers: ownIds.size };
  for (const provider of config.providers) {
    try {
      const history = await readProviderHistory(provider, config);
      const known = state.providers[provider.id];
      const { fresh, own, real: found } = triageEntries(history.entries, known?.seen ?? {}, ownIds);
      const windowReal = history.entries.filter(entry => entry.outcome !== 'unfinished' && !ownIds.has(entry.consumer)).length;
      // The first read only learns what is already there, so a new install never mails old history.
      if (known) real.push(...found);
      state.providers[provider.id] = { seen: rememberSeen(known?.seen ?? {}, fresh, now, config.days), readAt: new Date(now).toISOString() };
      usage.providers[provider.id] = { host: provider.host, entries: history.entries.length, truncated: history.truncated,
        new: fresh.length, own: own.length, real: known ? found.length : 0, windowReal, seeded: !known };
    } catch (error) {
      unreadable.push(`${provider.host} (${provider.id})`);
      usage.providers[provider.id] = { host: provider.host, error: error.message };
      log(`usage read failed for ${provider.id}: ${error.message}`);
    }
  }
  const { state: pacing, alert, entries } = nextUsageAlert(state.pacing, real, now, config);
  state.pacing = pacing;
  if (alert) {
    const summary = summarizeUse(entries);
    usage.alert = { kind: alert, summary };
    if (enabled) usage.alert.delivered = await deliver(usageText(alert, summary, unreadable), env, log);
  }
  writeFileSync(stateFile + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(stateFile + '.tmp', stateFile);
  return usage;
}

async function main() {
  const argv = process.argv.slice(2);
  const option = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const stateDir = option('--state-dir') ?? path.join(os.homedir(), '.local/state/reploid/network-check');
  const env = { ...readEnvFile(option('--env') ?? path.join(os.homedir(), '.config/reploid/network-check.env')), ...process.env };
  const log = message => console.error(`network-check: ${message}`);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });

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
  if (peers) record.peers = { computers: peers.computers, ready: peers.ready,
    providers: peers.providers.map(row => ({ id: row.id, model: row.model, serves: row.serves, stage: row.stage, state: row.state, version: row.version })),
    fileSuppliers: peers.fileSuppliers.map(row => ({ id: row.id, state: row.state, version: row.version })) };
  for (const route of CONFIG.routes) record.checks[route.id] = await checkRoute(route, peers, identityArgs);
  record.checks[CONFIG.supplierCheckId] = await checkSupplier(peers, identityArgs, record.peersError);
  record.finishedAt = new Date().toISOString();
  record.durationMs = Date.now() - startedAt;
  record.alerts = await sendAlerts(record, stateDir, env, log, !argv.includes('--no-alert'));
  try { record.checkPeerId = JSON.parse(readFileSync(identityFile, 'utf8')).peerId; } catch { /* created by the first ask */ }
  try { record.usage = await checkUsage(record, stateDir, env, log, !argv.includes('--no-alert')); } catch (error) { record.usageError = error.message; }
  appendFileSync(path.join(stateDir, 'results.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(record));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`network-check: ${error.stack ?? error}`); process.exitCode = 1; });
}
