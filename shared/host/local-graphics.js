// An adapter check cannot measure free GPU memory or prove that a particular model will load.
import { untilAborted } from '../../packages/reploid/src/cancellation.js';

const checking = Object.freeze({ status: 'checking', message: 'Checking whether this browser can run models…' });
const available = Object.freeze({ status: 'available', message: 'Graphics support is available. Each model still needs enough memory to run.' });
const unavailable = Object.freeze({ status: 'unavailable', message: 'This browser cannot run models here. You can still ask the network.' });
const unknown = Object.freeze({ status: 'unknown', message: 'Graphics support could not be checked. You can still ask the network, or reload to check again.' });

/** The largest single table this GPU binds, in bytes, or null when the adapter does not say. */
function bindingLimit(adapter) {
  const { maxStorageBufferBindingSize: binding, maxBufferSize: buffer } = adapter.limits ?? {};
  // A buffer size alone says nothing about the binding, which is often smaller.
  return Number.isFinite(binding) ? Math.min(binding, Number.isFinite(buffer) ? buffer : binding) : null;
}

export const graphicsPending = graphics => !graphics || graphics.status === 'checking';

/** Whether this computer can run the model in a tab: true, false, or null while its limits are not known. Only a model
 * with a table Doppler cannot split states `largestBindingBytes`, and only a large one `tab.minMemoryGiB`
 * (chat-models.json). A browser that does not report the computer's memory is refused such a model. */
export function graphicsAccepts(model, graphics) {
  if (Number.isFinite(model?.tab?.minMemoryGiB)) {
    if (graphics?.status !== 'available') return null;
    if (!(graphics.memoryGiB >= model.tab.minMemoryGiB)) return false;
  }
  if (!Number.isFinite(model?.largestBindingBytes)) return true;
  return Number.isFinite(graphics?.maxBindingBytes) ? model.largestBindingBytes <= graphics.maxBindingBytes : null;
}

export const bindingLimitNotice = (modelName = 'This model') => `${modelName} exceeds this computer’s GPU limit. Choose another model or computer.`;

/** Why `graphicsAccepts` refused the model on this computer. */
export const refusalNotice = (model, graphics) => Number.isFinite(model?.tab?.minMemoryGiB) && !(graphics?.memoryGiB >= model.tab.minMemoryGiB)
  ? `${model.name} needs a computer with ${model.tab.minMemoryGiB} GB of memory or more. Choose another model or computer.` : bindingLimitNotice(model?.name);

export function createLocalGraphicsCheck(capabilities, changed) {
  let result = null, pending = null;
  return {
    snapshot: () => result,
    check() {
      if (pending) return pending;
      result = checking;
      pending = Promise.resolve().then(async () => {
        const support = capabilities();
        if (!support.gpu) return unavailable;
        const adapter = await untilAborted(support.checkGpu(), AbortSignal.timeout(5000));
        return adapter ? Object.freeze({ ...available, maxBindingBytes: bindingLimit(adapter),
          memoryGiB: Number.isFinite(support.memoryGiB) ? support.memoryGiB : null }) : unavailable;
      }).catch(() => unknown).then(value => {
        result = value;
        changed();
        return value;
      });
      changed();
      return pending;
    },
  };
}
