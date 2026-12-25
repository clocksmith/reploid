/**
 * @reploid/core/inference over HTTP, for a page or program on another origin or machine. createInferenceClient
 * (packages/reploid/src/inference/http-client.js) is its other half; together they behave as the API does in-process.
 *
 * Fixed POST routes under INFERENCE_HTTP_PATH, so no request id appears in a URL: models, capabilities, prepare, run,
 * attach, approve and cancel. `run` and `attach` answer with server-sent events; a closed connection ends that reading, not the run.
 * Every caller has its own plans and runs: another caller's id is answered exactly as an unknown one.
 *
 * With `jobs` (server/jobs/durable-jobs.js), durable jobs under JOBS_HTTP_PATH: submit, read and cancel, through the same
 * origin check, authentication and authorization (jobs.submit, jobs.read, jobs.cancel), and capabilities says durableJobs.
 * Without it those routes do not exist and capabilities does not mention them.
 */
import { randomUUID } from 'node:crypto';
import { createHttpRequestOwner } from './http-request-owner.js';
import { createParticipantInference, servedWholeModel } from './participant-inference.js';
import { readBody, requesterAdmissionOf } from './text-requester.js';
import { EXECUTION_ERROR_STATUS } from './text-request-options.js';
import { fail, object, freeze } from './text-request-values.js';
import { canonicalPartitionJson } from '../packages/reploid/src/execution/index.js';
import { executionError, INFERENCE_HTTP_PATH, validateRunRequest } from '../packages/reploid/src/inference/index.js';
import policy from '../shared/config/partition-policy.json' with { type: 'json' };

const OPERATIONS = Object.freeze(['models', 'capabilities', 'prepare', 'run', 'attach', 'approve', 'cancel']);
export const INFERENCE_API_PATHS = Object.freeze(OPERATIONS.map(name => `${INFERENCE_HTTP_PATH}/${name}`));
const JOB_OPERATIONS = Object.freeze(['submit', 'read', 'cancel']);
export const JOBS_HTTP_PATH = '/v1/reploid/jobs';
export const JOBS_API_PATHS = Object.freeze(JOB_OPERATIONS.map(name => `${JOBS_HTTP_PATH}/${name}`));
const MAX_CALLERS = 64, MAX_RUNS_PER_CALLER = 32, MAX_OPEN_REQUESTS = 64, HEARTBEAT_MS = 15000;
const HTTP_CODES = { 400: 'invalid_request', 401: 'unauthorized', 403: 'permission_denied', 404: 'not_found', 405: 'method_not_allowed',
  408: 'timeout', 409: 'conflict', 413: 'too_large', 415: 'unsupported_media_type', 429: 'rate_limited', 503: 'unavailable', 507: 'storage_full' };

/** Exactly `keys`, so a misspelled field is refused instead of ignored. */
function fields(body, keys) {
  if (!object(body) || Object.keys(body).some(key => !keys.includes(key))) {
    throw executionError('EXECUTION_REQUEST_INVALID', keys.length ? `The body takes ${keys.join(', ')}` : 'The body takes no fields');
  }
  return body;
}
const unknownRun = () => executionError('EXECUTION_RUN_UNKNOWN', 'No run with this requestId is held here. Nothing was sent.');

/**
 * `origins` lists the other browser origins that may call this API; a page served by this same server always may.
 * A run with no reader for `detachMs` is cancelled, and none lasts longer than `runTimeoutMs`.
 */
export function createInferenceApi({ participant, authenticate, authorize, origins = [], detachMs = 60000, runTimeoutMs = policy.executionChannel.timeoutMs, jobs = null }) {
  if (!Array.isArray(origins) || !origins.every(origin => URL.canParse(origin) && new URL(origin).origin === origin)) throw Error('Inference API origins must be exact browser origins');
  if (![detachMs, runTimeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) throw Error('Inference API time limits must be positive integers');
  const requests = createHttpRequestOwner({ timeoutMs: policy.controlChannel.timeoutMs });
  const admitted = requesterAdmissionOf(participant);
  const callers = new Map(), active = new Set();
  const { maxOutputCharacters } = policy.inputLimits;
  const bounded = { ...participant, async generate(request, controls) {
    const result = await participant.generate(request, controls);
    if (result?.content?.length > maxOutputCharacters) throw Error('Output text limit exceeded');
    return result;
  } };

  const json = (res, status, body) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const refuse = (res, error) => {
    const status = EXECUTION_ERROR_STATUS[error?.code] ?? error?.status ?? 500;
    const code = Object.hasOwn(EXECUTION_ERROR_STATUS, error?.code ?? '') || /^JOB_[A-Z_]+$/.test(error?.code ?? '') ? error.code
      : HTTP_CODES[status] ?? 'unavailable';
    json(res, status, { error: { code, message: status >= 500 && !error.code && !error.status ? 'The request could not be completed' : String(error.message).slice(0, 1024) } });
  };

  /** Plans and runs belong to the authenticated subject that made them. */
  function callerOf(subject) {
    let caller = callers.get(subject);
    // The caller heard from longest ago is the first to go.
    if (caller) { callers.delete(subject); callers.set(subject, caller); }
    if (!caller) {
      if (callers.size >= MAX_CALLERS) {
        const idle = [...callers].find(([, value]) => ![...active].some(entry => entry.caller === value));
        if (!idle) throw fail(429, 'Too many callers have running requests');
        callers.delete(idle[0]);
      }
      caller = { subject, principal: freeze({ subject }), inference: createParticipantInference({ participant: bounded, maxRuns: MAX_RUNS_PER_CALLER }),
        plans: new Map(), entries: new Map() };
      callers.set(subject, caller);
    }
    return caller;
  }

  function checkOrigin(req, res) {
    const { origin } = req.headers;
    if (origin === undefined) return;
    res.setHeader('vary', 'Origin');
    if (origins.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
      res.setHeader('access-control-allow-private-network', 'true');
      return;
    }
    // A proxy may end TLS before this server, so only an encrypted connection here proves which scheme the page must have.
    const page = URL.canParse(origin) ? new URL(origin) : null;
    if (page?.host !== req.headers.host || req.socket?.encrypted && page.protocol !== 'https:') throw fail(403, 'This browser origin may not call this API');
  }

  const frame = (event, data, id = null) => `event: ${event}\n${id === null ? '' : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`;
  const ask = (res, approval) => !res.destroyed && !res.writableEnded && res.write(frame('approval', { approvalId: approval.id, preview: approval.preview, route: approval.route }));

  /** Write one run's events after event number `afterEvent`, until it ends or this connection does. */
  async function stream(entry, res, afterEvent = -1) {
    const { requestId, attemptId, planId } = entry.run;
    const events = entry.run.events[Symbol.asyncIterator]();
    const closed = res.destroyed ? Promise.resolve() : new Promise(resolve => { res.once('close', resolve); });
    closed.then(() => events.return());
    clearTimeout(entry.detached);
    entry.readers.add(res);
    const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': waiting\n\n'); }, HEARTBEAT_MS);
    try {
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      res.write(frame('run', { requestId, attemptId, planId }));
      if (entry.approval) ask(res, entry.approval);
      for (let index = 0; ; index++) {
        const { value, done } = await events.next();
        if (done || res.destroyed) break;
        if (index > afterEvent && !res.write(frame('inference', value, index))) {
          await Promise.race([new Promise(resolve => { res.once('drain', resolve); }), closed]);
        }
      }
      if (!res.destroyed) res.end();
    } finally {
      clearInterval(heartbeat);
      entry.readers.delete(res);
      if (!entry.readers.size && active.has(entry)) {
        entry.detached = setTimeout(() => entry.run.cancel(new Error('No client came back for this request')), detachMs);
        entry.detached.unref?.();
      }
    }
  }

  /** The operator's decision on the exact recipient, then the caller's own when it asked to make one. */
  async function approveDisclosure(entry, request, callerApproves, preview, route, signal) {
    preview = freeze(structuredClone(preview));
    const { model, attemptId, threadId, messages } = request;
    if (preview.threadId !== threadId || preview.attemptId !== attemptId || preview.modelId !== model.id || preview.modelIdentity !== model.identity
      || canonicalPartitionJson(preview.input?.messages ?? null) !== canonicalPartitionJson(messages)) throw fail(409, 'Disclosure preview differs from the admitted request');
    if (await authorize({ action: 'chat.disclose', principal: entry.caller.principal, request, preview, signal }) !== true) throw fail(403, 'Recipient disclosure denied');
    signal.throwIfAborted();
    if (!callerApproves) return true;
    return new Promise((resolve, reject) => {
      const stop = () => { entry.approval = null; reject(signal.reason); };
      signal.addEventListener('abort', stop, { once: true });
      entry.approval = { id: randomUUID(), preview, route, decide(approved) {
        signal.removeEventListener('abort', stop); entry.approval = null; resolve(approved);
      } };
      for (const res of entry.readers) ask(res, entry.approval);
    });
  }

  async function run(caller, body, signal) {
    const { approval, ...input } = fields(body, ['planId', 'requestId', 'input', 'approval']);
    if (approval !== undefined && approval !== 'caller') throw executionError('EXECUTION_REQUEST_INVALID', "approval is 'caller' or absent");
    const { planId, requestId, messages } = validateRunRequest(input);
    // The same request again joins its run, or is refused for the reason the API gives; it never starts a second one.
    const known = caller.entries.get(requestId);
    if (known) { await known.ready; await caller.inference.run(input); return known; }
    const pin = caller.plans.get(planId);
    const model = pin && servedWholeModel(participant, pin);
    if (pin && !model) throw executionError('EXECUTION_ROUTE_UNAVAILABLE', 'No ready provider serves this model. Nothing was sent.');
    if (JSON.stringify(messages).length > policy.inputLimits.maxInputCharacters) throw fail(400, 'Input text limit exceeded');
    if (admitted.size >= policy.inputLimits.maxConcurrentAttempts) throw fail(429, 'Requester admission unavailable');
    const attemptId = randomUUID().replaceAll('-', '');
    const ready = Promise.withResolvers();
    ready.promise.catch(() => {});
    // Every stop goes through one signal, so it also ends a wait for the caller's approval, and a start not yet sent.
    const stop = new AbortController();
    const entry = { caller, run: null, stop: reason => stop.abort(reason), ready: ready.promise, readers: new Set(), approval: null, detached: null };
    // The slot is held until the run ends, not until this connection does.
    // Both are taken before anything is awaited, so the same request sent twice at once finds this entry.
    admitted.add(entry);
    active.add(entry);
    caller.entries.set(requestId, entry);
    const settle = () => { admitted.delete(entry); active.delete(entry); clearTimeout(entry.detached); clearTimeout(entry.deadline); };
    try {
      // An unknown plan has no model to authorize; the API refuses it below.
      const request = model && freeze({ threadId: attemptId, attemptId, model: structuredClone(model), messages });
      if (request && await authorize({ action: 'chat.execute', principal: caller.principal, request, signal }) !== true) throw fail(403, 'Request execution denied');
      signal.throwIfAborted();
      let written = 0;
      const controls = { principal: caller.principal, onDelta({ text }) {
        written += text.length;
        if (written > maxOutputCharacters) throw Error('Output text limit exceeded');
      } };
      const started = await caller.inference.run(input, { context: { controls }, attemptId, signal: stop.signal,
        approve: (preview, route) => approveDisclosure(entry, request, approval === 'caller', preview, route, stop.signal) });
      entry.run = { ...started, cancel: entry.stop };
      entry.deadline = setTimeout(() => entry.run.cancel(new Error('The request reached this server\'s time limit')), runTimeoutMs);
      entry.deadline.unref?.();
      entry.run.result.finally(settle).catch(() => {});
      while (caller.entries.size > MAX_RUNS_PER_CALLER) {
        const ended = [...caller.entries].find(([, value]) => !active.has(value));
        if (!ended) break;
        caller.entries.delete(ended[0]);
      }
      ready.resolve();
      return entry;
    } catch (error) { settle(); caller.entries.delete(requestId); ready.reject(error); throw error; }
  }

  const entryOf = async (caller, requestId) => {
    const entry = typeof requestId === 'string' ? caller.entries.get(requestId) : null;
    await entry?.ready.catch(() => {});
    if (!entry?.run) throw unknownRun();
    return entry;
  };
  const listing = async (caller, signal) => {
    if (await authorize({ action: 'models.list', principal: caller.principal, signal }) !== true) throw fail(403, 'Model listing denied');
  };
  const operations = {
    async models(caller, body, res, signal) {
      fields(body, []);
      await listing(caller, signal);
      json(res, 200, await caller.inference.listModels({ signal, context: { controls: { principal: caller.principal } } }));
    },
    async capabilities(caller, body, res, signal) {
      await listing(caller, signal);
      const capabilities = await caller.inference.listCapabilities(body, { signal, context: { controls: { principal: caller.principal } } });
      json(res, 200, jobs ? { ...capabilities, durableJobs: true } : capabilities);
    },
    async prepare(caller, body, res, signal) {
      await listing(caller, signal);
      const plan = await caller.inference.prepare(body, { signal, context: { controls: { principal: caller.principal } } });
      caller.plans.set(plan.id, plan.route.model);
      while (caller.plans.size > MAX_RUNS_PER_CALLER) caller.plans.delete(caller.plans.keys().next().value);
      json(res, 200, plan);
    },
    run: async (caller, body, res, signal) => ({ entry: await run(caller, body, signal) }),
    async attach(caller, body) {
      const { requestId, afterEvent = -1 } = fields(body, ['requestId', 'afterEvent']);
      if (!Number.isSafeInteger(afterEvent) || afterEvent < -1) throw executionError('EXECUTION_REQUEST_INVALID', 'afterEvent must be an event number, or -1');
      return { entry: await entryOf(caller, requestId), afterEvent };
    },
    async approve(caller, body, res) {
      const { requestId, approvalId, approved } = fields(body, ['requestId', 'approvalId', 'approved']);
      if (typeof approved !== 'boolean') throw executionError('EXECUTION_REQUEST_INVALID', 'approved must be true or false');
      const { approval } = await entryOf(caller, requestId);
      if (!approval || approval.id !== approvalId) throw fail(409, 'This approval is no longer waiting');
      approval.decide(approved);
      json(res, 200, { requestId, approvalId, approved });
    },
    async cancel(caller, body, res) {
      const { requestId } = fields(body, ['requestId']);
      // The person's own stop: an accounted requester settles its hold instead of leaving the answer to be recovered.
      (await entryOf(caller, requestId)).run.cancel(Object.assign(new Error('Cancelled by the caller'), { requesterStop: true }));
      json(res, 200, { requestId, cancelling: true });
    }
  };

  // The job host checks each input before it asks for permission, and asks before it signs, keeps or sends anything.
  const permit = (caller, action, signal) => async details => {
    const allowed = await authorize({ action, principal: caller.principal, signal, ...details }) === true;
    signal.throwIfAborted();
    return allowed;
  };
  const jobOperations = jobs && {
    async 'jobs.submit'(caller, body, res, signal) {
      const { requestId, request } = fields(body, ['requestId', 'request']);
      json(res, 200, await jobs.submit(caller.subject, { requestId, request }, { permit: permit(caller, 'jobs.submit', signal) }));
    },
    async 'jobs.read'(caller, body, res, signal) {
      const { jobId } = fields(body, ['jobId']);
      json(res, 200, await jobs.read(caller.subject, jobId === undefined ? {} : { jobId }, { permit: permit(caller, 'jobs.read', signal) }));
    },
    // Stopping a job needs no new grant to spend; it needs only the right to cancel.
    async 'jobs.cancel'(caller, body, res, signal) {
      const { jobId, attemptId } = fields(body, ['jobId', 'attemptId']);
      json(res, 200, await jobs.cancel(caller.subject, { jobId, attemptId }, { permit: permit(caller, 'jobs.cancel', signal) }));
    }
  };
  const routeOf = pathname => OPERATIONS.find(name => `${INFERENCE_HTTP_PATH}/${name}` === pathname)
    ?? (jobs && JOB_OPERATIONS.includes(pathname.slice(JOBS_HTTP_PATH.length + 1)) && pathname.startsWith(`${JOBS_HTTP_PATH}/`)
      ? `jobs.${pathname.slice(JOBS_HTTP_PATH.length + 1)}` : undefined);

  async function handle(req, res) {
    let operation;
    try { operation = routeOf(new URL(req.url || '/', 'http://localhost').pathname); } catch { operation = null; }
    try {
      if (!operation) throw fail(404, 'Unsupported API route');
      checkOrigin(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      if (req.method !== 'POST') { res.setHeader('allow', 'POST, OPTIONS'); throw fail(405, 'Method not allowed; use POST'); }
      if (requests.closed) throw fail(503, 'Inference API is closed');
      if (requests.size >= MAX_OPEN_REQUESTS) throw fail(429, 'Too many open requests');
    } catch (error) { refuse(res, error); return; }
    const scope = requests.begin(req, res, { disconnectError: () => Error('HTTP client disconnected'), deadlineError: () => fail(408, 'Request deadline exceeded') });
    let reading = null;
    try {
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail(415, 'application/json required');
      const principal = await authenticate(req, { signal: scope.signal }); scope.signal.throwIfAborted();
      if (typeof principal?.subject !== 'string' || !principal.subject || principal.subject.length > 512) throw fail(401, 'Authentication required');
      const body = await readBody(req, scope.signal, value => value); scope.signal.throwIfAborted();
      // Only now: a caller found before its body arrived could lose its place meanwhile, and start a run it cannot reach.
      const caller = callerOf(principal.subject);
      reading = await (operations[operation] ?? jobOperations[operation])(caller, body, res, scope.signal);
    // Leaving an oversized body unread also ends the request, so an error with its own status comes before that reason.
    } catch (error) { refuse(res, scope.signal.aborted && !error?.status ? scope.signal.reason : error); }
    // Reading is not a request in progress: it has no deadline, and closing it does not cancel anything.
    finally { scope.finish(); }
    if (reading) await stream(reading.entry, res, reading.afterEvent);
  }

  return Object.freeze({
    handle,
    async close() {
      const running = [...active];
      for (const entry of running) entry.stop(new Error('Inference API closing'));
      await requests.close(() => Error('Inference API closing'), () => Error('Inference API cleanup remains unsettled'));
      await Promise.allSettled(running.map(entry => entry.run?.result));
    }
  });
}
