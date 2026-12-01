import { snapshotJson } from '../config/index.js';

export class ToolDispatchDenied extends Error {}

/** Configuration and host authorization are independent gates on every tool invocation.
 * @param {import('./engine-contracts.js').ToolRequest & {signal: AbortSignal, onStart?: () => void, activityId?: string, attempt?: number}} request
 */
export async function dispatchTool({ call, policy, listToolNames = () => [], authorize, execute, signal, instanceId, onStart, activityId, attempt }) {
  signal.throwIfAborted();
  if (!policy.tools.allowed.includes(call.name)
    && !(policy.tools.allowDynamic && listToolNames().includes(call.name))) {
    throw new ToolDispatchDenied(`Tool is not permitted by configuration: ${call.name}`);
  }
  const args = snapshotJson(call.args || {});
  if (typeof authorize !== 'function' || await authorize({ action: 'tool.execute', name: call.name, args,
    ...(instanceId ? { instanceId } : {}) }) !== true) throw new ToolDispatchDenied(`Host denied tool: ${call.name}`);
  signal.throwIfAborted();
  onStart?.();
  signal.throwIfAborted();
  const result = await execute(call.name, args, { signal, ...(activityId ? { activityId, attempt } : {}) });
  signal.throwIfAborted();
  return result;
}
