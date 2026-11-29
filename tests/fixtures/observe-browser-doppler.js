// Observe the responder's actual script sources, even when V8 loaded them from cache.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const autoAttach = targets => ({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
  filter: [...targets.map(type => ({ type })), { exclude: true }] });

export async function readDopplerArchive(path, sha256, version) {
  const archive = await readFile(path);
  if (hash(archive) !== sha256) throw new Error('Doppler archive SHA-256 mismatch');
  const directory = await mkdtemp(join(tmpdir(), 'reploid-doppler-proof-'));
  try {
    const pinned = join(directory, 'doppler.tgz');
    await writeFile(pinned, archive);
    const { stdout } = await exec('tar', ['-tf', pinned]);
    const paths = stdout.trimEnd().split('\n');
    if (paths.some(file => !file.startsWith('package/') || file.split('/').includes('..'))) {
      throw new Error('Unexpected path in pinned Doppler archive');
    }
    await exec('tar', ['-xf', pinned, '-C', directory]);
    const metadata = JSON.parse(await readFile(join(directory, 'package/package.json')));
    if (metadata.name !== 'dopplerx' || metadata.version !== version) throw new Error('Doppler package identity mismatch');
    const files = new Map();
    for (const file of paths.filter(file => !file.endsWith('/'))) {
      files.set(file.slice('package/'.length), hash(await readFile(join(directory, file))));
    }
    return files;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function openProtocol(endpoint, onEvent, onClose) {
  const url = new URL(endpoint);
  if (url.protocol !== 'ws:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || !url.pathname.startsWith('/devtools/browser/')) {
    throw new Error('Use a dedicated browser-level loopback DevTools endpoint');
  }
  const socket = new WebSocket(url);
  const pending = new Map();
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const frame = JSON.parse(data);
    if (!Object.hasOwn(frame, 'id')) return onEvent(frame);
    const command = pending.get(frame.id);
    if (!command) return;
    pending.delete(frame.id);
    clearTimeout(command.timer);
    if (frame.error) command.reject(new Error(frame.error.message));
    else command.resolve(frame.result);
  });
  socket.addEventListener('close', () => {
    for (const command of pending.values()) {
      clearTimeout(command.timer);
      command.reject(new Error('DevTools disconnected'));
    }
    pending.clear();
    onClose();
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('DevTools connection timed out'));
    }, 10000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('Could not connect to DevTools'));
    }, { once: true });
  });
  return {
    close: () => socket.close(),
    send(method, params = {}, sessionId) {
      if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('DevTools disconnected'));
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`DevTools command timed out: ${method}`));
        }, 10000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
  };
}

export async function observeBrowserDoppler({ endpoint, origin, version, files, appEntry }) {
  origin = new URL(origin).origin;
  const prefix = `/vendor/doppler/${version}/`;
  const sessions = new Map(), pending = new Set(), observations = new Map(), issues = [];
  let protocol;
  const track = task => {
    const operation = task.catch(error => { issues.push(error.message); });
    pending.add(operation);
    void operation.then(() => pending.delete(operation));
  };
  const drain = async () => {
    while (pending.size) await Promise.all(pending);
  };
  function packagePath(url) {
    if (!URL.canParse(url)) return null;
    const parsed = new URL(url);
    if (!parsed.pathname.includes('/vendor/doppler/')) return null;
    if (parsed.origin !== origin || !parsed.pathname.startsWith(prefix)) {
      issues.push(`Unexpected Doppler origin or version: ${parsed.origin}${parsed.pathname}`);
      return null;
    }
    return decodeURIComponent(parsed.pathname.slice(prefix.length));
  }
  function record(path, source, { targetId, type }, evidence) {
    const sha256 = hash(source);
    if (files.get(path) !== sha256) issues.push(`Doppler bytes differ from the archive: ${path} (${type}, ${evidence})`);
    const key = JSON.stringify([path, targetId, sha256, evidence]);
    observations.set(key, { path, sha256, targetId, targetType: type, evidence });
  }
  async function attach({ sessionId, targetInfo, waitingForDebugger }) {
    if (sessions.has(sessionId)) return;
    if (/^(chrome|chrome-extension):/.test(targetInfo.url)) {
      if (waitingForDebugger) await protocol.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
      return;
    }
    sessions.set(sessionId, { ...targetInfo, requests: new Map() });
    if (!waitingForDebugger && targetInfo.url !== 'about:blank' && targetInfo.url !== '') {
      issues.push(`A ${targetInfo.type} was already running when observation began`);
    }
    try {
      // The browser session owns shared and service workers. Recursing into those targets as
      // well can pause the same service worker on two sessions during registration.
      if (targetInfo.type !== 'service_worker') {
        await protocol.send('Target.setAutoAttach', autoAttach(['worker', 'iframe']), sessionId);
        await protocol.send('Network.enable', {}, sessionId);
      }
      // In a service-worker proxy the Network domain can expose both sides of the same
      // response. The consumer's session supplies its resource body, and this session
      // still supplies every parsed service-worker script.
      await protocol.send('Debugger.enable', {}, sessionId);
    } finally {
      if (waitingForDebugger) await protocol.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    }
  }
  async function script({ scriptId, url, hasSourceURL }, sessionId, target) {
    const rsp = URL.canParse(url) ? new URL(url) : null;
    const isAppEntry = appEntry && rsp?.origin === origin && rsp.pathname === `/${appEntry.path}`;
    const path = isAppEntry ? appEntry.path : packagePath(url);
    if (path === null) return;
    if (hasSourceURL) issues.push(`Script has an overridden source URL: ${path}`);
    const { scriptSource } = await protocol.send('Debugger.getScriptSource', { scriptId }, sessionId);
    if (isAppEntry) {
      const sha256 = hash(scriptSource);
      if (sha256 !== appEntry.sha256) issues.push('The loaded Reploid entry differs from the pinned build');
      observations.set(`app:${target.targetId}:${sha256}`, { path, sha256, targetId: target.targetId, targetType: target.type, evidence: 'reploid-entry' });
      return;
    }
    record(path, scriptSource, target, 'parsed-source');
  }
  async function resource(requestId, sessionId, target) {
    const path = target.requests.get(requestId);
    if (path === undefined) return;
    target.requests.delete(requestId);
    const { body, base64Encoded } = await protocol.send('Network.getResponseBody', { requestId }, sessionId);
    record(path, Buffer.from(body, base64Encoded ? 'base64' : 'utf8'), target, 'resource-body');
  }
  function receive({ method, params, sessionId }) {
    if (method === 'Target.attachedToTarget') return track(attach(params));
    if (method === 'Target.detachedFromTarget') {
      const detached = sessions.get(params.sessionId);
      if (detached) detached.detached = true;
      return;
    }
    const target = sessions.get(sessionId);
    if (!target) return;
    if (method === 'Network.responseReceived') {
      const path = packagePath(params.response.url);
      if (path !== null && (params.type !== 'Script' || params.response.mimeType === 'application/json')) {
        target.requests.set(params.requestId, path);
      }
    } else if (method === 'Network.loadingFinished') {
      track(resource(params.requestId, sessionId, target));
    } else if (method === 'Network.loadingFailed' && target.requests.has(params.requestId)) {
      issues.push(`Doppler resource failed: ${target.requests.get(params.requestId)}`);
      target.requests.delete(params.requestId);
    } else if (method === 'Debugger.scriptParsed') {
      track(script(params, sessionId, target));
    } else if (method === 'Debugger.scriptFailedToParse' && packagePath(params.url) !== null) {
      issues.push('A Doppler script failed to parse');
    }
  }
  protocol = await openProtocol(endpoint, receive, () => issues.push('DevTools disconnected'));
  try {
    const browser = await protocol.send('Browser.getVersion');
    await protocol.send('Target.setAutoAttach', autoAttach(['page', 'shared_worker', 'service_worker']));
    await drain();
    return {
      close: protocol.close,
      async readResponder(expectedProvider, identitySlots) {
        await drain();
        const candidateIds = new Set([...observations.values()].filter(row => row.evidence === 'reploid-entry'
          && row.targetType === 'page').map(row => row.targetId));
        const responders = [];
        for (const [sessionId, target] of sessions) {
          if (!candidateIds.has(target.targetId) || target.detached) continue;
          const expression = `(async slots => {
            const slot = sessionStorage.getItem('REPLOID_CONTRIBUTOR_SLOT_V1');
            const entry = slots[slot];
            if (!entry) return null;
            const locks = await navigator.locks.query();
            if (!locks.held.some(lock => lock.name === 'reploid:work-contributor:identity:v1:' + slot)) return null;
            return JSON.parse(localStorage.getItem(entry))?.peerId ?? null;
          })(${JSON.stringify(identitySlots)})`;
          const { result, exceptionDetails } = await protocol.send('Runtime.evaluate', {
            expression, awaitPromise: true, returnByValue: true,
          }, sessionId);
          if (!exceptionDetails && result.value === expectedProvider) responders.push(target.targetId);
        }
        if (responders.length !== 1) throw new Error('The enrolled provider was not identified in exactly one observed Reploid tab');
        return responders[0];
      },
      async snapshot() {
        await protocol.send('Target.getTargets');
        await drain();
        const scripts = [...observations.values()].sort((left, right) => left.path.localeCompare(right.path));
        const problems = [...issues];
        if (!scripts.some(row => row.path === 'src/index.js' && row.evidence === 'parsed-source')) {
          problems.push('Doppler browser entry was not parsed');
        }
        if (appEntry && !scripts.some(row => row.path === 'src/index.js' && row.evidence === 'parsed-source' && row.targetType === 'page'
          && scripts.some(app => app.evidence === 'reploid-entry' && app.targetId === row.targetId))) {
          problems.push('Pinned Reploid app and Doppler entry were not observed in the same page');
        }
        for (const target of sessions.values()) {
          for (const path of target.requests.values()) problems.push(`Doppler resource unfinished: ${path}`);
        }
        return { browser: browser.product, loaded: scripts, problems: [...new Set(problems)] };
      },
    };
  } catch (error) {
    protocol.close();
    throw error;
  }
}
