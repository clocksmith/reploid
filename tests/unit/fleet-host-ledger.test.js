// @vitest-environment node
// One real native host against a scripted ledger. The host opens no GPU, joins no room and runs no model: only what it
// does with the ledger's answers is under test.
import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createAttemptEvidenceSigner } from '../../packages/reploid/src/mesh/partitions/partition-attempt-evidence.js';
import { POLICY, createParties, runAttempt } from '../../scripts/settlement/scenario.js';
import { pinnedCoordinatorKey } from '../../scripts/settlement/trade.js';
import { coordinatorFor } from '../../server/fleet/coordinator-key.js';
import { openComputerIdentity, openFleetNativeHost } from '../../server/fleet/native-host.js';
import { signSettlementStatement } from '../../server/fleet/settlement-statement.js';
import { signSettlementTerms } from '../../packages/reploid/src/settlement/index.js';
import { openTradeRecordStore } from '../../server/fleet/trade-record-store.js';

const MODEL = { id: 'qwen-test', identity: 'sha256:' + 'c'.repeat(64) };
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** A host whose ledger answers each operation with `ledger[operation](payload)`; the list operations default to empty. */
async function hostWithLedger(configuration = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-host-ledger-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const ledger = { providerOpenMine: () => [], reconcileMine: () => [], recoverMine: () => [] }, calls = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { operation, payload } = JSON.parse(Buffer.concat(chunks));
    calls.push(operation);
    try { response.end(JSON.stringify({ result: await ledger[operation](payload) })); }
    catch (error) { response.writeHead(400); response.end(JSON.stringify({ error: ledger[operation] ? error.message : 'Unknown fleet operation' })); }
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  cleanups.push(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const identityFile = path.join(root, 'identity.json'), roomTokenFile = path.join(root, 'room.secret');
  const identity = await openComputerIdentity(identityFile);
  await fs.writeFile(roomTokenFile, '0123456789abcdef0123456789abcdef', { mode: 0o600 });
  const host = await openFleetNativeHost({ configuration: { schema: 'reploid.fleet-native/v1', computerId: 'laptop', name: 'Laptop', identityFile,
    roomId: 'fleet-private-test', roomTokenFile, serviceUrl: `http://127.0.0.1:${server.address().port}/v1/fleet`, maxOutputTokens: 48,
    models: [{ mode: 'whole-model', model: MODEL }], ...configuration },
  loadRtc: async () => ({ RTCPeerConnection: class {}, RTCSessionDescription: class {}, RTCIceCandidate: class {} }),
  loadSocket: async () => ({ WebSocket: class {} }), loadGpu: async () => ({ globals: {}, create: () => ({}) }) });
  cleanups.push(() => host.close());
  return { host, ledger, calls, identity, root };
}

it('inspecting a request whose hold expired keeps the output this requester acknowledged', async () => {
  const { host, ledger, identity } = await hostWithLedger();
  const id = `service:${identity.peerId}:expired-1`, messages = [{ role: 'user', content: 'test' }];
  const binding = { id, executionId: 'expired-1', consumer: identity.peerId, mode: 'partition', model: { ...MODEL, adapterIdentities: [] },
    inputDigest: await hashJson(messages), maximum: 48, createdAt: 1, providers: [{ participantId: 'peer:' + 'a'.repeat(24), weight: 1 }] };
  ledger.request = () => ({ id, state: 'closing', binding });
  ledger.recover = () => ({ id, status: 'pending', heldCredits: 48, acknowledgedOutputTokens: 3, awaitingStages: [0] });
  const recovered = await host.recoverAccountedGeneration({ reservationId: id, messages }, { signal: new AbortController().signal });
  expect(recovered).toMatchObject({ status: 'unresolved', outcome: { acknowledged: { acknowledgedOutputTokens: 3 } } });

  ledger.request = () => ({ id, state: 'settled', binding, outcome: { id, status: 'expired', reason: 'stage-unclaimed-after-window', charge: 0, outputTokens: 0, settledAt: 2 } });
  expect(await host.inspectOutcome(id)).toMatchObject({ finished: { status: 'expired', charge: 0, outputTokens: 0 },
    acknowledged: { acknowledgedOutputTokens: 3 } });

  // A request that did complete still takes its count from the ledger.
  ledger.request = () => ({ id, state: 'settled', binding, outcome: { id, charge: 5, outputTokens: 5, settledAt: 3 } });
  expect(await host.inspectOutcome(id)).toMatchObject({ finished: { status: 'completed' }, acknowledged: { acknowledgedOutputTokens: 5 } });
});

/** A host that holds one finished reservation's signed records, its ledger's coordinator, and a statement signer for it. */
async function hostWithTrade({ pinned = true } = {}) {
  const parties = await createParties(2), a = await runAttempt(parties, { weights: [1, 3] });
  const coordinator = await coordinatorFor(await createSigningIdentity({ algorithm: 'Ed25519' }));
  const opened = await hostWithLedger(pinned ? { ledgerCoordinatorKey: coordinator.publicKey } : {});
  const store = await openTradeRecordStore({ directory: path.join(opened.root, 'trade-records') });
  await store.save({ reservationId: a.reservationId, role: 'requester', records: [...new Set(a.all())], policy: POLICY });
  opened.ledger.trace = () => ({ reservationId: a.reservationId, charge: 15, held: 0, state: 'settled', journalByAccount: [],
    participants: [{ participantId: parties.requester.peerId, accountId: 'owner-0' }, { participantId: parties.stages[0].peerId, accountId: 'owner-1' }] });
  const sign = ({ signer = coordinator.signer, terms = a.terms } = {}) => signSettlementStatement({ signer, terms,
    settlementRules: 'reploid.settlement-replay/v3', status: 'settled', debit: 15, payouts: [{ account: 'owner-1', amount: 15 }], hold: { placed: a.terms.maximum, remaining: 0 } });
  const statementFile = async change => {
    const directory = path.join(opened.root, 'trade-records'), [name] = (await fs.readdir(directory)).filter(file => file.endsWith('.json') && !file.startsWith('.'));
    const value = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
    await fs.writeFile(path.join(directory, name), JSON.stringify(change(value)));
  };
  const stored = async () => (await store.read(a.reservationId)).statement;
  return { ...opened, a, parties, sign, stored, statementFile, id: a.reservationId };
}

it('keeps a settlement statement that verifies, names this trade and is by the pinned ledger key, and asks for it once', async () => {
  const { host, ledger, calls, sign, stored, id } = await hostWithTrade();
  const good = await sign();
  ledger.settlementStatement = () => ({ statement: good });
  const receipt = await host.tradeRecords(id);
  expect(receipt.statement).toEqual(good);
  expect(receipt.statementProblem).toBeUndefined();
  expect(await stored()).toEqual(good);
  expect((await host.tradeRecords(id, { format: 'records' })).attempts[0].statement).toEqual(good);
  expect(calls.filter(operation => operation === 'settlementStatement')).toHaveLength(1);
});

it.each([
  ['a changed amount', ({ good }) => ({ ...good, debit: 1 }), 'statement-signature-invalid'],
  ['no statement at all', () => undefined, 'statement-malformed'],
  ['another reservation', async ({ sign }) => sign({ terms: (await runAttempt(await createParties(2), { tag: 'other', weights: [1, 3] })).terms }), 'statement-other-reservation'],
  ['terms this host does not hold', async ({ sign, a, parties }) => sign({ terms: await signSettlementTerms({
    signer: createAttemptEvidenceSigner({ identity: parties.requester, now: () => Date.parse(a.terms.notBefore) }), identity: a.identity, reservationId: a.reservationId,
    policy: POLICY, maxOutputTokens: 8, weights: [1, 3], notBefore: Date.parse(a.terms.notBefore), deadline: Date.parse(a.terms.deadline) }) }), 'statement-other-records'],
  ['a key that is not the ledger\'s', async ({ sign }) => sign({ signer: (await coordinatorFor(await createSigningIdentity({ algorithm: 'Ed25519' }))).signer }), 'statement-other-coordinator']
])('never stores or exports a settlement statement with %s', async (_name, change, problem) => {
  const trade = await hostWithTrade(), good = await trade.sign(), bad = await change({ ...trade, good });
  trade.ledger.settlementStatement = () => ({ statement: bad });
  const receipt = await trade.host.tradeRecords(trade.id);
  expect(receipt).toMatchObject({ statement: null, statementProblem: problem });
  expect(await trade.stored()).toBeNull();
  const records = await trade.host.tradeRecords(trade.id, { format: 'records' });
  expect(records.attempts[0].statement).toBeUndefined();
  expect(records.label).toContain(`no coordinator statement (${problem})`);
  // Nothing refused is sticky: the ledger's real statement is taken when it comes.
  trade.ledger.settlementStatement = () => ({ statement: good });
  expect((await trade.host.tradeRecords(trade.id)).statement).toEqual(good);
  expect(await trade.stored()).toEqual(good);
});

it('verifies a stored settlement statement when it reads it, and replaces one that does not verify', async () => {
  const { host, ledger, sign, stored, statementFile, id } = await hostWithTrade();
  const good = await sign();
  await statementFile(value => ({ ...value, statement: { ...good, debit: 1 } }));
  ledger.settlementStatement = () => { throw Error('Unknown fleet operation'); };
  expect(await host.tradeRecords(id)).toMatchObject({ statement: null, statementProblem: 'statement-signature-invalid' });
  ledger.settlementStatement = () => ({ statement: good });
  expect((await host.tradeRecords(id)).statement).toEqual(good);
  expect(await stored()).toEqual(good);
});

it('verifies a settlement statement but not whose key it is when this host pins no ledger key', async () => {
  const { host, ledger, sign, stored, statementFile, id } = await hostWithTrade({ pinned: false });
  const good = await sign();
  ledger.settlementStatement = () => ({ statement: { ...good, debit: 1 } });
  expect(await host.tradeRecords(id)).toMatchObject({ statement: null, statementProblem: 'statement-signature-invalid' });
  expect(await stored()).toBeNull();
  ledger.settlementStatement = () => ({ statement: good });
  expect((await host.tradeRecords(id)).statement).toEqual(good);
  expect(await stored()).toEqual(good);
  await statementFile(value => ({ ...value, statement: { ...good, reservationId: 'another' } }));
  expect((await host.tradeRecords(id)).statement).not.toMatchObject({ reservationId: 'another' });
  // The ledger's own refusal stays the more useful answer.
  await statementFile(value => ({ ...value, statement: null }));
  ledger.settlementStatement = () => { throw Error('Unknown fleet operation'); };
  expect(await host.tradeRecords(id)).toMatchObject({ statement: null, statementProblem: 'ledger-predates-statements' });
});

it('refuses a pinned ledger key whose ID does not derive from it', async () => {
  const { publicKey } = await coordinatorFor(await createSigningIdentity({ algorithm: 'Ed25519' }));
  await expect(hostWithLedger({ ledgerCoordinatorKey: { ...publicKey, coordinatorId: 'peer:' + 'a'.repeat(24) } })).rejects.toThrow('ledgerCoordinatorKey');
});

it('a trade host pins the ledger key it first saw and never replaces it with another the ledger publishes later', async () => {
  const [first, second] = await Promise.all([0, 1].map(async () => (await coordinatorFor(await createSigningIdentity({ algorithm: 'Ed25519' }))).publicKey));
  const service = 'https://ledger.example/v1/fleet';
  expect(pinnedCoordinatorKey({ service, published: first })).toEqual({ key: first, changed: false });
  expect(pinnedCoordinatorKey({ service, published: null })).toEqual({ key: null, changed: false });
  const prior = { serviceUrl: service, ledgerCoordinatorKey: first };
  expect(pinnedCoordinatorKey({ prior, service, published: first })).toEqual({ key: first, changed: false });
  expect(pinnedCoordinatorKey({ prior, service, published: second })).toEqual({ key: first, changed: true });
  expect(pinnedCoordinatorKey({ prior, service, published: null })).toEqual({ key: first, changed: false });
  expect(pinnedCoordinatorKey({ prior, service: 'https://other.example/v1/fleet', published: second })).toEqual({ key: second, changed: false });
});
