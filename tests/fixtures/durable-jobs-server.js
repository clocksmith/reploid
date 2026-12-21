/**
 * A Node server for browser acceptance of durable Pack jobs: the real text API with jobs composed by
 * openDurablePackJobs, and one scripted provider on an in-memory bus running the synthetic Pack session. No model,
 * no GPU, no network beyond loopback. It serves a blank page on its own origin, so the pages call the API same-origin.
 *
 *   node tests/fixtures/durable-jobs-server.js   prints {"port":N} once listening
 *
 * Test-only routes: GET /fixture/request gives a fresh signed-job request for the provider; POST /fixture/release lets
 * the provider's held step go. The provider holds after its first update until released.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTextApi } from '../../server/text-api.js';
import { openDurablePackJobs } from '../../server/jobs/compose.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createPackPeerProvider } from '../../apps/poolday/pool/peer-pack-provider.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from './peer-pack-operation.js';

const registry = createPackOperationRegistry();
const f = await operationFixture('generate', registry);
let release = () => {};
f.alter(events => (async function* () {
  yield events[0];
  await new Promise(resolve => { release = resolve; });
  yield* events.slice(1);
})());

const toServer = new Set(), toProvider = new Set();
const serverBus = { subscribe(fn) { toServer.add(fn); return () => toServer.delete(fn); },
  async send(message) { for (const fn of toProvider) fn(structuredClone(message)); } };
const providerBus = { subscribe(fn) { toProvider.add(fn); return () => toProvider.delete(fn); },
  async send(message) { for (const fn of toServer) fn(structuredClone(message)); } };
const providerIdentity = await packPeerIdentity();
const journal = new Map();
const provider = createPackPeerProvider({ identity: providerIdentity, bus: providerBus, models: [f.model], executor: f.executor, registry,
  authorize: () => true, onError: error => console.error('provider:', error.message), journal: {
    async claim(value, owner) {
      const key = `${value.jobId}:${value.attemptId}`, prior = journal.get(key);
      const record = prior || { ...value, owner, status: 'accepted', updates: [] };
      journal.set(key, record);
      return { created: !prior, record: structuredClone(record) };
    },
    async markRunning(value) { journal.get(`${value.jobId}:${value.attemptId}`).status = 'running'; },
    async append(value, owner, message) { const record = journal.get(`${value.jobId}:${value.attemptId}`); record.updates.push(structuredClone(message)); record.status = message.body.status; },
    async cancel(value, owner) { const key = `${value.jobId}:${value.attemptId}`; journal.set(key, { ...value, owner, updates: [], ...journal.get(key), status: 'cancelled' }); },
    close() {}
  } });

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-durable-jobs-'));
const durable = await openDurablePackJobs({ directory, bus: serverBus, models: [f.model], registry,
  onError: error => console.error('jobs:', error.message) });
const api = createTextApi({ participant: { executionClass: 'public-pool', getState: () => ({ models: [] }), async generate() { throw new Error('not used'); } },
  production: false, allowUnbilledTest: true, inference: { jobs: durable.jobs }, authorize: async () => true,
  authenticate: async req => /^Bearer (\w+)$/.test(req.headers.authorization || '') ? { subject: req.headers.authorization.slice(7) } : null,
  executionPolicyFor: () => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) });

const limits = { maxInputBytes: 10000, maxOutputBytes: 10000, maxStreamBytes: 200000, maxEvents: 32, maxJobMs: 30000 };
async function freshRequest() {
  const advert = await provider.createAdvert({ limits, capabilities: await operationCapabilities(f.model), expiresAt: Date.now() + 30000 });
  return { advert, model: f.model, input: f.input, options: f.options, limits: { ...limits, deadlineAt: Date.now() + 30000 },
    consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] },
    comparisonPolicy: f.policy, reference: f.output, resources: operationResources };
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>jobs</title>'); return; }
  if (req.method === 'GET' && req.url === '/fixture/request') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(await freshRequest())); return; }
  if (req.method === 'POST' && req.url === '/fixture/release') { release(); res.writeHead(204); res.end(); return; }
  api.handle(req, res);
});
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port, requesterId: durable.requesterId })));
const stop = async () => {
  server.closeAllConnections(); server.close();
  await api.close(); durable.close(); await provider.close();
  await fs.rm(directory, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGTERM', stop); process.on('SIGINT', stop);
