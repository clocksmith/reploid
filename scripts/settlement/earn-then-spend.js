#!/usr/bin/env node
/**
 * A ONE-OPERATOR REHEARSAL of "earn, then spend what was earned" on the charged whole-model route. It is not a trade
 * between independent people.
 *
 *   node scripts/settlement/earn-then-spend.js [--out NEW_DIRECTORY]
 *
 * Three accounts on three keys, each its own data directory: A may not borrow (enrollment debtLimit 0), B and C may.
 *   0. A asks C for an answer before earning anything: the ledger refuses it before any hold, and nothing moves.
 *   1. A serves B one full answer and earns it.
 *   2. A, restarted as a requester on the same key, spends what it earned on an answer from C.
 *   3. A asks again: the credit it earned is spent, so the ledger refuses it; no second debit and no payout.
 * Both trades are exported and checked as an outsider would, in a directory holding only the two verifier files, the
 * exports and the coordinator key fetched from the ledger, against the fingerprint the operator published.
 *
 * Real: the ledger service, signaling, the fleet native hosts with their own keys and disk stores, WebRTC, credit
 * admission and settlement, the signed records, the page's bridge client run from Node. Not real: one operator holds
 * every key, all processes run on one machine, and the contributors answer from a script (rehearsal-host.js).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createPrivateComputers } from '../../apps/poolday/host/private-computers.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { prepareTradeHost, tradeKey } from './trade.js';
import { freePort, ownerFile, sleep, start } from './rehearsal.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = promisify(execFile);
const ORIGIN = 'http://localhost:8000';
// One answer's maximum (the hold) is 12 tokens x 2 credits = 24, exactly what one full twelve-word answer earns.
export const POLICY = { schema: 'reploid.service-credit-policy/v1', version: 'earn-then-spend-rehearsal/1', unit: 'noncash-service-credit', creditsPerOutputToken: 2,
  maxDebt: 64, maxOutputTokens: 12, maxPendingPerComputer: 4, maxClockSkewMs: 3000, maxRequestMs: 20000, allowSameOwner: false, wholeModelTerminalCharge: 0,
  wholeModelUnclaimedReleaseMs: 8000, partitionUnclaimedReleaseMs: 8000, maxUnacknowledgedOutputs: 4 };
const HOLD = POLICY.maxOutputTokens * POLICY.creditsPerOutputToken;
// Only the ledger's own credit refusal counts as a refusal here; any other error fails the step.
const creditRefused = error => !!error && (error.code === 'SERVICE_CREDIT_INSUFFICIENT' || /SERVICE_CREDIT_INSUFFICIENT|not enough service credit|insufficient/i.test(String(error.message)));

export async function runEarnThenSpend({ out = null, print = line => console.log(line) } = {}) {
  const root = out ? path.resolve(out) : await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-earn-then-spend-'));
  await fs.mkdir(root, { recursive: true });
  if ((await fs.readdir(root)).length) throw Error(`${root} is not empty; name a new directory`);
  const log = line => print(`${new Date().toISOString()} ${line}`);
  const dir = name => path.join(root, name);
  const processes = [], steps = [];
  const report = { schema: 'reploid.earn-then-spend-rehearsal/v1', label: 'ONE-OPERATOR REHEARSAL: one person, one machine, test keys, a scripted model. Not a trade between independent people.',
    startedAt: new Date().toISOString(), policy: POLICY, steps, ok: false };
  let client = null;
  try {
    log('ONE-OPERATOR EARN-THEN-SPEND REHEARSAL. One person runs every process on one machine with keys made for this run.');
    const manifest = JSON.stringify({ note: 'earn-then-spend rehearsal manifest; no weights', nonce: randomUUID() });
    const model = { id: 'rehearsal-scripted-model', identity: 'sha256:' + createHash('sha256').update(manifest).digest('hex'), provider: 'doppler', generation: { maxTokens: POLICY.maxOutputTokens } };
    const roomId = 'reploid-swarm-earn-spend-' + randomUUID(), roomToken = randomBytes(32).toString('base64url');
    const [servicePort, signalingPort] = [await freePort(), await freePort()];
    const serviceUrl = `http://127.0.0.1:${servicePort}/v1/fleet`, signaling = `ws://127.0.0.1:${signalingPort}/signaling`;
    await fs.writeFile(path.join(root, 'manifest.json'), manifest);

    const parties = {};
    for (const [name, debtLimit] of [['a', 0], ['b', undefined], ['c', undefined]]) {
      const { identity } = await tradeKey({ state: dir(name), name });
      parties[name] = { name, account: `account-${name}`, computerId: `${name}-computer`, participantId: identity.peerId, publicJwk: identity.publicJwk, debtLimit };
      await ownerFile(path.join(dir(name), 'room-token'), roomToken);
      await fs.mkdir(path.join(dir(name), 'weights'), { recursive: true });
      await fs.writeFile(path.join(dir(name), 'weights', 'manifest.json'), manifest);
    }
    log(`keys: A ${parties.a.participantId} (debtLimit 0), B ${parties.b.participantId}, C ${parties.c.participantId}; three accounts, three owners`);

    const coordinatorKeyFile = path.join(dir('ledger'), 'coordinator-key.json');
    await fs.mkdir(dir('ledger'), { recursive: true, mode: 0o700 });
    const made = JSON.parse((await run(process.execPath, [path.join(repo, 'server/fleet/coordinator-key.js'), 'create', coordinatorKeyFile])).stdout);
    const publication = JSON.parse((await run(process.execPath, [path.join(repo, 'scripts/settlement/trade.js'), 'coordinator-fingerprint', '--key', coordinatorKeyFile, '--ledger', serviceUrl])).stdout);
    await fs.writeFile(path.join(dir('ledger'), 'publication.json'), JSON.stringify(publication, null, 2) + '\n');
    log(`coordinator ${made.coordinatorId}, fingerprint ${publication.fingerprint} (kept on this disk as a stand-in for publication)`);
    await fs.writeFile(path.join(dir('ledger'), 'enrollment.json'), JSON.stringify(Object.values(parties).map(party => ({ id: party.computerId, name: party.name, ownerId: party.account,
      ...(party.debtLimit === undefined ? {} : { debtLimit: party.debtLimit }), providers: [{ participantId: party.participantId, publicJwk: party.publicJwk }] })), null, 2));
    await fs.writeFile(path.join(dir('ledger'), 'models.json'), JSON.stringify([model], null, 2));
    await fs.writeFile(path.join(dir('ledger'), 'service.json'), JSON.stringify({ schema: 'reploid.fleet-service/v1', enrollmentFile: path.join(dir('ledger'), 'enrollment.json'),
      modelsFile: path.join(dir('ledger'), 'models.json'), databaseFile: path.join(dir('ledger'), 'credits.sqlite'), creditPolicy: POLICY, coordinatorKeyFile,
      placementPolicy: { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 10000, minResidencyMs: 1000, maxRouteCandidates: 100, queuedRequestsPerReplica: 2 },
      directory: 'own', listenHost: '127.0.0.1', port: servicePort }, null, 2));

    const begin = async (name, script, args, options = {}) => { const started = await start(name, script, args, { ...options, log }); processes.push(started); return started; };
    const ledger = await begin('ledger service', 'server/fleet/service.js', [path.join(dir('ledger'), 'service.json')]);
    if (ledger.startedAs.coordinatorId !== made.coordinatorId) throw Error('The ledger service did not start with the configured coordinator key');
    await begin('signaling server', 'server/reploid-signaling.js', ['--port', String(signalingPort)], { port: signalingPort });

    /** Writes the role's host configuration with the documented command, then starts the host (scripted model). */
    const host = async (name, role) => {
      const bridgePort = await freePort();
      const prepared = await prepareTradeHost({ role, state: dir(name), service: serviceUrl, signaling, room: roomId, roomTokenFile: path.join(dir(name), 'room-token'), model,
        lan: true, bridgePort, pageOrigin: ORIGIN, ...(role === 'earner' ? { weights: path.join(dir(name), 'weights') } : { manifest: path.join(root, 'manifest.json') }) });
      if (prepared.status !== 'ready' || prepared.account !== parties[name].account || prepared.coordinator?.coordinatorId !== made.coordinatorId) throw Error(`trade.js ${role} for ${name} did not find its enrollment or the coordinator key`);
      const process_ = await begin(`${name.toUpperCase()} ${role} host`, 'scripts/settlement/rehearsal-host.js', [path.join(dir(name), 'host.json')]);
      return { name, role, process: process_, bridgeUrl: `http://127.0.0.1:${bridgePort}`, token: role === 'spender' ? (await fs.readFile(prepared.bridge.secretFile, 'utf8')).trim() : null };
    };
    const stopHost = async target => { await target.process.stop(); processes.splice(processes.indexOf(target.process), 1); };
    const pair = async spender => {
      client?.close();
      client = createPrivateComputers({ storage: null, fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: ORIGIN } }) });
      for (let attempt = 0; ; attempt++) {
        try { await client.connect(spender.bridgeUrl, spender.token); } catch (error) { if (attempt > 120) throw error; await sleep(500); continue; }
        if (client.models()[0]?.availability === 'ready') return;
        if (attempt > 120) throw Error('No contributor became ready for ' + spender.name + ': ' + JSON.stringify(client.models()[0] ?? null));
        await sleep(500); await client.disconnect();
      }
    };
    const bridge = async (spender, route, body = {}) => {
      const response = await fetch(spender.bridgeUrl + route, { method: 'POST', headers: { Origin: ORIGIN, Authorization: `Bearer ${spender.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || `bridge ${route} answered ${response.status}`);
      return value;
    };
    /** Each account as its own running host reports it (the ledger shows a host only its own account). */
    const balances = async hosts => Object.fromEntries((await Promise.all(hosts.map(item => item.process.command({ op: 'balances' }).then(value => value.accounts, () => []))))
      .flat().map(row => [row.id, { balance: row.balance, held: row.held }]));
    const ask = async prompt => {
      let reservationId = null, text = '';
      const outcome = await client.execute({ threadId: 'earn-then-spend', attemptId: randomUUID(), model: client.models()[0], messages: [{ role: 'user', content: prompt }],
        permissions: { sharingScope: 'mesh' }, privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] }, computation: 'plaintext' }),
        verifiableCharge: 'required' },
      { signal: new AbortController().signal, requestApproval: async () => true, onState: state => { reservationId = state.execution?.serviceCredit?.id ?? reservationId; }, onDelta: delta => { text += delta.text; } })
        .then(result => ({ result, error: null }), error => ({ result: null, error }));
      return { ...outcome, text, reservationId: reservationId ?? outcome.result?.serviceCredit?.id ?? outcome.error?.serviceCredit?.id ?? null };
    };
    const exportTrade = async (spender, reservationId) => {
      for (const until = Date.now() + 15000; ;) {
        const trade = await bridge(spender, '/trade', { id: reservationId, format: 'records' });
        if (trade.attempts?.[0]?.statement || Date.now() >= until) return trade;
        await sleep(1000);
      }
    };
    const outsider = dir('outsider');
    await fs.mkdir(path.join(outsider, 'independent'), { recursive: true });
    await fs.copyFile(path.join(repo, 'scripts/settlement/verify-records.js'), path.join(outsider, 'verify-records.js'));
    await fs.copyFile(path.join(repo, 'scripts/settlement/independent/replay.js'), path.join(outsider, 'independent/replay.js'));
    await fs.writeFile(path.join(outsider, 'coordinator-key.json'), JSON.stringify(await (await fetch(`${serviceUrl}/coordinator`)).json(), null, 2));
    const verify = async (name, trade) => {
      await fs.writeFile(path.join(outsider, `${name}.json`), JSON.stringify(trade, null, 2) + '\n');
      const result = await run(process.execPath, ['verify-records.js', `${name}.json`, '--coordinator-key', 'coordinator-key.json', '--coordinator-fingerprint', publication.fingerprint, '--json'], { cwd: outsider })
        .then(value => ({ code: 0, stdout: value.stdout }), error => ({ code: error.code, stdout: error.stdout ?? '' }));
      const verdict = JSON.parse(result.stdout || '{}'), facts = verdict.attempts?.[0]?.facts ?? {};
      return { exit: result.code, ok: verdict.ok === true, status: facts.status ?? null, debit: facts.debit ?? null, payouts: facts.payouts ?? null,
        hold: facts.hold ? { basis: facts.hold.basis, placed: facts.hold.placed, released: facts.hold.released, remaining: facts.hold.remaining, byPublishedKey: facts.hold.keyChecked === true } : null,
        signedAt: (trade.attempts?.[0]?.records ?? []).find(record => record.schema === 'reploid.settlement-terms/v1')?.signedAt ?? null };
    };
    const step = (name, ok, facts) => { steps.push({ name, ok, ...facts }); log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(facts)}`); return ok; };

    // 0. A has earned nothing and may not borrow: refused before any hold.
    let c = await host('c', 'earner');
    let a = await host('a', 'spender');
    await pair(a);
    const before0 = await balances([a, c]);
    const early = await ask('[long] Count to twelve.');
    const after0 = await balances([a, c]);
    step('refused-before-earning', creditRefused(early.error) && !early.result && JSON.stringify(before0) === JSON.stringify(after0),
      { error: early.error?.message ?? null, code: early.error?.code ?? null, reservationId: early.reservationId, accountsBefore: before0, accountsAfter: after0 });
    await stopHost(a); await stopHost(c);

    // 1. A serves B one full answer and earns it.
    a = await host('a', 'earner');
    const b = await host('b', 'spender');
    await pair(b);
    const earned = await ask('[long] Count to twelve.');
    if (earned.error) throw Error('B\'s request to A failed: ' + earned.error.message);
    const earnedTrade = await exportTrade(b, earned.reservationId);
    const earnedCheck = await verify('1-a-earns-from-b', earnedTrade);
    const after1 = await balances([a, b]);
    step('a-earns-serving-b', earnedCheck.ok && earnedCheck.status === 'settled' && earnedCheck.debit === HOLD
      && JSON.stringify(earnedCheck.payouts) === JSON.stringify({ 'account-a': HOLD }) && earnedCheck.hold?.basis === 'coordinator-signed' && earnedCheck.hold.remaining === 0
      && after1['account-a']?.balance === HOLD && after1['account-a'].held === 0 && after1['account-b']?.balance === -HOLD,
    { reservationId: earned.reservationId, text: earned.text, outsider: earnedCheck, accounts: after1 });
    await stopHost(b); await stopHost(a);

    // 2. A, on the same key, spends what it earned on an answer from C.
    c = await host('c', 'earner');
    a = await host('a', 'spender');
    await pair(a);
    const spent = await ask('[long] Count to twelve.');
    if (spent.error) throw Error('A\'s request to C failed: ' + spent.error.message);
    const spentTrade = await exportTrade(a, spent.reservationId);
    const spentCheck = await verify('2-a-spends-on-c', spentTrade);
    const after2 = await balances([a, c]);
    step('a-spends-earned-on-c', spentCheck.ok && spentCheck.status === 'settled' && spentCheck.debit === HOLD
      && JSON.stringify(spentCheck.payouts) === JSON.stringify({ 'account-c': HOLD }) && spentCheck.hold?.basis === 'coordinator-signed' && spentCheck.hold.remaining === 0
      && Date.parse(earnedCheck.signedAt) < Date.parse(spentCheck.signedAt)
      && after2['account-a']?.balance === 0 && after2['account-a'].held === 0 && after2['account-c']?.balance === HOLD,
    { reservationId: spent.reservationId, text: spent.text, earnedTermsSignedAt: earnedCheck.signedAt, spentTermsSignedAt: spentCheck.signedAt, outsider: spentCheck, accounts: after2 });

    // 3. The same earned credit cannot be spent twice.
    const again = await ask('[long] Count to twelve.');
    const after3 = await balances([a, c]);
    step('second-spend-refused', creditRefused(again.error) && !again.result && JSON.stringify(after2) === JSON.stringify(after3),
      { error: again.error?.message ?? null, code: again.error?.code ?? null, reservationId: again.reservationId, accountsBefore: after2, accountsAfter: after3 });

    report.ok = steps.length === 4 && steps.every(row => row.ok);
    log(report.ok ? 'RESULT: A was refused before earning, earned by serving B, spent exactly that on C, and was refused a second spend; both trades verified by the outsider. One operator, one machine.'
      : 'RESULT: at least one step failed; see above.');
    return report;
  } finally {
    client?.close();
    for (const started of processes.reverse()) await started.stop().catch(() => {});
    report.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(root, 'earn-then-spend.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
    print(`Files kept in ${root} (keys made for this run are in it; delete it when done).`);
  }
}

const entered = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (entered) {
  const at = process.argv.indexOf('--out');
  const report = await runEarnThenSpend({ out: at > 0 ? process.argv[at + 1] : null });
  process.exitCode = report.ok ? 0 : 1;
}
