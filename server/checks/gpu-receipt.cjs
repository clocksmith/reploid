/**
 * Preloaded into every Node process of a check (NODE_OPTIONS): writes down the GPU adapter that process really opened,
 * how much work it submitted and saw finish, and how the process ended. It watches the native WebGPU module as Node
 * loads it, so it needs nothing from the code under test. A process that is killed leaves its last counts and no exit.
 * It records what honest code did; code that wants to can write these files itself.
 */
const fs = require('node:fs');
const path = require('node:path');

const directory = process.env.REPLOID_GPU_RECEIPTS;
const EVERY_MS = 250;

/** The script this process runs, from the folder it started in, whatever links led there; null for none. */
function scriptName() {
  try { return path.relative(fs.realpathSync(process.cwd()), fs.realpathSync(process.argv[1])).split(path.sep).join('/'); } catch { return null; }
}

function watch({ GPUAdapter, GPUQueue }) {
  const file = path.join(directory, `${process.pid}-${process.hrtime.bigint()}.jsonl`);
  const write = event => { try { fs.appendFileSync(file, `${JSON.stringify(event)}\n`); } catch { /* The check has ended and its folder is gone. */ } };
  const script = scriptName();
  let submitted = 0, finished = 0, asked = false, written = '';
  const count = () => {
    const now = `${submitted}/${finished}`;
    if (now !== written) { written = now; write({ submitted, finished }); }
  };
  const { requestDevice } = GPUAdapter.prototype, { submit } = GPUQueue.prototype;
  GPUAdapter.prototype.requestDevice = function (...args) {
    const { vendor, architecture, device, description, isFallbackAdapter } = this.info;
    // `fallback` stays null when the module does not say: unknown is not the same as physical.
    write({ script, adapter: { vendor, architecture, device, description }, fallback: isFallbackAdapter ?? this.isFallbackAdapter ?? null });
    return requestDevice.apply(this, args);
  };
  GPUQueue.prototype.submit = function (...args) {
    const result = submit.apply(this, args);
    const reached = submitted += 1;
    if (reached === 1) { count(); setInterval(count, EVERY_MS).unref(); }
    // One question at a time, so a check that submits thousands of times is not slowed. A lost queue never answers for
    // its work, which then stays unfinished here.
    if (!asked) {
      asked = true;
      this.onSubmittedWorkDone().then(() => { finished = reached; asked = false; }, () => { asked = false; });
    }
    return result;
  };
  process.on('exit', exit => { count(); write({ exit }); });
}

if (directory) {
  const { dlopen } = process;
  process.dlopen = function (module, ...rest) {
    const result = dlopen.call(this, module, ...rest);
    const globals = module.exports?.globals;
    if (globals?.GPUAdapter && globals.GPUQueue) watch(globals);
    return result;
  };
}
