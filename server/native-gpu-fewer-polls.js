/** Experimental (`--gpu-fewer-polls`), off unless the operator asks for it. While a GPU wait is pending, Dawn's Node module
 * (`webgpu` 0.6.2) checks for its result without a break: each check hands a new native function to the global
 * `setImmediate`. Collecting that garbage stopped split-model steps for hundreds of milliseconds on two Windows computers.
 * This lets such a check run at most once every `gapMs`. It never sleeps in between, because Windows woke a 1 ms timer
 * 12 to 13 ms late on average. Results do not depend on it.
 * Only an unnamed native function without arguments is held, one at a time, and it always runs. Every other caller goes
 * straight through. */
const isNativeCheck = callback => typeof callback === 'function' && callback.name === ''
  && /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(callback));

export function limitGpuPolls({ target = globalThis, gapMs = 0.1, now = () => performance.now() } = {}) {
  const { setImmediate: schedule, clearImmediate: clear } = target;
  let held = null, handle = null, turning = null, last = -Infinity;
  const release = () => { const check = held; held = null; handle = null; turning = null; return check; };
  const turn = () => {
    if (now() - last < gapMs) { turning = schedule(turn); return; }
    last = now();
    release()();
  };
  const limited = (callback, ...args) => {
    if (held || args.length > 0 || !isNativeCheck(callback)) return schedule(callback, ...args);
    held = callback; turning = schedule(turn); handle = turning;
    return handle;
  };
  // The immediate that turns the loop changes while a check is held; its caller only knows the first one.
  const cancel = immediate => {
    if (held && immediate === handle) { clear(turning); release(); } else clear(immediate);
  };
  // Keeps the original's name and its promisified form.
  target.setImmediate = Object.defineProperties(limited, Object.getOwnPropertyDescriptors(schedule));
  target.clearImmediate = cancel;
  /** Puts the originals back, unless someone replaced them meanwhile. A held check still runs. */
  return function restore() {
    if (target.setImmediate === limited) target.setImmediate = schedule;
    if (target.clearImmediate === cancel) target.clearImmediate = clear;
  };
}
