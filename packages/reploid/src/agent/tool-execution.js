import { isRetryableToolError } from './tool-retry.js';
import { dispatchTool, ToolDispatchDenied } from './tool-dispatch.js';
import { snapshotJson } from '../config/index.js';
import { notifyObservers } from '../observation.js';
import { describeToolActivity } from './tool-activity.js';

const now = () => globalThis.performance.now();

function retryBudget(request) {
  const maxRetries = request.retry?.maxRetries ?? 0;
  const delayMs = request.retry?.delayMs ?? 0;
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || !Number.isFinite(delayMs) || delayMs < 0) {
    throw new TypeError('Invalid tool retry budget');
  }
  return { maxRetries, delayMs };
}

/** One authorized dispatch. Only a refusal at the authorization boundary is a denial. */
async function executeAttempt(request, control, { invoke, signal, aborted, onStart }) {
  let entered = false;
  try {
    const value = await invoke(() => dispatchTool({ ...request, ...control, signal: signal(), onStart() {
      entered = true;
      onStart();
    } }));
    signal();
    return { status: 'completed', value };
  } catch (error) {
    if (aborted()) throw error;
    return { status: !entered && error instanceof ToolDispatchDenied ? 'denied' : 'failed', error };
  }
}

/** Retry and observe one logical tool call for the life of the engine. */
export function createToolExecution({ signal, invoke, delay, record, onToolActivity, aborted }) {
  let sequence = 0;
  let callNumber = 0;
  let engineId;
  const observeCall = call => {
    engineId ??= globalThis.crypto.randomUUID();
    const identity = { activityId: `${engineId}:${++callNumber}`, name: call.name, callId: call.id ?? null };
    const observe = (phase, attempt = 0, duration = null, value = null) => {
      if (!onToolActivity) return;
      const event = { ...identity, sequence: ++sequence, phase, attempt, duration,
        args: phase === 'requested' ? describeToolActivity(call.args) : null,
        output: describeToolActivity(value) };
      notifyObservers([onToolActivity], () => snapshotJson(event));
    };
    observe('requested');
    return { identity, observe };
  };
  const skip = (call, reason) => {
    signal();
    observeCall(call).observe('skipped', 0, null, reason);
  };
  const tool = async request => {
    signal();
    const start = now();
    const { maxRetries, delayMs } = retryBudget(request);
    const { identity, observe } = observeCall(request.call);
    let attempt = 0;
    try {
      for (attempt = 1; attempt <= maxRetries + 1; attempt++) {
        signal();
        const outcome = await executeAttempt(request, { activityId: identity.activityId, attempt },
          { invoke, signal, aborted, onStart() {
            record('tool.started', { ...identity, attempt });
            observe('running', attempt);
          } });
        const duration = now() - start;
        record(`tool.${outcome.status}`, { ...identity, attempt, duration });
        if (outcome.status === 'failed' && attempt <= maxRetries && isRetryableToolError(outcome.error)) {
          observe('retrying', attempt, duration);
          await delay(delayMs * attempt);
        } else {
          const observed = outcome.error instanceof Error ? outcome.error.message : outcome.value ?? outcome.error;
          observe(outcome.status === 'completed' ? 'returned' : outcome.status, attempt, duration, observed);
          return { ...outcome, duration, activityId: identity.activityId };
        }
      }
    } catch (error) {
      if (aborted()) {
        const duration = now() - start;
        record('tool.cancelled', { ...identity, attempt, duration });
        observe('cancelled', attempt, duration);
      }
      throw error;
    }
    throw new Error('Invalid tool retry budget');
  };
  return { tool, skip };
}
