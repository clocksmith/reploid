/**
 * Preloaded into every Node process of a check (NODE_OPTIONS): writes down the GPU adapter that process really opened,
 * the backend it asked for, how much work it submitted and saw finish, which of the awaited lines it printed itself, and
 * how the process ended. It watches the native
 * WebGPU module as Node loads it, so it needs nothing from the code under test. A process that is killed leaves its last
 * counts and no exit; work it never saw finish is only that, unseen. It records what honest code did; code that wants to
 * can write these files itself.
 */
const fs = require('node:fs');
const path = require('node:path');

const directory = process.env.REPLOID_GPU_RECEIPTS;
const EVERY_MS = 250;
// How the Test Anything Protocol marks a test that was listed but not run, on a line that otherwise reads as passed.
const NOT_RUN = /# (skip|todo)\b/i;

// Trusted Node launchers (including Playwright) can detach the browser from the group the guard stops.
// Keep them in it and record child identities for a separate liveness check, including on Windows
// where the root disappearing alone tells us nothing about its children.
if (process.env.REPLOID_CHECK_CHILDREN) {
  const { ChildProcess } = require('node:child_process');
  const spawn = ChildProcess.prototype.spawn;
  const directory = process.env.REPLOID_CHECK_CHILDREN;
  // An exit belongs to this observation, not to the next program Windows gives the same PID.
  // If our observer dies first, its outstanding file remains for the provider to check.
  const record = (pid, emitter) => {
    const marker = path.join(directory, pid + '-' + require('node:crypto').randomUUID());
    fs.writeFileSync(marker, '', { flag: 'wx' });
    emitter.once('exit', () => {
      try { fs.unlinkSync(marker); } catch { /* A remaining marker requires a liveness check. */ }
    });
  };
  record(process.pid, process);
  ChildProcess.prototype.spawn = function (options) {
    const result = spawn.call(this, { ...options, detached: false });
    if (this.pid) record(this.pid, this);
    return result;
  };
}

/** The script this process runs, from the folder it started in, whatever links led there; null for none. */
function scriptName() {
  try { return path.relative(fs.realpathSync(process.cwd()), fs.realpathSync(process.argv[1])).split(path.sep).join('/'); } catch { return null; }
}

/** The backend named in Dawn's own arguments (`backend=metal`); null when the caller left the choice to Dawn. */
const askedBackend = flags => (Array.isArray(flags) ? flags : []).map(flag => /^backend=(\w+)$/.exec(flag)?.[1]).find(Boolean) ?? null;

/** Calls `heard` once for each of `awaited` that starts a line this process prints. Bytes that are not text start a new line. */
function listen(awaited, heard) {
  const left = new Set(awaited);
  for (const stream of [process.stdout, process.stderr]) {
    const { write } = stream;
    let line = '';
    stream.write = function (chunk, ...rest) {
      const lines = typeof chunk === 'string' ? (line + chunk).split('\n') : [''];
      line = lines.pop().slice(-4096);
      for (const each of lines) for (const text of left) if (each.startsWith(text) && !NOT_RUN.test(each)) { left.delete(text); heard(text); }
      return write.call(this, chunk, ...rest);
    };
  }
}

function watch(native) {
  const { GPU, GPUAdapter, GPUQueue } = native.globals;
  const file = path.join(directory, `${process.pid}-${process.hrtime.bigint()}.jsonl`);
  const write = event => { try { fs.appendFileSync(file, `${JSON.stringify(event)}\n`); } catch { /* The check has ended and its folder is gone. */ } };
  const script = scriptName(), backends = new WeakMap(), queues = new WeakMap();
  let submitted = 0, finished = 0, written = '';
  const count = () => {
    const now = `${submitted}/${finished}`;
    if (now !== written) { written = now; write({ submitted, finished }); }
  };
  const { create } = native;
  native.create = flags => { const gpu = create(flags); backends.set(gpu, askedBackend(flags)); return gpu; };
  const { requestAdapter } = GPU.prototype, { requestDevice } = GPUAdapter.prototype, { submit } = GPUQueue.prototype;
  GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await requestAdapter.apply(this, args);
    if (adapter) backends.set(adapter, backends.get(this) ?? null);
    return adapter;
  };
  GPUAdapter.prototype.requestDevice = function (...args) {
    const { vendor, architecture, device, description, isFallbackAdapter } = this.info;
    // `fallback` stays null when the module does not say: unknown is not the same as physical.
    write({ script, adapter: { vendor, architecture, device, description }, backend: backends.get(this) ?? null, fallback: isFallbackAdapter ?? this.isFallbackAdapter ?? null });
    return requestDevice.apply(this, args);
  };
  /** Asks one queue what it finished, again as long as more was submitted meanwhile. A lost queue never answers for its work. */
  const ask = (queue, seen) => {
    const reached = seen.submitted;
    seen.asked = true;
    queue.onSubmittedWorkDone().then(() => {
      finished += reached - seen.finished; seen.finished = reached; seen.asked = false;
      if (seen.submitted > reached) ask(queue, seen);
    }, () => { seen.asked = false; });
  };
  GPUQueue.prototype.submit = function (buffers) {
    const result = submit.call(this, buffers);
    if (!buffers?.length) return result;
    const seen = queues.get(this) ?? { submitted: 0, finished: 0, asked: false };
    queues.set(this, seen);
    seen.submitted += 1; submitted += 1;
    if (submitted === 1) { count(); setInterval(count, EVERY_MS).unref(); }
    if (!seen.asked) ask(this, seen);
    return result;
  };
  listen(JSON.parse(process.env.REPLOID_GPU_SAYS || '[]'), said => write({ said }));
  process.on('exit', exit => { count(); write({ exit }); });
}

if (directory) {
  const { dlopen } = process;
  process.dlopen = function (module, ...rest) {
    const result = dlopen.call(this, module, ...rest);
    const { create, globals } = module.exports ?? {};
    if (typeof create === 'function' && globals?.GPUAdapter && globals.GPUQueue) watch(module.exports);
    return result;
  };
}
