// @vitest-environment node
/**
 * What HTTP adds to the client API (server/inference-api.js with createInferenceClient): who may call it, whose runs they
 * reach, and what a lost or abandoned connection does. The behavior shared with the other hosts is in
 * client-api-contract.test.js. The requester here is a scripted participant; no mesh is involved.
 */
import http from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { createTextApi, TEXT_API_PATHS } from '../../server/text-api.js';
import { INFERENCE_API_PATHS } from '../../server/inference-api.js';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createInferenceClient, INFERENCE_HTTP_PATH } from '../../packages/reploid/src/inference/index.js';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

const model = { id: 'model', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler', availability: 'ready', providerIds: ['provider'] };
const messages = [{ role: 'user', content: 'private question' }];
const execution = { protection: 'plaintext', route: 'remote', participants: { kind: 'open' }, allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] };
const OTHER = 'https://other.example';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const collect = async (events, until = () => false) => {
  const seen = [];
  for await (const event of events) { seen.push(event); if (until(event)) break; }
  return seen.map(event => event.type === 'output.delta' ? event.text : event.type);
};

async function boot({ parts = ['one ', 'two'], gate = Promise.resolve(), authorize = async () => true, inference = {}, recipients = { kind: 'open', ids: [] }, ...ports } = {}) {
  const seen = { generated: 0, signals: [] };
  const participant = { ...ports, executionClass: 'public-pool', getState: () => ({ models: [model] }), async generate(request, controls) {
    seen.generated++; seen.signals.push(controls.signal);
    const { threadId, attemptId } = request;
    const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: ['peer:provider'] }));
    if (await controls.requestApproval({ threadId, attemptId, modelId: model.id, modelIdentity: model.identity, recipients: ['peer:provider'],
      privacyBinding, input: { messages: request.messages } }) !== true) throw new Error('Not approved');
    for (const [sequence, text] of parts.entries()) {
      if (sequence === parts.length - 1) {
        await Promise.race([gate, new Promise((_, reject) => { controls.signal.addEventListener('abort', () => reject(controls.signal.reason), { once: true }); })]);
      }
      controls.onDelta({ threadId, attemptId, sequence, text });
    }
    return { threadId, attemptId, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: parts.join(''),
      usage: { inputTokens: 7, outputTokens: parts.length }, execution: { stopReason: 'eos-token' } };
  } };
  const api = createTextApi({ participant, production: false, allowUnbilledTest: true, authorize, inference,
    authenticate: async req => /^Bearer (\w+)$/.test(req.headers.authorization || '') ? { subject: req.headers.authorization.slice(7) } : null,
    executionPolicyFor: () => createExecutionPolicy({ placement: 'network-allowed', recipients }) });
  const server = http.createServer(api.handle);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  cleanup.push(async () => { await api.close(); server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); }); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const client = (token = 'ann', options = {}) => createInferenceClient({ baseUrl, token, retryMs: [5, 5, 5], ...options });
  const post = (path, body, headers = {}) => fetch(`${baseUrl}${INFERENCE_HTTP_PATH}/${path}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ann', ...headers } });
  return { api, baseUrl, client, post, seen };
}
const start = async (client, requestId, options) => {
  const plan = await client.prepare({ model: { id: model.id, identity: model.identity }, execution });
  return client.run({ planId: plan.id, requestId, input: { messages } }, options);
};
/** A fetch whose run and attach streams break after `events` inference events, `times` times. */
function breaking(events, times) {
  const calls = [];
  return { calls, async fetch(url, options) {
    calls.push(url.split('/').at(-1));
    const response = await fetch(url, options);
    if (!response.headers.get('content-type')?.startsWith('text/event-stream') || times-- <= 0) return response;
    const frames = (async function* read() {
      let text = '';
      for await (const chunk of response.body) {
        const parts = (text + new TextDecoder().decode(chunk)).split('\n\n');
        text = parts.pop();
        yield* parts;
      }
    })();
    let left = events;
    return new Response(new ReadableStream({ async pull(controller) {
      if (left <= 0) { controller.error(new Error('connection lost')); await frames.return(); return; }
      const { value, done } = await frames.next();
      if (done) { controller.close(); return; }
      if (value.includes('event: inference')) left--;
      controller.enqueue(new TextEncoder().encode(`${value}\n\n`));
    } }, { highWaterMark: 0 }), { status: response.status, headers: response.headers });
  } };
}

it('keeps each caller to its own plans and runs, and answers for another caller\'s as for an unknown one', async () => {
  const gate = deferred(), { client, post, seen } = await boot({ gate: gate.promise });
  const ann = client('ann'), bob = client('bob');
  const run = await start(ann, 'shared-name');
  const unknown = { code: 'EXECUTION_RUN_UNKNOWN', status: 404 };
  await expect(bob.attach({ requestId: 'shared-name' })).rejects.toMatchObject(unknown);
  const asBob = { authorization: 'Bearer bob' };
  for (const [path, body] of [['cancel', { requestId: 'shared-name' }], ['approve', { requestId: 'shared-name', approvalId: 'x', approved: true }]]) {
    const refused = await post(path, body, asBob), missing = await post(path, { ...body, requestId: 'no-such-run' }, asBob);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual(await missing.json());
  }
  const plan = await ann.prepare({ model: { id: model.id, identity: model.identity }, execution });
  await expect(bob.run({ planId: plan.id, requestId: 'borrowed-plan', input: { messages } })).rejects.toMatchObject({ code: 'EXECUTION_PLAN_EXPIRED' });
  // The same id is free for another caller, and is a different run.
  const own = await start(bob, 'shared-name');
  expect(own.attemptId).not.toBe(run.attemptId);
  expect(seen.signals.map(signal => signal.aborted)).toEqual([false, false]);
  gate.resolve();
  expect(await Promise.all([run.result, own.result])).toMatchObject([{ status: 'completed' }, { status: 'completed' }]);
});

it('refuses callers without a credential, operations the operator denies, and malformed or oversized bodies', async () => {
  const denied = new Set(), { client, post, seen } = await boot({ authorize: async ({ action }) => !denied.has(action) });
  await expect(client(null).prepare({ model: { id: model.id, identity: model.identity }, execution })).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
  expect((await post('run', { planId: 'plan', requestId: 'typo', input: { messages }, aproval: 'caller' })).status).toBe(400);
  expect((await post('prepare', {}, { 'content-type': 'text/plain' })).status).toBe(415);
  denied.add('chat.execute');
  await expect(start(client(), 'denied')).rejects.toMatchObject({ code: 'permission_denied', status: 403 });
  expect(seen.generated).toBe(0);
  denied.clear(); denied.add('chat.disclose');
  const run = await start(client(), 'recipient-denied');
  expect(await collect(run.events)).toEqual(['failed']);
  expect(await run.result).toMatchObject({ status: 'failed', output: null, error: { message: 'Recipient disclosure denied' } });
  // A refused run frees its place: both places are usable again.
  denied.clear();
  expect(await (await start(client(), 'after')).result).toMatchObject({ status: 'completed' });
});

it('answers an oversized body as too large', async () => {
  const { post } = await boot();
  const refused = await post('prepare', { filler: 'x'.repeat(200_000) });
  expect(refused.status).toBe(413);
  expect((await refused.json()).error.code).toBe('too_large');
});

it('never starts a run its caller could not reach, when the caller loses its place while its body arrives', async () => {
  const { baseUrl, client, post, seen } = await boot({ gate: new Promise(() => {}) });
  const plan = await client().prepare({ model: { id: model.id, identity: model.identity }, execution });
  const body = JSON.stringify({ planId: plan.id, requestId: 'slow', input: { messages } });
  const status = new Promise((resolve, reject) => {
    const slow = http.request(`${baseUrl}${INFERENCE_HTTP_PATH}/run`, { method: 'POST', headers: { 'content-type': 'application/json',
      'content-length': body.length, authorization: 'Bearer ann' } }, res => { res.destroy(); resolve(res.statusCode); });
    slow.once('error', reject);
    slow.write(body.slice(0, 10));
    (async () => {
      await new Promise(done => { setTimeout(done, 20); });
      for (let index = 0; index < 64; index++) {
        await post('prepare', { model: { id: model.id, identity: model.identity }, execution }, { authorization: `Bearer other${index}` });
      }
      slow.end(body.slice(10));
    })().catch(reject);
  });
  expect(await status).toBe(409);
  expect(seen.generated).toBe(0);
});

it('stops a run that is still starting when the server closes', async () => {
  let api, closing = null, calls = 0;
  const booted = await boot({ gate: new Promise(() => {}), recipients: { kind: 'named', ids: ['peer:provider'] }, async hasNamedProvider() {
    // The second call is the check a run makes just before it is sent.
    if (++calls === 2) { closing = api.close(); await new Promise(resolve => { setTimeout(resolve, 10); }); }
    return true;
  } });
  ({ api } = booted);
  const starting = start(booted.client(), 'late').then(run => run.result).catch(() => null);
  await vi.waitFor(() => expect(closing).not.toBeNull());
  await closing;
  expect(booted.seen.signals.map(signal => signal.aborted)).toEqual(booted.seen.signals.map(() => true));
  await starting;
}, 10_000);

it('lists models only to a caller the operator lets list them', async () => {
  const { client, post } = await boot({ authorize: async ({ action }) => action !== 'models.list' });
  await expect(client().listModels()).rejects.toMatchObject({ status: 403 });
  expect((await post('models', { model: 'anything' })).status).toBe(400);
});

it('plans only for computers the operator allows', async () => {
  const planned = async (recipients, participants) => {
    const { client, seen } = await boot({ recipients });
    const request = { model: { id: model.id, identity: model.identity }, execution: { ...execution, participants } };
    const { capabilities } = await client().listCapabilities({ model: request.model, constraints: { participants } });
    const { status, code } = capabilities.find(row => row.protection === 'plaintext');
    const plan = await client().prepare(request).catch(error => error.code);
    expect(seen.generated).toBe(0);
    return { status, code, participants: plan.route?.participants ?? plan };
  };
  const named = ids => ({ kind: 'named', ids }), allowed = named(['peer:provider']);
  expect(await planned(allowed, { kind: 'open' })).toEqual({ status: 'available', code: null, participants: ['peer:provider'] });
  const refused = { status: 'unavailable', code: 'EXECUTION_ROUTE_UNAVAILABLE', participants: 'EXECUTION_ROUTE_UNAVAILABLE' };
  expect(await planned(allowed, named(['peer:other']))).toEqual(refused);
  expect(await planned({ kind: 'none', ids: [] }, { kind: 'open' })).toEqual(refused);
});

it('answers only listed browser origins and pages of this same server', async () => {
  const { baseUrl, post } = await boot({ inference: { origins: [OTHER] } });
  const body = { model: { id: model.id, identity: model.identity }, execution };
  const listed = await post('prepare', body, { origin: OTHER });
  expect(listed.status).toBe(200);
  expect(listed.headers.get('access-control-allow-origin')).toBe(OTHER);
  const preflight = await fetch(`${baseUrl}${INFERENCE_HTTP_PATH}/run`, { method: 'OPTIONS', headers: { origin: OTHER } });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('access-control-allow-headers')).toContain('authorization');
  const own = await post('prepare', body, { origin: baseUrl });
  expect(own.status).toBe(200);
  expect(own.headers.get('access-control-allow-origin')).toBeNull();
  for (const origin of ['https://unlisted.example', 'null']) {
    const refused = await post('prepare', body, { origin });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('access-control-allow-origin')).toBeNull();
  }
  expect(TEXT_API_PATHS).toEqual(expect.arrayContaining([...INFERENCE_API_PATHS]));
  await expect(boot({ inference: { origins: ['*'] } })).rejects.toThrow(/exact browser origins/);
});

it('survives lost connections without sending the request twice or repeating an event', async () => {
  const { client, seen } = await boot({ parts: ['a', 'b', 'c', 'd'] }), link = breaking(2, 2);
  const run = await start(client('ann', { fetch: link.fetch }), 'lossy');
  expect(await collect(run.events)).toEqual(['admitted', 'a', 'b', 'c', 'd', 'completed']);
  expect(await run.result).toMatchObject({ output: { text: 'abcd' } });
  expect(link.calls).toEqual(['prepare', 'run', 'attach', 'attach']);
  expect(seen.generated).toBe(1);
});

it('asks the caller again after a lost connection, and nothing is sent until they answer', async () => {
  const { client, seen } = await boot(), asked = [], answer = deferred();
  let streams = 0;
  // The first stream ends as soon as it opens, with the question still waiting.
  const lossy = async (url, options) => {
    const response = await fetch(url, options);
    if (url.endsWith('/run') && streams++ === 0) { await response.body.cancel(); return new Response('', { headers: { 'content-type': 'text/event-stream' } }); }
    return response;
  };
  const run = await start(client('ann', { fetch: lossy }), 'asked', { approve(preview, route) { asked.push([preview.recipients, route.participants]); return answer.promise; } });
  await vi.waitFor(() => expect(asked).toEqual([[['peer:provider'], ['peer:provider']]]));
  expect(seen.signals[0].aborted).toBe(false);
  answer.resolve(true);
  expect(await collect(run.events)).toEqual(['admitted', 'one ', 'two', 'completed']);
});

it('joins a request sent twice at once into one run, which either sender and an early cancel can reach', async () => {
  const allowed = deferred(), { client, post, seen } = await boot({ gate: new Promise(() => {}),
    authorize: async ({ action }) => { if (action === 'chat.execute') await allowed.promise; return true; } });
  const plan = await client().prepare({ model: { id: model.id, identity: model.identity }, execution });
  const other = await client().prepare({ model: { id: model.id, identity: model.identity }, execution });
  const send = planId => client().run({ planId, requestId: 'twice', input: { messages } });
  const both = [send(plan.id), send(plan.id)], mismatched = send(other.id);
  await new Promise(resolve => { setTimeout(resolve, 30); });
  allowed.resolve();
  await expect(mismatched).rejects.toMatchObject({ code: 'EXECUTION_REQUEST_INVALID' });
  const [first, second] = await Promise.all(both);
  expect(second.attemptId).toBe(first.attemptId);
  second.cancel();
  expect(await Promise.all([first.result, second.result])).toMatchObject([{ status: 'cancelled' }, { status: 'cancelled' }]);
  expect(seen.generated).toBe(1);

  const waiting = deferred(), early = await boot({ gate: new Promise(() => {}),
    authorize: async ({ action }) => { if (action === 'chat.execute') await waiting.promise; return true; } });
  const sending = start(early.client(), 'early');
  await new Promise(resolve => { setTimeout(resolve, 30); });
  const cancelling = early.post('cancel', { requestId: 'early' });
  waiting.resolve();
  expect((await cancelling).status).toBe(200);
  expect(await (await sending).result).toMatchObject({ status: 'cancelled' });
  expect((await post('cancel', { requestId: 'never-sent' })).status).toBe(404);
});

it('keeps trying while the server is unavailable, and stops at once when it is refused', async () => {
  const { client } = await boot({ parts: ['a', 'b', 'c'] });
  const answering = responses => {
    const link = breaking(2, 1), calls = [];
    return { calls, fetch: async (url, options) => {
      if (url.endsWith('/attach') && responses.length) { calls.push('attach'); return responses.shift(); }
      return link.fetch(url, options);
    } };
  };
  const unavailable = () => Response.json({ error: { code: 'unavailable', message: 'Restarting' } }, { status: 503 });
  const passing = answering([unavailable(), new Response('<html>', { status: 502 })]);
  expect(await collect((await start(client('ann', { fetch: passing.fetch }), 'comes-back')).events)).toEqual(['admitted', 'a', 'b', 'c', 'completed']);
  const page = () => new Response('<html>not here</html>', { status: 404 });
  const refused = answering([page(), page(), page()]);
  await expect((await start(client('ann', { fetch: refused.fetch }), 'refused')).result).rejects.toMatchObject({ status: 404 });
  expect(refused.calls).toHaveLength(1);
});

it('reports an answer over the output limit as failed, and stops the provider', async () => {
  const { client, seen } = await boot({ parts: ['x'.repeat(16001), 'never'], gate: new Promise(() => {}) });
  expect(await (await start(client(), 'too-much')).result).toMatchObject({ status: 'failed', output: null, error: { message: 'Output text limit exceeded' } });
  expect(seen.signals[0].aborted).toBe(true);
});

it('cancels a run no client comes back for, and a longer one at the time limit', async () => {
  const { post, client, seen } = await boot({ gate: new Promise(() => {}), inference: { detachMs: 40 } });
  const plan = await client().prepare({ model: { id: model.id, identity: model.identity }, execution });
  const response = await post('run', { planId: plan.id, requestId: 'abandoned', input: { messages } });
  await response.body.cancel();
  await vi.waitFor(() => expect(seen.signals[0]?.aborted).toBe(true));
  expect(seen.signals[0].reason.requesterStop).toBeUndefined();
  expect(await (await client().attach({ requestId: 'abandoned' })).result).toMatchObject({ status: 'cancelled', output: null });

  const bounded = await boot({ gate: new Promise(() => {}), inference: { runTimeoutMs: 40 } });
  expect(await (await start(bounded.client(), 'too-long')).result).toMatchObject({ status: 'cancelled', error: { message: expect.stringContaining('time limit') } });
});

it('marks the caller\'s own cancel as their stop, and frees their place', async () => {
  const { client, seen } = await boot({ gate: new Promise(() => {}) });
  const runs = [await start(client(), 'first'), await start(client(), 'second')];
  await expect(start(client(), 'third')).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
  await vi.waitFor(() => expect(seen.generated).toBe(2));
  runs[0].cancel();
  expect(await runs[0].result).toMatchObject({ status: 'cancelled' });
  expect(seen.signals[0].reason.requesterStop).toBe(true);
  const abort = new AbortController(), third = await start(client(), 'third', { signal: abort.signal });
  abort.abort();
  expect(await third.result).toMatchObject({ status: 'cancelled' });
});

it('says it does not know how a run ended when the server restarted or stays away', async () => {
  const first = await boot({ gate: new Promise(() => {}) }), second = await boot();
  let target = first.baseUrl, up = true;
  const moving = (url, options) => { if (!up) throw new TypeError('fetch failed'); return fetch(url.replace(first.baseUrl, target), options); };
  const client = first.client('ann', { fetch: moving });
  const run = await start(client, 'before-restart');
  const reading = collect(run.events);
  target = second.baseUrl;
  await first.api.close();
  // Closing ends the run itself, so its last event still arrives on the open connection.
  expect((await reading).at(-1)).toBe('cancelled');
  await expect(client.attach({ requestId: 'before-restart' })).rejects.toMatchObject({ code: 'EXECUTION_RUN_UNKNOWN' });

  const lossy = breaking(1, 1), away = second.client('ann', { fetch: (url, options) => { if (!up) throw new TypeError('fetch failed'); return lossy.fetch(url, options); } });
  const lost = await start(away, 'lost');
  up = false;
  await expect(lost.result).rejects.toThrow(/may still be running/);
  await expect(collect(lost.events)).rejects.toThrow(/may still be running/);
});

it('offers durable jobs only when the server holds a job host, through the same caller checks', async () => {
  const { openJobStore } = await import('../../server/jobs/job-store.js');
  const { createDurableJobs } = await import('../../server/jobs/durable-jobs.js');
  const { JOBS_API_PATHS, JOBS_HTTP_PATH } = await import('../../server/inference-api.js');
  const without = await boot();
  expect(await (await without.post('capabilities', {})).json()).not.toHaveProperty('durableJobs');
  expect((await fetch(`${without.baseUrl}${JOBS_HTTP_PATH}/read`, { method: 'POST', body: '{}',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ann' } })).status).toBe(404);

  const store = await openJobStore(':memory:');
  const handles = [];
  const jobs = createDurableJobs({ store, executor: { requesterId: 'key-a', validate: request => ({ text: String(request?.text) }),
    async prepare() { return { jobId: 'job-1', attemptId: 'attempt-1', expiresAt: Date.now() + 60_000, jobHash: 'h1', providerId: 'peer-b', envelope: { jobHash: 'h1' } }; },
    dispatch() { const handle = { settled: new Promise(() => {}), detach() {}, cancel() { handles.push('cancel'); } }; handles.push('job'); return handle; },
    withdraw() { throw Error('not used'); }, async verifyTerminal() { return false; } } });
  cleanup.push(() => { jobs.close(); store.close(); });
  const actions = [];
  const { baseUrl, post } = await boot({ inference: { jobs }, authorize: async check => { actions.push(check.action); return check.action !== 'jobs.read' || check.principal.subject !== 'eve'; } });
  const job = (operation, body, token = 'ann') => fetch(`${baseUrl}${JOBS_HTTP_PATH}/${operation}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
  expect(TEXT_API_PATHS).toEqual(expect.arrayContaining([...JOBS_API_PATHS]));
  expect(await (await post('capabilities', {})).json()).toMatchObject({ durableJobs: true });

  const submitted = await job('submit', { requestId: 'r1', request: { text: 'pack' } });
  expect(submitted.status).toBe(200);
  const snapshot = await submitted.json();
  expect(snapshot).toEqual({ jobId: 'job-1', attemptId: 'attempt-1', revision: 1, state: 'running', expiresAt: expect.any(Number) });
  expect(await (await job('submit', { requestId: 'r1', request: { text: 'other' } })).json()).toMatchObject({ error: { code: 'JOB_REQUEST_CONFLICT' } });
  expect((await job('submit', { requestId: 'r1', request: {}, extra: 1 })).status).toBe(400);
  expect(await (await job('read', {})).json()).toEqual({ jobs: [snapshot] });
  const foreign = await job('read', { jobId: 'job-1' }, 'bob'), missing = await job('read', { jobId: 'job-9' }, 'bob');
  expect([foreign.status, missing.status]).toEqual([404, 404]);
  expect(await foreign.json()).toEqual(await missing.json());
  expect((await job('read', {}, 'eve')).status).toBe(403);
  expect((await job('read', {})).status).toBe(200);
  expect((await job('cancel', { jobId: 'job-1', attemptId: 'attempt-0' })).status).toBe(409);
  expect(await (await job('cancel', { jobId: 'job-1', attemptId: 'attempt-1' })).json()).toMatchObject({ state: 'cancelling' });
  expect(handles).toEqual(['job', 'cancel']);
  expect(actions.filter(action => action.startsWith('jobs.'))).toContain('jobs.cancel');
  expect((await job('read', {}, '')).status).toBe(401);
  const asked = actions.length;
  expect((await job('submit', { requestId: 'bad id', request: { text: 'x' } })).status).toBe(400);
  expect((await job('read', { jobId: 7 })).status).toBe(400);
  expect(actions).toHaveLength(asked);
});
