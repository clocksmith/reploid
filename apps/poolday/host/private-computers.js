/** A paired native host owns the private room, keys, placement and credit ledger.
 * Browser history remains here. Pairing is explicit and limited to this tab. */
import { requestExecutionPolicy, assertAvailableExecutionPolicy, bindExecutionRoute, executionError } from '../../../shared/vendor/reploid/chat/index.js';
import { abortable } from '../../../shared/vendor/reploid/cancellation.js';
import { verifyReceipt } from '../../../shared/vendor/reploid/artifacts/receipt.js';
import { hashJson, sha256Hex } from '../../../shared/vendor/reploid/artifacts/signatures.js';

const KEY = 'reploid.private-computers:v2';
const ROUTE_PROTOCOL = 'reploid.paired-route/v3';
const assert = (ok, message) => { if (!ok) throw Error(message); };
/** The first enrolled, complete paired route that binds under the request's policy, in the host's order. */
async function firstPairedBinding(input, selected, binding) {
  const { model } = input;
  for (const { route, selection } of selected.executionRoutes || []) {
    try {
      const enrolled = new Set([binding.requester.participantId, ...binding.computers.flatMap(row => row.participantIds)]);
      const expected = new Set([binding.requester.participantId, ...(selection.partition?.schema === 'reploid.partition-selection/v2'
        ? selection.partition.route.stages.map(stage => stage.participantId)
        : [route.route?.providerIdentity])]);
      assert([...expected].every(id => typeof id === 'string' && enrolled.has(id))
        && route.hops.length === expected.size
        && new Set(route.hops.map(hop => hop.recipient)).size === expected.size
        && route.hops.every(hop => hop.placement === 'remote' && expected.has(hop.recipient)), 'Paired route recipient set is incomplete or changed');
      assert(selection.id === model.id && selection.identity === model.identity, 'Paired route substituted the selected model');
      return await bindExecutionRoute({ ...input, model: selection }, route);
    } catch { /* This candidate does not meet the request requirements. */ }
  }
  return null;
}
/**
 * The provider's receipt that the paired host countersigned for a whole-model answer, under the name this page keeps it
 * (`execution.executionReceipt`, as on the public route); the host names it `execution.receipt`
 * (server/whole-model-requester.js), where this page keeps its inference receipt. Null when there is none, or when it
 * is not both parties' signature over this request and this answer: the host's word alone is not kept as a receipt.
 */
async function countersignedReceipt(result, { requesterId, recipients, model, messages }) {
  const receipt = result.execution?.receipt;
  if (!receipt || ![2, 3].includes(receipt.version)) return null;
  try {
    const signed = await verifyReceipt(receipt);
    const names = receipt.consumer === requesterId && receipt.provider !== requesterId && recipients.includes(receipt.provider)
      && receipt.model === model.id && receipt.modelIdentity === model.identity
      && JSON.stringify(receipt.adapterIdentities) === JSON.stringify(result.adapterIdentities || []);
    return signed.providerValid && signed.consumerValid && names && receipt.outputDigest === await sha256Hex(result.content)
      // As the host received them: what JSON carries.
      && receipt.inputDigest === await hashJson(JSON.parse(JSON.stringify(messages))) ? structuredClone(receipt) : null;
  } catch { return null; }
}
const adapterKeyOf = model => (model?.adapters || []).map(adapter => adapter.identity);

function validateBridgeTarget(url, token) {
  const target = new URL(url);
  const cleanPath = target.pathname.replace(/\/+$/, '');
  const loopback = target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname);
  const httpsBridge = target.protocol === 'https:' && Boolean(target.hostname);
  assert((loopback || httpsBridge) && !target.username && !target.password && !target.search && !target.hash
    && (cleanPath === '' || (/^\/[A-Za-z0-9/_-]+$/.test(cleanPath) && !cleanPath.includes('//')
      && !cleanPath.split('/').some(part => part === '.' || part === '..'))),
  'Use the HTTPS or local address from your native Reploid host');
  assert(typeof token === 'string' && token.length >= 32 && token.length <= 256, 'Enter the pairing secret from your native host');
  return { url: target.origin + cleanPath, token, loopback };
}

function projectPrivateModels(snapshot, connected, accountVerified) {
  if (!accountVerified) return [];
  return (snapshot?.models || []).map(model => {
    const adapterIds = adapterKeyOf(model);
    const ready = connected && snapshot?.privacyProtocol === ROUTE_PROTOCOL && model.executionRoutes?.length;
    return {
      ...model,
      selectionId: adapterIds.length ? `private:${snapshot.requester.participantId}:${model.id}:${adapterIds.join(',')}` : `private:${snapshot.requester.participantId}:${model.id}`,
      source: undefined,
      engine: model.engine || 'dopplerx',
      fleet: { poolIdentity: snapshot.poolIdentity, requester: snapshot.requester },
      networkAvailability: ready ? model.availability : 'unavailable',
      availability: ready ? model.availability : 'unavailable',
      localReady: false, localCached: false, providerIds: []
    };
  });
}

function resolveBridgeConnection(url, token, { accountKeyId = null, source = accountKeyId ? 'self-serve' : 'manual' } = {}) {
  const resolvedKey = typeof accountKeyId === 'string' && accountKeyId ? accountKeyId : null;
  const resolvedSource = source === 'self-serve' && resolvedKey ? 'self-serve' : 'manual';
  return { ...validateBridgeTarget(url, token), source: resolvedSource, accountKeyId: resolvedSource === 'self-serve' ? resolvedKey : null };
}

function assertValidBridgeState(value, previousSnapshot) {
  assert(value.schema === 'reploid.fleet-browser/v1' && value.poolIdentity && Array.isArray(value.models) && Array.isArray(value.computers), 'Invalid private host state');
  assert(value.privacyProtocol === ROUTE_PROTOCOL, 'Paired execution requires current exact-route preflight. Update the native host.');
  assert(!previousSnapshot || value.poolIdentity === previousSnapshot.poolIdentity, 'Private enrollment changed. Disconnect and reconnect to review it.');
}

function serializeBridgeTarget(target) {
  return JSON.stringify({ url: target.url, token: target.token, source: target.source, ...(target.accountKeyId ? { accountKeyId: target.accountKeyId } : {}) });
}

function isAllowedBridgeRequester(snapshot, allowedParticipantIds) {
  if (!Array.isArray(allowedParticipantIds)) return true;
  const requesterId = snapshot?.requester?.participantId ?? null;
  return Boolean(requesterId && allowedParticipantIds.includes(requesterId));
}

async function verifyRestoredSelfServeBridge({ getState, activeKeyId, allowedParticipantIds, setAllowed, refreshUnverified, disconnect, markVerified }) {
  const initial = getState();
  if (!initial.connection || initial.connection.source !== 'self-serve') return;
  if (!activeKeyId || initial.connection.accountKeyId !== activeKeyId) { await disconnect(); return; }
  setAllowed(allowedParticipantIds);
  if (!initial.snapshot) await refreshUnverified();
  const after = getState();
  if (after.closed || after.epoch !== initial.epoch || after.connection !== initial.connection) return;
  if (!after.snapshot) return;
  if (!isAllowedBridgeRequester(after.snapshot, allowedParticipantIds)) { await disconnect(); return; }
  markVerified();
}

function restoreSavedBridge(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) || 'null');
    if (!saved) return { connection: null, verified: true };
    if (saved.source === 'manual') return { connection: { ...validateBridgeTarget(saved.url, saved.token), source: 'manual', accountKeyId: null }, verified: true };
    if (saved.source === 'self-serve' && typeof saved.accountKeyId === 'string' && saved.accountKeyId) {
      return { connection: { ...validateBridgeTarget(saved.url, saved.token), source: 'self-serve', accountKeyId: saved.accountKeyId }, verified: false };
    }
    storage?.removeItem(KEY);
  } catch { /* An invalid saved pairing grants nothing. */ }
  return { connection: null, verified: true };
}

async function executeBridgeRefresh({ getState, setBusy, setSnapshot, setError, call, disconnect, onChange, allowUnverified }) {
  const start = getState();
  if (!start.connection || start.busy || start.closed) return;
  if (start.connection.source === 'self-serve' && !start.accountVerified && !allowUnverified) return;
  const { epoch: version, connection: target } = start;
  setBusy(true);
  try {
    const value = await (await call('/state', {}, AbortSignal.timeout(10000), target)).json();
    assertValidBridgeState(value, getState().snapshot);
    const current = getState();
    if (version !== current.epoch || current.connection !== target) return;
    if (target.source === 'self-serve' && !isAllowedBridgeRequester(value, current.allowedParticipants)) { await disconnect(); return; }
    setSnapshot(value);
  } catch (cause) { if (version === getState().epoch) setError(cause.message); }
  finally { if (version === getState().epoch) { setBusy(false); onChange(); } }
}

function finalizeBridgeConnect({ after, version, target, isStillValid, getAllowedParticipantIds, setAllowed, abortConnect, commitConnect, onChange }) {
  if (after.closed || version !== after.epoch || after.connection !== target) return;
  if (isStillValid && !isStillValid()) { abortConnect(); onChange(); return; }
  if (after.error || !after.snapshot) { const reason = after.error || 'Private host did not respond'; abortConnect(); throw Error(reason); }
  if (target.source === 'self-serve') {
    const latestAllowed = getAllowedParticipantIds ? getAllowedParticipantIds() : after.allowedParticipants;
    if (Array.isArray(latestAllowed)) setAllowed(latestAllowed);
    if (!isAllowedBridgeRequester(after.snapshot, latestAllowed)) { abortConnect(); onChange(); return; }
  }
  commitConnect(target);
}

async function executeBridgeConnect({ url, token, options, getState, beginConnect, setAllowed, runRefresh, abortConnect, commitConnect, onChange }) {
  const { closed, activeSize } = getState();
  assert(!closed && !activeSize, closed ? 'Private computers are closed' : 'Stop active private requests before reconnecting');
  const { allowedParticipantIds = null, getAllowedParticipantIds = null, isStillValid = null } = options;
  if (isStillValid && !isStillValid()) return;
  const target = resolveBridgeConnection(url, token, options);
  const initialAllowed = getAllowedParticipantIds ? getAllowedParticipantIds() : allowedParticipantIds;
  const allowed = target.source === 'self-serve' && Array.isArray(initialAllowed) ? [...initialAllowed] : null;
  const version = beginConnect(target, allowed);
  await runRefresh({ allowUnverified: true });
  finalizeBridgeConnect({ after: getState(), version, target, isStillValid, getAllowedParticipantIds, setAllowed, abortConnect, commitConnect, onChange });
}

export function createPrivateComputers({ storage = globalThis.sessionStorage, fetchImpl = globalThis.fetch, onChange = () => {} } = {}) {
  let connection = null, snapshot = null, error = '', busy = false, closed = false, epoch = 0, accountVerified = true, allowedParticipants = null;
  const active = new Map();
  const call = async (route, body = {}, signal = AbortSignal.timeout(10000), target = connection) => {
    assert(target, 'Connect your private computers first');
    const response = await fetchImpl(target.url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.token}` },
      body: JSON.stringify(body), signal, credentials: 'omit', redirect: 'error',
      ...(target.loopback ? { targetAddressSpace: 'loopback' } : {}) });
    if (!response.ok) throw Error((await response.json()).error || 'Private host did not respond');
    return response;
  };
  const state = () => ({
    connected: !!connection && !!snapshot && !error && accountVerified,
    connecting: busy,
    error,
    source: connection?.source ?? null,
    accountKeyId: connection?.accountKeyId ?? null,
    accountVerified,
    ...snapshot
  });
  const disconnect = async () => {
    epoch++; for (const controller of active.values()) controller.abort();
    connection = null; snapshot = null; busy = false; error = ''; accountVerified = true; allowedParticipants = null;
    storage?.removeItem(KEY); onChange();
  };
  const readInternal = () => ({ closed, epoch, connection, snapshot, error, busy, accountVerified, allowedParticipants, activeSize: active.size });
  const runRefresh = ({ allowUnverified = false } = {}) => executeBridgeRefresh({
    getState: readInternal, setBusy: v => { busy = v; }, setSnapshot: v => { snapshot = v; error = ''; },
    setError: v => { error = v; }, call, disconnect, onChange, allowUnverified
  });
  const abortConnect = () => { connection = null; snapshot = null; allowedParticipants = null; accountVerified = true; };
  const refresh = () => runRefresh({ allowUnverified: false });
  const models = () => projectPrivateModels(snapshot, state().connected, accountVerified);
  const timer = setInterval(() => { if (accountVerified) void refresh(); }, 5000); timer.unref?.();
  const restored = restoreSavedBridge(storage);
  connection = restored.connection; accountVerified = restored.verified;
  if (connection && accountVerified) void refresh();
  return { state, models, refresh,
    authorizeAccountKey: (activeKeyId, { allowedParticipantIds = null } = {}) => verifyRestoredSelfServeBridge({
      getState: readInternal, activeKeyId, allowedParticipantIds,
      setAllowed: next => { allowedParticipants = Array.isArray(next) ? [...next] : null; },
      refreshUnverified: () => runRefresh({ allowUnverified: true }), disconnect,
      markVerified: () => { if (!accountVerified) { accountVerified = true; onChange(); } }
    }),
    connect: (url, token, options = {}) => executeBridgeConnect({
      url, token, options, getState: readInternal, runRefresh, abortConnect, onChange,
      setAllowed: next => { allowedParticipants = [...next]; },
      beginConnect: (target, allowed) => { connection = target; snapshot = null; error = ''; busy = false; allowedParticipants = allowed; accountVerified = target.source !== 'self-serve'; return ++epoch; },
      commitConnect: target => { accountVerified = true; storage?.setItem(KEY, serializeBridgeTarget(target)); onChange(); }
    }),
    disconnect,
    async receipt(id) { return (await call('/receipt', { id })).json(); },
    /**
     * One request's signed settlement records with the ledger's record of it (`serviceCredit.id` names the request).
     * Saved as `receipt.json`, it is what scripts/settlement/verify-trade.js checks. Its `label` is `signed-records`
     * or `no-verifiable-receipt`; nothing here decides or recomputes an amount.
     */
    /** One request's signed settlement records; `format: 'records'` is the records-only file for an outsider. */
    async tradeRecords(id, { format } = {}) { return (await call('/trade', { id, ...(format ? { format } : {}) })).json(); },
    async accounts() { return (await call('/accounts')).json(); },
    /** This requester's own account statement, checkable offline with server/fleet/credit-statement.js. */
    async statement() { return (await call('/statement')).json(); },
    async recover(input, signal = AbortSignal.timeout(30000)) {
      const target = connection, version = epoch, stateAtSend = snapshot;
      assert(state().connected && stateAtSend.privacyProtocol === ROUTE_PROTOCOL, 'Current paired route required for recovery');
      const original = structuredClone(input);
      const binding = original.privacyBinding;
      const route = binding?.route;
      assert(route?.hops?.some(hop => hop.placement === 'remote' && hop.recipient === stateAtSend.requester.participantId),
        'Original recovery binding must cover this coordinator');
      const model = { id: route.modelId, identity: route.modelIdentity, adapters: route.adapterIdentities.map(identity => ({ identity })) };
      const checked = await bindExecutionRoute({ model, privacy: binding.policy }, route);
      assert(binding.policyId === checked.policyId && binding.routeId === checked.routeId && binding.schema === checked.schema,
        'Original recovery binding is not current');
      signal.throwIfAborted();
      assert(version === epoch && target === connection && stateAtSend.poolIdentity === snapshot?.poolIdentity
        && stateAtSend.requester.participantId === snapshot?.requester?.participantId, 'Pairing changed before recovery');
      return (await call('/recover', { ...original, privacyBinding: checked, poolIdentity: stateAtSend.poolIdentity }, signal, target)).json();
    },
    /** The paired route `execute` would bind, described for an inference plan. Sends nothing to the host. */
    async describeRoute(request) {
      const input = structuredClone(request);
      const selected = models().find(model => model.selectionId === input.model.selectionId && model.identity === input.model.identity);
      if (!state().connected || !selected || input.model.fleet?.poolIdentity !== snapshot.poolIdentity || snapshot.privacyProtocol !== ROUTE_PROTOCOL) {
        throw executionError('EXECUTION_ROUTE_UNAVAILABLE', 'This private pool is unavailable or has changed. Nothing was sent.');
      }
      input.privacy = assertAvailableExecutionPolicy(requestExecutionPolicy(input));
      const bound = await firstPairedBinding(input, selected, snapshot);
      if (!bound) throw executionError('EXECUTION_ROUTE_UNAVAILABLE', 'No paired route satisfies this execution policy. Nothing was sent.');
      return { shape: bound.route.backend === 'doppler-partition-plaintext/v1' ? 'split' : 'remote', backend: bound.route.backend,
        participants: bound.route.hops.map(hop => hop.recipient), selection: 'all',
        // The host's credit terms cap one answer; without accepted terms the charge cannot be capped and the route is refused.
        maxCharge: selected.creditCap ? { kind: 'capped', maximum: selected.creditCap.maximum, unit: selected.creditCap.unit,
          ...(selected.creditCap.adapterFee ? { adapterFee: structuredClone(selected.creditCap.adapterFee) } : {}) } : undefined };
    },
    async execute(request, controls) {
      assert(!closed, 'Private computers are closed');
      const input = structuredClone(request), target = connection, version = epoch;
      const selected = models().find(model => model.selectionId === input.model.selectionId && model.identity === input.model.identity);
      assert(state().connected && selected && input.model.fleet.poolIdentity === snapshot.poolIdentity, 'This private pool is unavailable or has changed');
      assert(input.permissions?.sharingScope !== 'local' && input.permissions?.executionLocation !== 'local', 'This request permits only local execution');
      input.privacy = assertAvailableExecutionPolicy(requestExecutionPolicy(input));
      const binding = structuredClone(snapshot), { threadId, attemptId, model, messages } = input;
      assert(!active.has(attemptId), 'Private attempt is already active');
      const controller = new AbortController(), signal = AbortSignal.any([controls.signal, controller.signal]);
      const assertCurrent = () => {
        signal.throwIfAborted();
        assert(!closed && version === epoch && connection === target
          && snapshot?.poolIdentity === binding.poolIdentity
          && snapshot?.requester?.participantId === binding.requester.participantId,
        'Private pairing changed. Retry starts a new authorized attempt.');
      };
      assert(binding.privacyProtocol === ROUTE_PROTOCOL, 'Paired execution requires current exact-route preflight');
      const privacyBinding = await firstPairedBinding(input, selected, binding);
      assert(privacyBinding, 'No paired route satisfies this execution policy; nothing was sent');
      const recipients = privacyBinding.route.hops.map(hop => hop.recipient);
      const publicNames = Object.fromEntries(binding.computers.flatMap(row => row.participantIds.map(id => [id, row.name])));
      let placement = { privateDelegation: { poolIdentity: binding.poolIdentity, computers: publicNames }, serviceCredit: { status: 'pending' } };
      // UTC step times from Send to the first character, so a slow first answer says which leg took the time.
      const timeline = [{ step: 'route-checks', at: Date.now(), clock: 'browser' }];
      const mark = step => timeline.push({ step, at: Date.now(), clock: 'browser' });
      let reader, dispatched = false;
      const cancel = () => {
        if (dispatched) void call('/cancel', { attemptId }, AbortSignal.timeout(10000), target).catch(() => {});
      };
      // Pending authorization belongs to this pairing too. Stop/close must cancel it
      // before a late approval can disclose anything to the captured host.
      active.set(attemptId, controller);
      signal.addEventListener('abort', cancel, { once: true });
      const adapterIds = adapterKeyOf(model);
      try {
        const approved = await abortable(() => controls.requestApproval({ id: crypto.randomUUID(), threadId, attemptId,
          peerId: binding.requester.participantId, recipientIdentity: binding.requester.participantId,
          operation: 'generate', disclosure: 'public', modelId: model.id, modelIdentity: model.identity, adapterIdentities: adapterIds,
          ...(selected.creditCap ? { creditCap: structuredClone(selected.creditCap) } : {}),
          engine: selected.engine || 'dopplerx',
          expiresAt: Date.now() + 30000, input: { messages: structuredClone(messages) },
          privateDelegation: structuredClone(placement.privateDelegation), privacyBinding,
          inputRecipients: recipients }), signal);
        assert(approved === true, 'Private execution was not allowed');
        assertCurrent();
        // Approval can take time. Re-read metadata, never prompt content, before leaving
        // the browser. The receiving bridge checks the same route again before dispatch.
        const current = await (await call('/state', {}, signal, target)).json();
        assert(current.privacyProtocol === ROUTE_PROTOCOL && current.poolIdentity === binding.poolIdentity
          && current.requester?.participantId === binding.requester.participantId, 'Paired execution route changed; nothing was sent');
        const ready = current.models?.find(candidate => candidate.id === model.id && candidate.identity === model.identity
          && JSON.stringify(adapterKeyOf(candidate)) === JSON.stringify(adapterIds)
          && ['ready', 'busy'].includes(candidate.availability));
        let unchanged = false;
        for (const { selection, route } of ready?.executionRoutes || []) {
          try {
            const checked = await bindExecutionRoute({ ...input, model: selection }, route);
            if (checked.routeId === privacyBinding.routeId) { unchanged = true; break; }
          } catch { /* The candidate does not satisfy the original policy. */ }
        }
        assert(unchanged, 'Paired execution route changed; nothing was sent');
        assertCurrent();
        controls.onState({ threadId, attemptId, status: 'queued', execution: structuredClone(placement) });
        assertCurrent();
        dispatched = true;
        mark('sent-to-host');
        const response = await call('/generate', { privacy: input.privacy, privacyBinding,
          model: { id: model.id, identity: model.identity, ...(adapterIds.length ? { adapterIdentities: adapterIds } : {}) },
          ...(selected.creditCap?.adapterFee ? { acceptedAdapterFee: structuredClone(selected.creditCap.adapterFee) } : {}),
          poolIdentity: binding.poolIdentity, threadId, attemptId, messages,
          // The person may require, for this request, a contributor that signs the settlement records: refused before any hold otherwise.
          ...(input.verifiableCharge === 'required' ? { verifiableCharge: 'required' } : {}) }, signal, target);
        assertCurrent();
        reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '', sequence = 0, result = null;
        for (;;) {
          const chunk = await reader.read();
          assertCurrent();
          buffer += decoder.decode(chunk.value, { stream: !chunk.done });
          assert(buffer.length <= 8 * 1024 * 1024, 'Private response record exceeds limit');
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            assertCurrent();
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (!line) continue;
            const event = JSON.parse(line);
            if (event.timing) {
              // The host's clock for its own steps; this browser's clock for the rest. Diagnostic only.
              if (typeof event.timing.step === 'string' && event.timing.step.length <= 64 && Number.isFinite(event.timing.at)
                && timeline.length < 32) timeline.push({ step: event.timing.step, at: event.timing.at, clock: 'host' });
              continue;
            }
            if (event.execution) {
              placement = { ...placement, ...event.execution };
              controls.onState({ threadId, attemptId, status: event.status || 'queued', execution: structuredClone(placement) });
            }
            if (event.error) {
              const error = Error(event.error), outcome = event.disconnect;
              // A request the host refused before dispatch (for example too few credits) left nothing to settle;
              // say so rather than leaving its credit record pending.
              error.serviceCredit = event.serviceCredit || (outcome?.dispatched === false && outcome.finished
                ? { id: outcome.reservationId, status: outcome.finished.status, charge: 0, outputTokens: 0, settledAt: outcome.finished.settledAt }
                : undefined);
              // An unsettled dispatched request keeps its hold; the host's outcome record says how much.
              if (error.serviceCredit && typeof error.serviceCredit.settledAt !== 'number' && Number.isSafeInteger(outcome?.unknown?.heldCredits)) {
                error.serviceCredit = { ...error.serviceCredit, heldCredits: outcome.unknown.heldCredits };
              }
              throw error;
            }
            if (event.delta !== undefined) {
              assertCurrent();
              const text = typeof event.delta === 'string' ? event.delta : event.delta.text;
              assert(typeof text === 'string', 'Invalid private output');
              if (sequence === 0) mark('first-delta-received');
              controls.onDelta({ threadId, attemptId, sequence: sequence++, text });
            }
            if (event.result) { assert(!result, 'Duplicate private completion'); result = event.result; }
          }
          if (chunk.done) break;
        }
        assertCurrent();
        assert(result && !buffer.trim(), 'Connection interrupted; outcome unknown. Check service credits before retrying.');
        assert(result.modelIdentity === model.identity && (result.modelId ?? result.model) === model.id, 'Private response model changed');
        const executionReceipt = await countersignedReceipt(result, { requesterId: binding.requester.participantId, recipients, model, messages });
        // Only the receipt verified here is kept under this name.
        const { executionReceipt: _stated, ...answer } = result, { executionReceipt: _alsoStated, ...hostExecution } = result.execution ?? {};
        return { ...answer, threadId, attemptId, modelId: model.id, adapterIdentities: result.adapterIdentities || adapterIds,
          execution: { ...hostExecution, engine: result.execution?.engine || selected.engine || 'dopplerx', ...(executionReceipt ? { executionReceipt } : {}), provider: 'peer', peerId: result.execution?.providerIdentity || result.execution?.peerId,
            stopReason: result.execution?.stopReason ?? result.execution?.completion?.stopReason,
            ...(result.execution?.admission || placement.admission ? { admission: result.execution?.admission ?? placement.admission } : {}),
            privateDelegation: placement.privateDelegation, serviceCredit: result.serviceCredit, timeline: structuredClone(timeline) } };
      } catch (error) {
        if (dispatched && !closed && version === epoch) controls.onState({ threadId, attemptId, status: 'executing', execution: {
          ...placement, serviceCredit: error.serviceCredit || placement.serviceCredit, timeline: structuredClone(timeline) } });
        throw error;
      } finally {
        reader?.releaseLock(); signal.removeEventListener('abort', cancel); active.delete(attemptId); void refresh();
      }
    },
    close() { closed = true; epoch++; clearInterval(timer); for (const controller of active.values()) controller.abort(); }
  };
}
