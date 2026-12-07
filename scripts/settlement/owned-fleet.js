#!/usr/bin/env node
/** Four enrolled test accounts on four owner-operated computers. See docs/verify-a-trade.md. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyReceipt } from '../../packages/reploid/src/artifacts/receipt.js';
import { resolvePartitionGeneration } from '../../shared/config/partition-generation.js';
import { enrollComputers, creditPolicy } from '../../server/fleet/contract.js';
import { createCoordinatorKey, openCoordinatorKey } from '../../server/fleet/coordinator-key.js';
import { coordinatorPublication, prepareTradeHost } from './trade.js';
import { checkCoordinatorFingerprint, checkPublication, readCoordinatorKey, verifyRecords } from './verify-records.js';

const names = ['mars', 'jupiter', 'suby', 'miles'];
const next = name => names[(names.indexOf(name) + 1) % names.length];
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const write = (file, value) => fs.writeFile(file, value, { flag: 'wx', mode: 0o600 });
const save = (file, value) => write(file, JSON.stringify(value, null, 2) + '\n');
const flags = Object.fromEntries(['state', 'keys', 'model', 'ledger-port', 'signal-port', 'name', 'weights', 'out', 'receipts', 'fingerprint', 'coordinator-key', 'max-tokens'].map(k => [k, { type: 'string' }]));
const { values: v, positionals: [op] } = parseArgs({ allowPositionals: true, options: { ...flags, scripted: { type: 'boolean' } } });
assert(v.state && path.isAbsolute(v.state), 'Pass an absolute --state directory');
const local = file => path.join(v.state, file);
if (process.platform !== 'win32') process.umask(0o077);
await fs.mkdir(v.state, { recursive: true, mode: 0o700 });

async function setup() {
  const port = Number(v['ledger-port']), signalPort = Number(v['signal-port']);
  assert([port, signalPort].every(n => Number.isInteger(n) && n >= 1024 && n <= 65535) && port !== signalPort, 'Two distinct leased loopback ports required');
  assert(v.keys && Boolean(v.model) !== Boolean(v.scripted), 'Pass --keys and either --model or --scripted');
  // Never reuse an operator ledger or rotate a key at setup.
  assert.equal((await fs.readdir(v.state)).length, 0, 'Use a new empty coordinator directory');
  const units = v.scripted ? 3 : Number(v['max-tokens'] ?? 1);
  assert(Number.isSafeInteger(units) && units >= 1 && units <= 128 && !(v.scripted && v['max-tokens']), 'Native --max-tokens must be 1 to 128; scripted runs use 3');
  const computers = [];
  for (const name of names) {
    const entry = await read(path.join(v.keys, name + '.json'));
    assert(entry.name === name && entry.providers?.length === 1, 'Wrong public enrollment for ' + name);
    computers.push({ name, id: name, ownerId: 'test-' + name, providers: entry.providers, debtLimit: name === 'mars' ? units : 0 });
  }
  await enrollComputers(computers);
  const manifest = JSON.stringify({ scripted: true, run: randomUUID() });
  const model = v.scripted ? { id: 'owned-fleet-scripted', identity: 'sha256:' + hash(manifest), provider: 'doppler', generation: { maxTokens: units } } : await read(v.model);
  if (!v.scripted) {
    assert(model.id && /^sha256:[a-f0-9]{64}$/.test(model.identity) && !model.adapters?.length, 'Use a pinned base model');
    model.generation = { ...resolvePartitionGeneration(model), maxTokens: units };
  }
  const run = { schema: 'reploid.owned-fleet-run/v1', runId: randomUUID(), model, scripted: Boolean(v.scripted),
    ...(v.scripted ? { manifest } : {}), units, members: Object.fromEntries(computers.map(c => [c.id, c.providers[0].participantId])),
    service: 'http://127.0.0.1:' + port + '/v1/fleet', signaling: 'ws://127.0.0.1:' + signalPort + '/signaling' };
  const coordinatorKeyFile = local('coordinator-key.json');
  await createCoordinatorKey(coordinatorKeyFile);
  await save(local('publication.json'), coordinatorPublication({ identity: await openCoordinatorKey(coordinatorKeyFile), ledger: run.service }));
  await save(local('enrollment.json'), computers);
  await save(local('models.json'), [model]);
  await save(local('service.json'), { schema: 'reploid.fleet-service/v1', enrollmentFile: local('enrollment.json'), modelsFile: local('models.json'),
    databaseFile: local('credits.sqlite'), coordinatorKeyFile, directory: 'own', listenHost: '127.0.0.1', port,
    creditPolicy: creditPolicy({ schema: 'reploid.service-credit-policy/v1', version: 'owned-fleet/' + run.runId,
      unit: 'noncash-service-credit', creditsPerOutputToken: 1, maxDebt: units, maxTotalDebt: units, maxOutputTokens: units,
      maxPendingPerComputer: 1, maxClockSkewMs: 30000, maxRequestMs: 180000, allowSameOwner: false, wholeModelTerminalCharge: 0 }),
    placementPolicy: { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 10000, minResidencyMs: 1000, maxRouteCandidates: 100, queuedRequestsPerReplica: 2 } });
  await write(local('room-token'), randomBytes(32).toString('base64url'));
  await save(local('run.json'), run);
  console.log(JSON.stringify({ runId: run.runId, model: model.id, scripted: run.scripted, fingerprint: (await read(local('publication.json'))).fingerprint }));
}

async function pinned(run) {
  const publication = await read(local('publication.json'));
  const checked = checkPublication(publication);
  assert(!checked.problem && publication.ledger === run.service, checked.problem ?? 'Wrong publication for this fleet');
  async function fetchKey() {
    const response = await fetch(run.service + '/coordinator', { signal: AbortSignal.timeout(5000) });
    assert(response.ok, 'Coordinator endpoint unavailable');
    return response.json();
  }
  const key = readCoordinatorKey(op === 'verify' && v['coordinator-key'] ? await read(v['coordinator-key']) : await fetchKey());
  checkCoordinatorFingerprint(key, v.fingerprint ?? publication.fingerprint);
  checkCoordinatorFingerprint(key, publication.fingerprint);
  return key;
}

async function role(run) {
  const name = v.name, serving = op === 'serve';
  assert(names.includes(name) && run.members[name], 'Unknown ring participant');
  assert(serving || v.out, 'A spender must keep its records in --out FILE');
  if (!serving) await fs.access(v.out).then(() => { throw Error('Output already exists; recover the existing reservation before another spend'); }, error => { if (error.code !== 'ENOENT') throw error; });
  const coordinator = await pinned(run);
  let weights = v.weights && path.resolve(v.weights);
  const manifest = run.scripted ? local('scripted-manifest.json') : null;
  if (run.scripted) {
    assert(!v.weights, 'Scripted mode takes no model weights');
    await fs.writeFile(manifest, run.manifest, { mode: 0o600 });
    if (serving) {
      weights = local('scripted-weights');
      await fs.mkdir(weights, { recursive: true, mode: 0o700 });
      await fs.copyFile(manifest, path.join(weights, 'manifest.json'));
    }
  } else if (serving) assert(weights, 'The native provider must name its exact weight directory');
  await fs.access(local('identity.json')); // Each key is created on its own host before enrollment.
  const prepared = await prepareTradeHost({ role: serving ? 'earner' : 'spender', state: v.state, name, service: run.service,
    signaling: run.signaling, room: 'reploid-swarm-owned-' + run.runId, roomTokenFile: local('room-token'), model: run.model,
    weights, manifest, lan: true, pageOrigin: 'http://localhost:8000' });
  assert(prepared.status === 'ready' && prepared.participantId === run.members[name] && prepared.account === 'test-' + name
    && prepared.config.ledgerCoordinatorKey?.coordinatorId === coordinator.coordinatorId, 'Wrong host identity, account or coordinator');
  const { openFleetNativeHost, createOwnerInference } = await import('../../server/fleet/native-host.js');
  const scripted = run.scripted ? { createWholeModel: (await import('./rehearsal-host.js')).createScriptedWholeModel,
    loadGpu: async () => { throw Error('Scripted role cannot open a GPU'); } } : {};
  const host = await openFleetNativeHost({ configuration: prepared.config, ...scripted,
    onChange: event => { if (event?.warning || event?.error) console.error(event.warning || event.error); } });
  try {
    await host.select(0, serving);
    if (serving) {
      console.log(JSON.stringify({ ready: true, host: os.hostname(), participantId: prepared.participantId, scripted: run.scripted }));
      // A per-leg stop file works over SSH on Windows as well as POSIX. Only this private process observes it.
      const stopFile = local('stop-' + run.runId + '-' + name);
      let stopped = false;
      const stop = () => { stopped = true; };
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      for (const until = Date.now() + 600000; !stopped && Date.now() < until; ) {
        if (await fs.stat(stopFile).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; })) break;
        await delay(500);
      }
      process.off('SIGINT', stop); process.off('SIGTERM', stop);
      return;
    }
    const provider = run.members[next(name)];
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      await host.textParticipant.verifyProviders(AbortSignal.timeout(5000));
      const state = await host.browserState();
      ready = state.models.some(row => row.availability === 'ready' && row.executionRoutes.some(r => r.route.hops.some(hop => hop.recipient === provider)));
      if (!ready) await delay(1000);
    }
    assert(ready, 'Named contributor was never ready; check direct WebRTC candidates and provider state');
    const generate = createOwnerInference({ host, config: prepared.config });
    const account = (await host.balances()).accounts.find(row => row.id === 'test-' + name);
    assert(account && account.held === 0, 'Resolve every earlier hold on the payer before starting this leg');
    const cap = Math.min(run.units, account.balance + (name === 'mars' ? run.units : 0));
    assert(cap > 0, 'This payer has no spendable credits');
    const answer = await generate({ threadId: run.runId, attemptId: randomUUID(), model: run.model,
      ...(run.scripted ? {} : { settings: { maxOutputTokens: cap } }),
      execution: { protection: 'plaintext', route: 'auto', participants: { kind: 'named', ids: [provider] },
        allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] }, messages: [{ role: 'user', content: 'Reply with the word blue.' }] });
    const id = answer.serviceCredit?.id;
    assert(id, 'Missing reservation ID');
    console.error('Settled reservation: ' + id);
    let trade;
    for (let i = 0; i < 20; i++) {
      trade = await host.tradeRecords(id, { format: 'records' });
      if (trade.attempts?.[0]?.statement) break;
      await delay(500);
    }
    await save(v.out, trade);
    const completion = answer.execution?.receipt;
    assert(completion, 'Missing countersigned generation receipt; retained the settlement export');
    await save(v.out + '.completion.json', completion);
    await checkLeg(run, name, trade, coordinator, completion);
    console.log(JSON.stringify({ ok: true, host: os.hostname(), payer: name, payee: next(name), id, cap, charge: answer.serviceCredit.charge, scripted: run.scripted }));
  } finally { await host.close(); }
}

async function checkLeg(run, name, trade, coordinator, completion) {
  assert(trade.policy?.version === 'owned-fleet/' + run.runId && trade.policy.allowSameOwner === false
    && trade.policy.maxTotalDebt === run.units && trade.policy.creditsPerOutputToken === 1, 'Wrong ring credit policy');
  const result = await verifyRecords({ trade, coordinatorKey: coordinator });
  assert(result.ok && result.attempts.length === 1 && result.holdReleaseVerified === 1, 'Record replay failed: ' + JSON.stringify(result));
  const attempt = trade.attempts[0], facts = result.attempts[0].facts;
  assert(attempt.requesterId === run.members[name] && facts.accounts?.requester === 'test-' + name
    && facts.stages.length === 1 && facts.stages[0].participantId === run.members[next(name)]
    && facts.stages[0].account === 'test-' + next(name) && facts.stages[0].paid === facts.debit
    && facts.status === 'settled' && facts.debit > 0 && facts.debit <= facts.maximum && facts.maximum <= run.units && facts.hold.remaining === 0,
  'The signed parties, amount or release differ from the ring');
  const signatures = await verifyReceipt(completion);
  assert(signatures.providerValid && signatures.consumerValid && completion.status === 'completed' && completion.cleanup === 'settled'
    && completion.consumer === run.members[name] && completion.provider === run.members[next(name)]
    && completion.jobHash === 'request:' + attempt.statement.attemptId && completion.model === run.model.id
    && completion.modelIdentity === run.model.identity && completion.adapterIdentities?.length === 0
    && completion.outputTokens === facts.debit, 'Completion signatures, identities or output count differ from this settlement');
  return { payer: name, payee: next(name), reservationId: attempt.reservationId, debit: facts.debit, maximum: facts.maximum,
    payout: facts.stages[0].paid, remainingHold: facts.hold.remaining, releaseSignedAt: facts.hold.signedAt };
}

async function verify(run) {
  assert(v.receipts && v.fingerprint, 'Supply the four records and independently pinned --fingerprint');
  const coordinator = await pinned(run), legs = [], balances = Object.fromEntries(names.map(name => [name, 0]));
  for (const name of names) {
    const bytes = await fs.readFile(path.join(v.receipts, name + '.json'));
    const completion = await fs.readFile(path.join(v.receipts, name + '.json.completion.json'));
    const leg = await checkLeg(run, name, JSON.parse(bytes), coordinator, JSON.parse(completion));
    if (legs.length) {
      assert(balances[name] >= leg.maximum, 'Prior ring earnings must fund the entire signed hold for this leg');
      assert(Date.parse(legs.at(-1).releaseSignedAt) <= Date.parse(leg.releaseSignedAt), 'Coordinator statements were signed out of ring order');
    }
    balances[name] -= leg.debit; balances[leg.payee] += leg.payout;
    legs.push({ ...leg, sha256: hash(bytes), completionSha256: hash(completion) });
  }
  assert.equal(new Set(legs.map(leg => leg.reservationId)).size, 4);
  console.log(JSON.stringify({ ok: true, administration: 'one-owner', scripted: run.scripted, verifierHost: os.hostname(),
    runId: run.runId, units: run.units, model: run.model.id, modelIdentity: run.model.identity, legs, balances }, null, 2));
}

if (op === 'setup') await setup();
else {
  const run = await read(local('run.json'));
  assert.equal(run.schema, 'reploid.owned-fleet-run/v1');
  if (op === 'verify') await verify(run);
  else if (op === 'serve' || op === 'spend') await role(run);
  else throw Error('Use setup, serve, spend or verify');
}
