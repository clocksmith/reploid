/**
 * The inference API of a Node server, over HTTP: the same listModels, listCapabilities, prepare, run and attach as createInference,
 * with the same events, results and refusal codes (server/inference-api.js answers it).
 *
 * Losing the HTTP connection does not cancel a run. The client rejoins it at the event after the last one it read. When it
 * cannot, `events` and `result` end with an error, because how the run ended is not known here; `attach` can ask again.
 */
import { executionError } from '../chat/execution-policy.js';
import { validateAttachRequest, validateRunRequest } from './contract.js';
import { eventChannel } from './events.js';

export const INFERENCE_HTTP_PATH = '/v1/reploid/inference';
const MAX_HELD = 256;
const RETRY_MS = [100, 250, 500, 1000, 2000, 4000];
const TERMINAL = ['completed', 'cancelled', 'failed'];
const pause = ms => new Promise(resolve => { setTimeout(resolve, ms); });

/** The `event:`, `id:` and `data:` fields of each server-sent event in a response body. */
async function* serverEvents(body) {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const fields = Object.fromEntries(buffer.slice(0, end).split('\n').filter(line => line && !line.startsWith(':'))
          .map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trimStart()]));
        buffer = buffer.slice(end + 2);
        if (fields.data !== undefined) yield { event: fields.event ?? 'message', id: fields.id, data: JSON.parse(fields.data) };
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export function createInferenceClient({ baseUrl, token = null, fetch = (...args) => globalThis.fetch(...args), retryMs = RETRY_MS }) {
  const root = new URL(INFERENCE_HTTP_PATH, baseUrl).href;
  const runs = new Map();

  async function post(path, body, { signal } = {}) {
    signal?.throwIfAborted();
    const response = await fetch(`${root}/${path}`, { method: 'POST', body: JSON.stringify(body), ...(signal ? { signal } : {}),
      headers: { 'content-type': 'application/json', ...(token === null ? {} : { authorization: `Bearer ${token}` }) } });
    if (response.ok) return response;
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error?.message ?? `The server answered ${response.status}`), { code: error?.code ?? null, status: response.status });
  }
  const call = async (path, body, options) => (await post(path, body, options)).json();

  /** Read one run from `open()`, rejoining after a lost connection, until its last event. */
  function follow(requestId, open, { signal = null, approve = null } = {}) {
    const channel = eventChannel(), asked = new Set();
    let finish, fail, started, refuse, handle = null, position = -1;
    const result = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    result.catch(() => {});
    const ready = new Promise((resolve, reject) => { started = resolve; refuse = reject; });
    const cancel = () => { call('cancel', { requestId }).catch(() => {}); };
    const decide = async ({ approvalId, preview, route }) => {
      if (!approve || asked.has(approvalId)) return;
      asked.add(approvalId);
      let approved = false;
      try { approved = await approve(preview, route) === true; } catch { approved = false; }
      await call('approve', { requestId, approvalId, approved }).catch(() => { asked.delete(approvalId); });
    };
    const receive = ({ event, id, data }) => {
      if (event === 'run') {
        handle ??= Object.freeze({ ...data, events: channel.events, result, cancel });
        started({ handle, read: afterSequence => Object.freeze({ ...handle, events: channel.read(afterSequence) }) });
      } else if (event === 'approval') decide(data);
      else if (event === 'inference' && Number(id) > position) {
        position = Number(id);
        channel.push(data);
        if (TERMINAL.includes(data.type)) { channel.end(); finish(data.result); return true; }
      }
      return false;
    };
    const readAll = async response => {
      for await (const item of serverEvents(response.body)) if (receive(item)) return true;
      return false;
    };
    (async () => {
      let response = await open();
      for (let failures = 0; ;) {
        const before = position;
        try { if (await readAll(response)) return; } catch { /* The connection was lost; the run was not. */ }
        if (position > before) failures = 0;
        for (response = null; !response; failures++) {
          if (failures >= retryMs.length) throw new Error('Lost contact with the server. The request may still be running; attach to it again.');
          await pause(retryMs[failures]);
          try { response = await post('attach', { requestId, afterEvent: position }); }
          catch (error) {
            // No answer, a busy server or one that is restarting: try again. Any other answer is final.
            if (error.status && error.status !== 429 && error.status < 500) throw error;
          }
        }
      }
    })().catch(error => { refuse(error); fail(error); channel.end(error); }).finally(() => signal?.removeEventListener('abort', cancel));
    signal?.addEventListener('abort', cancel, { once: true });
    return ready;
  }

  function run(input, { signal, approve = null } = {}) {
    let validated;
    try { validated = validateRunRequest(input); } catch (error) { return Promise.reject(error); }
    const { planId, requestId, messages } = validated;
    const previous = runs.get(requestId);
    if (previous) {
      return previous.planId === planId ? previous.handle
        : Promise.reject(executionError('EXECUTION_REQUEST_INVALID', 'This requestId already ran a different plan. Nothing was sent.'));
    }
    while (runs.size >= MAX_HELD) runs.delete(runs.keys().next().value);
    const handle = follow(requestId, () => post('run', { planId, requestId, input: { messages }, ...(approve ? { approval: 'caller' } : {}) }, { signal }),
      { signal, approve }).then(value => value.handle);
    runs.set(requestId, { planId, handle });
    handle.catch(() => { runs.delete(requestId); });
    return handle;
  }

  return Object.freeze({
    listModels: options => call('models', {}, options),
    listCapabilities: (input = {}, options) => call('capabilities', input, options),
    prepare: (input, options) => call('prepare', input, options),
    run,
    async attach(input) {
      const { requestId, afterSequence } = validateAttachRequest(input);
      return (await follow(requestId, () => post('attach', { requestId }))).read(afterSequence);
    }
  });
}
