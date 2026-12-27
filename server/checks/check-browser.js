/** One local operator tab, scoped to one immutable run. The tab never holds the requester's signing key. */
import http from 'node:http';
import { randomBytes } from 'node:crypto';

// OWNER COPY PLACEHOLDER: local checks control, pending copy review.
const page = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Reploid checks</title>
<style>body{font:16px/1.5 system-ui;margin:5vh auto;max-width:48rem;padding:1rem;color:#182530;background:#f7f8fa}
h1{margin:0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 monospace}
button{font:inherit;background:#134c40;color:white;border:0;border-radius:.45rem;padding:.5rem 1rem;margin:.3rem .5rem .3rem 0}
button:disabled{opacity:.45}#cancel{background:#7a312b}#status{padding:1rem;background:white;border:1px solid #ced7db}</style>
<main><h1>Reploid checks</h1><p>Each computer runs its own approved commands as its user. Only run code you trust. Signed reports include output and hardware details.</p>
<pre id="plan"></pre><button id="run" disabled>Run checks</button><button id="cancel" disabled>Cancel run</button>
<button id="save" disabled>Save signed report</button><pre id="status" role="status">Connecting…</pre></main>
<script src="/tab.js"></script></html>`;

// Served as static source. No provider data, operator input or capability is interpolated into HTML.
function mount() {
  const { document, location, history, sessionStorage } = globalThis;
  const element = id => document.getElementById(id);
  const token = location.hash.slice(1) || sessionStorage.getItem('check');
  history.replaceState(null, '', '/');
  if (token) sessionStorage.setItem('check', token);
  function summary(check) {
    const { need, state, outcome, progress, reason, files, cleanup, unresolved } = check;
    const lines = [[need, state, outcome, progress?.command, reason].filter(Boolean).join('   ')];
    if (progress?.gpu) lines.push(progress.gpu.script + '   ' + progress.gpu.finished + '/' + progress.gpu.submitted + ' submissions observed complete');
    if (files) {
      lines.push(files.listed + ' listed, ' + files.ok + ' reported OK, ' + files.failed.length + ' failed, ' + files.skipped.length + ' with skips');
      for (const file of files.failed) lines.push('Failed   ' + file);
      for (const file of files.skipped) lines.push('Skipped   ' + file);
    }
    if (check.reasons) lines.push(...check.reasons);
    if (unresolved) lines.push('Cleanup unknown');
    else if (cleanup?.verified) lines.push(cleanup.scope === 'never-started' ? 'Never started' : 'Process and workspace cleanup verified');
    return lines.join('\n');
  }
  let pending = false, timer, next;
  async function ask(action) {
    if (pending) { if (action !== 'status') next = action; return; }
    clearTimeout(timer);
    pending = true;
    try {
      const response = await fetch('/' + action, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      if (!response.ok) throw Error('The requester refused this action. Reopen its local link.');
      const { plan, checks, ended, report } = await response.json();
      element('plan').textContent = [plan.repository + ' / ' + plan.suite, plan.commit, ...plan.targets,
        'Policy ' + plan.policyHash, 'Run ' + plan.runId, 'Plan ' + plan.planHash].join('\n');
      element('run').disabled = checks.length > 0;
      element('cancel').disabled = !checks.length || ended;
      element('save').disabled = !ended;
      element('status').textContent = checks.map(summary).join('\n\n') || 'Ready for approval';
      if (report) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
        link.download = plan.runId + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
      if (!ended && checks.length) timer = setTimeout(() => ask('status'), 1000);
    } catch (error) {
      element('status').textContent = error.message;
      timer = setTimeout(() => ask('status'), 3000);
    } finally {
      pending = false;
      if (next) { const action = next; next = null; ask(action); }
    }
  }
  for (const id of ['run', 'cancel', 'save']) element(id).onclick = () => ask(id);
  ask('status');
}

export async function serveCheckTab(control, { print, stop, onError }) {
  const secret = randomBytes(32).toString('base64url');
  let origin;
  const server = http.createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (request, response) => {
    const reply = (status, type, body) => response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }).end(body);
    const refuse = () => reply(403, 'text/plain', 'Forbidden');
    if (request.headers.host !== origin?.slice(7)) return refuse();
    if (request.method === 'GET' && request.url === '/') return reply(200, 'text/html; charset=utf-8', page);
    if (request.method === 'GET' && request.url === '/tab.js') return reply(200, 'text/javascript', '(' + mount.toString() + ')()');
    if (request.method !== 'POST' || request.headers.origin !== origin || request.headers.authorization !== 'Bearer ' + secret
      || request.headers['transfer-encoding'] || request.headers['content-length'] !== '0'
      || !['/status', '/run', '/cancel', '/save'].includes(request.url)) return refuse();
    try { reply(200, 'application/json', JSON.stringify(await control(request.url.slice(1)))); }
    catch (error) { onError(error); reply(409, 'text/plain', 'Check not available'); }
  });
  server.maxConnections = 16;
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  try {
    print({ event: 'browser', url: origin + '/#' + secret });
    if (!stop.aborted) await new Promise(resolve => stop.addEventListener('abort', resolve, { once: true }));
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  return 0;
}
