/**
 * @fileoverview Runs one check on this computer: fetches the owner's ref, refuses a commit outside it, checks the commit
 * out in a folder of its own, runs the suite's steps there and says what they showed.
 *
 * The steps get a new home and no environment of this user's, so no credential reaches them by name. That is hygiene, not
 * a sandbox: they run as this user and can read what this user can. Only run repositories you trust.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { removeWorkspace, shortenTemporaryPath } from './check-workspace.js';
import { startGroup } from './process-group.js';
import { judgeCheck } from './check-verdict.js';
import { matchesInventory, readCoverage } from './check-coverage.js';
import { doeSteps } from './doe-suite.js';
import { stageDoeBinaries } from './doe-workspace.js';

const RECEIPT = fileURLToPath(new URL('./gpu-receipt.cjs', import.meta.url));
const DOE_RECEIPT = new URL('./doe-receipt.js', import.meta.url).href;
const NPM = path.join(path.dirname(process.execPath), ...(process.platform === 'win32' ? [] : ['..', 'lib']), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const KEPT_ENV = ['LANG', 'LC_ALL', 'TZ', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'ProgramData', 'ProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'];
const MAX_LOG_BYTES = 64 * 1024 * 1024;
const TAIL_BYTES = 8 * 1024;
const WATCH_MS = 1000;
const TELL_MS = 10_000;

// A reused PID can delay or deny clearance. Never signal a process by a recorded PID.
async function childrenGone(directory) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const markers = await fs.readdir(directory);
    const alive = markers.some(name => {
      const pid = /^([1-9]\d*)-[a-f0-9-]{36}$/.exec(name)?.[1];
      if (!pid) return true;
      try { process.kill(Number(pid), 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
    });
    if (!alive) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
}

/** A new, empty home and temporary folder, and an environment that names nothing else of this user's. */
async function cleanEnvironment(folder, { npmCache }) {
  const home = path.join(folder, 'home'), temporary = path.join(folder, 'tmp');
  for (const made of [home, temporary]) await fs.mkdir(made, { recursive: true });
  return { ...Object.fromEntries(KEPT_ENV.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
    PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter), CI: '1',
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TMPDIR: temporary, TMP: temporary, TEMP: temporary, npm_config_cache: npmCache, npm_config_update_notifier: 'false',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
}

/** Everything the steps print: kept whole in `file`, with its hash, its last lines and how many of them say a test was skipped. */
async function openLog(file, { skipped }) {
  const hash = createHash('sha256'), stream = (await fs.open(file, 'wx', 0o600)).createWriteStream(), found = [];
  // A full disk fails this check when the log closes; it does not end the server.
  stream.on('error', () => {});
  let bytes = 0, count = 0, tail = Buffer.alloc(0), line = '';
  const scan = text => {
    const lines = (line + text).split('\n');
    line = lines.pop().slice(-4096);
    for (const each of lines.filter(item => skipped.some(mark => item.includes(mark)))) { count += 1; if (found.length < 20) found.push(each.trim().slice(0, 300)); }
  };
  return {
    write(chunk) {
      bytes += chunk.length; hash.update(chunk); stream.write(chunk); scan(chunk.toString('utf8'));
      tail = Buffer.concat([tail, chunk]).subarray(-TAIL_BYTES);
      return bytes <= MAX_LOG_BYTES;
    },
    markSuite() { this.suiteOffset = bytes; },
    offset: () => bytes,
    skipped: () => ({ count, lines: found }),
    async close() { scan('\n'); stream.end(); await finished(stream); return { ...(this.suiteOffset === undefined ? {} : { suiteOffset: this.suiteOffset }), sha256: hash.digest('hex'), bytes, tail: tail.toString('utf8') }; }
  };
}

/** What each process of the check wrote down about its GPU (gpu-receipt.cjs). */
async function readReceipts(folder) {
  const processes = [];
  for (const name of (await fs.readdir(folder)).sort()) {
    const seen = { script: null, adapters: [], submitted: 0, finished: 0, said: [], exit: null };
    for (const text of (await fs.readFile(path.join(folder, name), 'utf8')).split('\n').filter(item => item.endsWith('}'))) {
      const { adapter, fallback, backend = null, said, ...rest } = JSON.parse(text);
      Object.assign(seen, rest);
      if (said) seen.said.push(said);
      const opened = { adapter, backend, fallback };
      if (adapter && !seen.adapters.some(item => JSON.stringify(item) === JSON.stringify(opened))) seen.adapters.push(opened);
    }
    processes.push(seen);
  }
  return processes;
}

/** The program a step's first word names, and its arguments: npm is run by this same Node. */
const program = ([name, ...args]) => {
  if (name === 'node') return [process.execPath, args];
  return name === 'npm' && process.platform === 'win32' ? [process.execPath, [NPM, ...args]] : [name, args];
};
const stopped = (status, reason) => Object.assign(new Error(reason), { ending: { status, reason } });

/** Tells the asking computer about GPU work as it happens, at most every few seconds. */
function watchGpu({ receipts, step, onProgress, signal }) {
  let told = 0, active = true;
  const timer = setInterval(async () => {
    const working = (await readReceipts(receipts).catch(() => [])).filter(item => item.exit === null && item.submitted > 0).at(-1);
    if (!active || !working || Date.now() - told < TELL_MS || signal.aborted) return;
    told = Date.now();
    onProgress({ status: 'running', ...step, gpu: { script: working.script, adapters: working.adapters, submitted: working.submitted, finished: working.finished } });
  }, WATCH_MS);
  return () => { active = false; clearInterval(timer); };
}

async function observeSuite({ suite, step, extra, run, source, stop }) {
  if (suite.doppler) {
    const entry = import.meta.resolve('webgpu');
    const installed = JSON.parse(await fs.readFile(new URL('package.json', entry), 'utf8'));
    if (installed.version !== suite.doppler.webgpu) throw stopped('failed', 'The requested WebGPU runtime is not installed');
    extra.DOPPLER_NODE_WEBGPU_MODULE = entry;
    if (suite.doppler.packedEmbedding) extra.DOPPLER_RUN_PACKED_EMBEDDING_GPU = '1';
  }
  let output = '';
  const status = await run(...program([...step, '--list']), { cwd: source, extra, onOutput: chunk => {
    output += chunk;
    if (output.length > 256 * 1024) stop.abort(stopped('failed', 'The inventory is too large'));
  } });
  const listed = status === 0 ? JSON.parse(output) : null;
  if (!matchesInventory(listed, suite.inventory)) throw stopped('failed', 'The project lists a different GPU suite');
  return readCoverage(listed);
}

async function runSteps({ log, suite, backend, children, receipts, source, run, stop, onProgress }) {
  let coverage;
  const steps = [];
  // Guard every step. For a whole suite only the final execution can supply GPU observations.
  const extra = { REPLOID_CHECK_CHILDREN: children, NODE_OPTIONS: `--require ${JSON.stringify(RECEIPT)}`,
    REPLOID_GPU_RECEIPTS: suite.inventory || suite.doe ? '' : receipts, REPLOID_GPU_SAYS: JSON.stringify(suite.checked.map(({ says }) => says)) };
  const commands = suite.doe ? doeSteps(backend) : suite.steps;
  for (const [index, step] of commands.entries()) {
    const command = step.join(' '), at = Date.now(), place = { step: index + 1, of: suite.steps.length, command };
    onProgress({ status: 'running', ...place });
    const unwatch = watchGpu({ receipts, step: place, onProgress, signal: stop.signal });
    try {
      let observer;
      if (suite.inventory && index === suite.steps.length - 1) {
        observer = await observeSuite({ suite, step, extra, run, source, stop });
        extra.REPLOID_GPU_RECEIPTS = receipts;
        log.markSuite();
      }
      const boundary = suite.doe ? { outputStart: log.offset() } : {};
      const [executable, args] = program(step);
      if (suite.doe && index > 0) {
        Object.assign(extra, { DOE_JS_ADAPTER_TYPE: 'hardware', DOE_JS_BACKEND: backend, REPLOID_GPU_RECEIPTS: receipts });
        args.unshift('--import', DOE_RECEIPT);
      }
      const ended = await run(executable, args, { cwd: source, extra, onOutput: chunk => {
        observer?.write(chunk);
        if (!log.write(chunk)) stop.abort(stopped('failed', 'The check printed more than this computer keeps'));
      } });
      if (observer) coverage = observer.end();
      steps.push({ command, ended, ms: Date.now() - at, ...boundary });
      if (ended !== 0) break;
    } finally { unwatch(); }
  }
  return { steps, coverage };
}

/**
 * Starts `job` (a checked run's body) as `repository` and `suite` say. `id` is this computer's own name for it, one word used
 * for its log; nothing the asking computer chose names a file here. `ended` resolves with { status, reason?, report? } once
 * nothing of the check is running and its folder is gone; `cancel()` asks for that early. `onProgress` hears of each step
 * and of work on the GPU.
 */
export function startCheck({ id, job, repository, suite, computer, directory, onProgress }) {
  const stop = new AbortController(), startedAt = Date.now();
  const store = path.join(directory, 'repositories', `${job.repository}-${createHash('sha256').update(repository.source).digest('hex').slice(0, 12)}.git`);
  // Set once this check has made its own new folder: the only one it may remove.
  let folder = null, clear = true, source, receipts, env, children, coverage;

  async function run(command, args, { cwd, onOutput, extra = {} }) {
    stop.signal.throwIfAborted();
    const group = startGroup(command, args, { cwd, env: { ...env, ...extra }, onOutput });
    const end = () => { group.stop(); };
    stop.signal.addEventListener('abort', end, { once: true });
    const { ended, clear: left } = await group.ended;
    clear &&= left;
    stop.signal.removeEventListener('abort', end);
    stop.signal.throwIfAborted();
    if (!clear) throw stopped('failed', 'The command left processes behind');
    return ended;
  }
  async function git(args, { allow = [0] } = {}) {
    let said = '';
    const ended = await run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.longpaths=true', '-C', store, ...args], { cwd: folder, onOutput: chunk => { said = (said + chunk).slice(-2000); } });
    if (!allow.includes(ended)) throw stopped('failed', `git ${args[0]} ended with ${ended}: ${said.trim()}`);
    return ended;
  }
  async function checkOut() {
    await fs.mkdir(store, { recursive: true });
    await git(['init', '--bare', '--quiet']);
    // Only commits and trees are fetched here; the files of the one commit come with its checkout.
    for (const [name, value] of [['url', repository.source], ['promisor', 'true'], ['partialclonefilter', 'blob:none']]) await git(['config', `remote.origin.${name}`, value]);
    await git(['fetch', '--quiet', '--no-tags', '--filter=blob:none', 'origin', `+${repository.ref}:refs/reploid/checked`]);
    if (await git(['merge-base', '--is-ancestor', job.commit, 'refs/reploid/checked'], { allow: [0, 1, 128] }) !== 0) {
      throw stopped('failed', `${job.commit} is not in ${repository.ref} of ${job.repository}`);
    }
    await git(['worktree', 'prune']);
    if (suite.doe) {
      // This suite lives entirely in runtime/js. Do not materialize Fawn's benchmark archives or submodules.
      await git(['worktree', 'add', '--quiet', '--detach', '--no-checkout', source, job.commit]);
      // Git 2.34 can inherit core.bare from the store even inside the linked worktree.
      const tree = ['-C', source, '--work-tree=' + source];
      await git([...tree, 'sparse-checkout', 'set', '--cone', 'runtime/js']);
      await git([...tree, 'checkout', '--quiet', '--detach', job.commit]);
      await stageDoeBinaries(source, directory, suite.doe.prebuilt);
    } else await git(['worktree', 'add', '--quiet', '--detach', source, job.commit]);
  }
  async function check() {
    await fs.mkdir(path.join(directory, 'work'), { recursive: true, mode: 0o700 });
    folder = await fs.mkdtemp(path.join(directory, 'work', 'check-'));
    source = path.join(folder, 'source'); receipts = path.join(folder, 'gpu');
    await fs.mkdir(receipts);
    children = path.join(folder, 'children');
    await fs.mkdir(children);
    env = await cleanEnvironment(folder, { npmCache: path.join(directory, 'npm-cache') });
    // Windows Chrome needs Local AppData to exist before it can recognize a separate test profile on first launch.
    if (process.platform === 'win32') await fs.mkdir(env.LOCALAPPDATA, { recursive: true });
    if (process.platform === 'linux' && suite.inventory?.some(file => file.kind === 'browser')) {
      await shortenTemporaryPath(folder, env);
    }
    onProgress({ status: 'running', step: 0, of: suite.steps.length, command: 'check out' });
    await checkOut();
    await fs.mkdir(path.join(directory, 'logs'), { recursive: true, mode: 0o700 });
    const log = await openLog(path.join(directory, 'logs', `${id}.log`), { skipped: suite.skipped });
    let steps, kept;
    try { ({ steps, coverage } = await runSteps({ log, suite, backend: job.needs.gpu, children, receipts, source, run, stop, onProgress })); } finally { kept = await log.close(); }
    const processes = await readReceipts(receipts), skipped = log.skipped();
    const verdict = judgeCheck({ steps, skipped: skipped.count, processes, gpus: computer.gpus, backend: job.needs.gpu, checked: suite.checked,
      inventory: suite.inventory, coverage, doe: suite.doe, computer, commit: job.commit, log: kept });
    return { status: 'completed', report: { ...verdict, repository: job.repository, source: repository.source, ref: repository.ref, commit: job.commit, suite: job.suite,
      ...(job.lease ? { policy: suite, jobHash: 'sha256:' + id, coverage: coverage ?? null } : {}),
      checked: suite.checked, computer, backend: job.needs.gpu, node: process.version, startedAt, endedAt: Date.now(), steps, processes, skipped, log: kept } };
  }
  const limit = setTimeout(() => stop.abort(stopped('failed', 'The check reached its time limit')), Math.min(suite.minutes * 60_000, job.deadlineAt - startedAt));
  const ended = (async () => {
    let ending;
    try { ending = await check(); } catch (error) { ending = error.ending ?? { status: 'failed', reason: error.message.slice(0, 1000) }; }
    clearTimeout(limit);
    // Windows keeps a folder that a process still uses, so a folder that stays is a sign that one does.
    if (children) clear &&= await childrenGone(children).catch(() => false);
    const removed = !folder || await removeWorkspace(folder).then(() => true, () => false);
    const cleanup = { scope: 'guard-and-observed-children', processesGone: clear, workspaceRemoved: removed, verified: clear && removed };
    if (!cleanup.verified) return { ...ending, status: 'failed', cleanup, reason: `Some of the check may still be running on this computer (it had ${ending.status}${ending.reason ? `: ${ending.reason}` : ''})` };
    return { ...ending, cleanup };
  })();
  return { ended, cancel: () => stop.abort(stopped('cancelled', 'The asking computer cancelled the check')), halt: reason => stop.abort(stopped('failed', reason)) };
}
