// An adapter check cannot measure free GPU memory or prove that a particular model will load.
import { untilAborted } from '../../../shared/vendor/reploid/cancellation.js';

const checking = Object.freeze({ status: 'checking', message: 'Checking whether this browser can run models…' });
const available = Object.freeze({ status: 'available', message: 'Graphics support is available. Each model still needs enough memory to run.' });
const unavailable = Object.freeze({ status: 'unavailable', message: 'This browser cannot run models here. You can still ask the network.' });
const unknown = Object.freeze({ status: 'unknown', message: 'Graphics support could not be checked. You can still ask the network, or reload to check again.' });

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
        return adapter ? available : unavailable;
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
