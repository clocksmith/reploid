/**
 * The signed client of the fleet credit service, for a browser or a native host. Each call is one signed
 * `reploid.fleet-service-request/v1` body from an enrolled computer key. The host supplies `send` (how a request
 * travels) and, when settlements must survive a restart, a `storage` port with `get(key)` and `set(key, value)`.
 * The native host wraps this with pinned TLS and a file outbox (server/fleet/service.js).
 */
import { canonicalize } from '../vendor/reploid/artifacts/canonical-json.js';
import { signAsParticipant } from '../vendor/reploid/artifacts/participant-proofs.js';

export const FLEET_SERVICE_REQUEST_SCHEMA = 'reploid.fleet-service-request/v1';
/** Credit refusals a caller can act on, with the HTTP status the text API answers with. */
export const SERVICE_CREDIT_REFUSAL_STATUS = Object.freeze({ SERVICE_CREDIT_INSUFFICIENT: 402, SERVICE_CREDIT_PENDING_LIMIT: 409 });

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const REQUEST_TIMEOUT_MS = 30000;
const assert = (condition, message) => { if (!condition) throw Error(message); };
const same = (a, b) => canonicalize(a) === canonicalize(b);

/** The service address a computer may sign requests to: HTTPS, or plain HTTP on this machine only. */
export function fleetServiceUrl(url) {
  const target = new URL(url);
  assert(target.protocol === 'https:' || target.protocol === 'http:' && LOOPBACK_HOSTS.includes(target.hostname),
    'Fleet service requires HTTPS or an owned loopback tunnel');
  return target;
}

/** Sign and retain the exact JSON bytes' value. Sparse arrays and non-finite numbers are
 * not valid evidence; object properties explicitly left undefined are omitted before signing. */
export function wireValue(value) {
  const visit = (item, array = false) => {
    assert(item !== undefined || !array, 'Undefined array entry in fleet evidence');
    assert(typeof item !== 'number' || Number.isFinite(item), 'Non-finite fleet value');
    if (Array.isArray(item)) for (let i = 0; i < item.length; i++) visit(item[i], true);
    else if (item && typeof item === 'object') for (const field of Object.values(item)) visit(field);
  };
  visit(value);
  return JSON.parse(JSON.stringify(value));
}

async function readFleetJson(response) {
  try { return await response.json(); }
  catch {
    const status = Number.isInteger(response.status) && response.status >= 400 ? response.status : 502;
    throw Object.assign(Error(`Fleet service answered ${response.status} with non-JSON body`),
      { code: 'FLEET_UNAVAILABLE', status });
  }
}

function fleetCallError(response, answer) {
  // A credit refusal keeps its stable code and quote, and the HTTP status the text API answers with.
  const refusal = Object.hasOwn(SERVICE_CREDIT_REFUSAL_STATUS, answer.refusal?.code ?? '') ? answer.refusal : null;
  return Object.assign(Error(answer.error || 'Fleet request failed'),
    { code: response.status === 400 ? 'FLEET_REJECTED' : 'FLEET_UNAVAILABLE',
      ...(refusal ? { creditRefusal: refusal, status: SERVICE_CREDIT_REFUSAL_STATUS[refusal.code] } : {}),
      ...(typeof answer.statementRefusal === 'string' ? { statementRefusal: answer.statementRefusal } : {}) });
}

function createTurnQueue() {
  let tail = Promise.resolve();
  return action => {
    const run = tail.then(action, action);
    tail = run.catch(() => { /* Caller observes rejection; keep subsequent operations running. */ });
    return run;
  };
}

export function createFleetServiceClient({ url, identity, send, now = Date.now, storage = null,
  randomId = () => globalThis.crypto.randomUUID() }) {
  fleetServiceUrl(url);
  assert(typeof send === 'function', 'Fleet service client requires a send port');
  assert(storage === null || typeof storage.get === 'function' && typeof storage.set === 'function',
    'Fleet service storage requires get and set');
  const call = async (operation, payload) => {
    payload = wireValue(payload);
    const body = { schema: FLEET_SERVICE_REQUEST_SCHEMA, participantId: identity.peerId, operation, payload, at: now(), nonce: randomId() };
    const signature = await signAsParticipant(identity, FLEET_SERVICE_REQUEST_SCHEMA, body);
    const response = await send(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, signature }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const answer = await readFleetJson(response);
    if (!response.ok || answer.error) throw fleetCallError(response, answer);
    return answer.result;
  };
  let writes = Promise.resolve();
  const serializeConsumer = createTurnQueue();
  const update = operation => {
    const result = writes.then(async () => {
      const rows = await storage.get('settlements') || [];
      await storage.set('settlements', operation(rows));
    });
    writes = result.catch(() => {}); return result;
  };
  const quarantine = async record => {
    // Invalid proof is retained for diagnosis, never retried as if a transient network failure.
    const key = `rejected:${record.operation}:${record.payload.id}`;
    await storage.set(key, record);
  };
  async function settle(id, evidence) {
    evidence = wireValue(evidence);
    if (storage) await update(rows => {
      const prior = rows.find(row => row.id === id);
      assert(!prior || same(prior.evidence, evidence), 'Conflicting pending settlement');
      return prior ? rows : [...rows, { id, evidence: structuredClone(evidence) }];
    });
    let result;
    try { result = await call('settle', { id, evidence }); }
    catch (error) {
      if (storage && error.code === 'FLEET_REJECTED') {
        await quarantine({ operation: 'settle', payload: { id, evidence }, error: error.message });
        await update(rows => rows.filter(row => row.id !== id));
      }
      throw error;
    }
    if (storage) await update(rows => rows.filter(row => row.id !== id));
    return result;
  }
  let recoveryWrites = Promise.resolve();
  const changeRecovery = task => {
    const run = recoveryWrites.then(async () => {
      if (!storage) return;
      await storage.set('recovery', task(await storage.get('recovery') || []));
    });
    recoveryWrites = run.catch(() => {}); return run;
  };
  async function recoverable(operation, payload) {
    payload = wireValue(payload);
    const key = JSON.stringify({ operation, payload });
    await changeRecovery(rows => rows.some(row => row.key === key) ? rows : [...rows, { key, operation, payload }]);
    let result;
    try { result = await call(operation, payload); }
    catch (error) {
      if (storage && error.code === 'FLEET_REJECTED') {
        await quarantine({ operation, payload, error: error.message });
        await changeRecovery(rows => rows.filter(row => row.key !== key));
      }
      throw error;
    }
    // Collected pieces are durable at the service. A fence remains retryable until final settlement.
    if (operation === 'collect' || result.status !== 'pending') await changeRecovery(rows => rows.filter(row => row.key !== key));
    return result;
  }
  async function reconcile({ activeIds = null } = {}) {
    await Promise.all([writes, recoveryWrites]);
    const pending = storage ? await storage.get('settlements') || [] : [], outcomes = [];
    for (const row of pending) {
      try { outcomes.push(await settle(row.id, row.evidence)); }
      catch (error) { outcomes.push({ id: row.id, status: 'pending', error: error.message }); }
    }
    const recovery = storage ? await storage.get('recovery') || [] : [];
    for (const row of recovery) {
      try { outcomes.push(await recoverable(row.operation, row.payload)); }
      catch (error) { outcomes.push({ id: row.payload.id, status: 'pending', error: error.message }); }
    }
    // Serialize reconcileMine against reserve/dispatch/abandonBeforeDispatch so an in-flight
    // empty catch-up can never reorder behind a newly reserved request.
    for (const row of await serializeConsumer(async () => {
      const active = typeof activeIds === 'function' ? activeIds() : activeIds;
      return Array.isArray(active) ? call('reconcileMine', { activeIds: active }) : [];
    })) if (!outcomes.some(value => value.id === row.id)) outcomes.push(row);
    const recovered = await call('recoverMine', {});
    return [...outcomes, ...recovered.filter(row => !outcomes.some(value => value.id === row.id))];
  }
  return { call, collect: (id, evidence) => recoverable('collect', { id, evidence }), fence: id => recoverable('fence', { id }),
    reserve: payload => serializeConsumer(() => call('reserve', payload)), dispatch: id => serializeConsumer(() => call('dispatch', { id })),
    settle, abandonBeforeDispatch: id => serializeConsumer(() => call('abandonBeforeDispatch', { id })),
    statement: () => call('statementMine', {}), reconcile };
}
