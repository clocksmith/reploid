import express from 'express';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { serveBrowserTree } from '../../server/browser-tree.js';
import { createExternalBrainRouter } from '../../server/external-brain.js';
import { tokensEqual } from '../../server/token-auth.js';
import { createNavigation, publicUrl, renderPage } from './navigation.js';
import { createLocalDecision } from './decision.js';

const key = () => randomBytes(32).toString('base64url');
const loopback = '127.0.0.1';

function requestError(error, signal) {
  if (signal.aborted) return 'Request stopped.';
  if (error.code === 'privacy-rejected') return 'This session cannot follow that redirect.';
  if (error.code === 'blocked-address') return 'The selected address is outside the public web.';
  if (error.code === 'unsupported-content-type') return 'Choose an HTML or plain text page.';
  if (error.cause?.code === 'ECONNREFUSED') return 'Check that the local llama.cpp server is running on the selected port.';
  return error.message;
}

async function launchRenderer() {
  const { chromium } = await import('playwright');
  // Keep credentials and the local model key out of the renderer's environment.
  const settings = ['HOME', 'TMPDIR', 'TEMP', 'TMP', 'PATH', 'LANG', 'SystemRoot', 'USERPROFILE'];
  const env = Object.fromEntries(settings.filter(key => process.env[key]).map(key => [key, process.env[key]]));
  return chromium.launch({ env, chromiumSandbox: true, args: ['--disable-gpu', '--disable-background-networking'] });
}

function serveSite(app) {
  app.get('/favicon.ico', (_req, res) => res.sendStatus(204));
  app.use(express.static(join(import.meta.dirname, 'site'), { index: 'index.html' }));
  const assets = serveBrowserTree({ roots: ['self', 'shared'], index: false });
  const allowed = new Set(['/zero/agent.js', '/providers/external-brain.js', '/instance.js', '/styles/rd.css',
    '/vendor/reploid/config/schema.json', '/vendor/reploid/config/defaults.json',
    '/vendor/reploid/config/request-overrides.json', '/vendor/reploid/rules/routing.rules.json']);
  app.use((req, res, next) => allowed.has(req.path) || /^\/vendor\/reploid\/[\w/-]+\.js$/.test(req.path)
    ? assets(req, res, next) : next());
  app.use((_req, res) => res.sendStatus(404));
  app.use((_error, _req, res, _next) => res.status(400).json({ error: 'Invalid local request.' }));
}

function registerActions(app, { navigation, decide, pending }) {
  let busy = false, decisions = 30;
  function decideFromPage({ question, revision, step }, signal) {
    const page = navigation.view();
    if (!decide || !page || page.revision !== revision || !Number.isInteger(step) || step < 0 || step > 4 ||
        typeof question !== 'string' || !question.trim() || question.length > 1000) throw new Error('Local decision unavailable.');
    if (!decisions) throw new Error('Model budget reached. Start a new session to continue.');
    decisions--;
    return decide({ page, question, step, final: step === 4, signal });
  }

  app.post(['/api/navigate', '/api/decide'], async (req, res) => {
    if (busy) return res.status(409).json({ error: 'Another action is running.' });
    const controller = new AbortController();
    const signal = AbortSignal.any([pending.signal, controller.signal, AbortSignal.timeout(45000)]);
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    busy = true;
    try {
      if (req.path === '/api/navigate') {
        if (typeof req.body.link !== 'string' || Object.keys(req.body).length !== 1) throw new Error('Expected one link.');
        return res.json(await navigation.navigate(req.body.link, signal));
      }
      const answer = await decideFromPage(req.body, signal);
      signal.throwIfAborted();
      res.json(answer);
    } catch (error) {
      if (!res.destroyed) res.status(400).json({ error: requestError(error, signal) });
    } finally {
      busy = false;
    }
  });
}

/** Dedicated, short-lived origin. No public routes, saved credentials, or signed-in profile. */
export async function startBrowserHost({ start, singleSite = false, connected = false, llamaPort, llamaKey, render, fetchPage } = {}) {
  const entry = publicUrl(start);
  if (connected && llamaPort !== undefined) throw new Error('Choose one inference provider.');
  const decide = llamaPort === undefined ? null : createLocalDecision(llamaPort, { key: llamaKey });
  const mailbox = connected ? createExternalBrainRouter({ maxPending: 1 }) : null;
  const token = key(), controllerKey = connected ? key() : null;
  const pending = new AbortController();
  const app = express();
  const server = createServer(app);
  let browserPromise;
  const navigation = createNavigation({ start: entry.href, singleSite, fetchPage, render: render ?? (async (document, signal) => {
    signal.throwIfAborted();
    browserPromise ??= launchRenderer().catch(error => {
      browserPromise = undefined;
      if (error.message.includes("Executable doesn't exist")) {
        throw new Error('Install Chromium from the checkout with npx --no-install playwright install chromium.');
      }
      throw error;
    });
    const browser = await browserPromise;
    signal.throwIfAborted();
    return renderPage(browser, document, signal, singleSite);
  }) });
  let mode = 'manual';
  if (decide) mode = 'llama';
  if (mailbox) mode = 'connected';
  let origin;
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    });
    if (!origin || req.socket.remoteAddress !== loopback || 'http://' + req.headers.host !== origin ||
        (req.headers.origin !== undefined && req.headers.origin !== origin)) return res.sendStatus(403);
    next();
  });

  // The controller can reply to advertised requests. It never receives the
  // browser grant, and the browser cannot read or answer the controller queue.
  if (mailbox) {
    app.use('/api/external-brain', (req, res, next) => {
      const fromBrowser = (req.method === 'POST' && req.path === '/generate') || req.method === 'DELETE';
      const fromController = (req.method === 'GET' && ['/status', '/requests'].includes(req.path)) ||
        (req.method === 'POST' && /^\/requests\/[^/]+\/respond$/.test(req.path));
      const secret = fromBrowser ? token : fromController && controllerKey;
      if (!secret || !tokensEqual(req.headers.authorization, 'Bearer ' + secret) ||
          (fromBrowser && req.headers.origin !== origin)) return res.sendStatus(403);
      next();
    }, mailbox.router);
  }
  app.use('/api', (req, res, next) => {
    if (req.method !== 'POST' || req.headers.origin !== origin || !req.is('application/json') ||
        !tokensEqual(req.headers.authorization, 'Bearer ' + token)) return res.sendStatus(403);
    next();
  }, express.json({ strict: true, inflate: false, limit: '8kb' }));
  app.post('/api/session', (_req, res) => res.json({
    start: entry.href, singleSite, mode, llamaPort, page: navigation.view(), remaining: navigation.remaining
  }));
  registerActions(app, { navigation, decide, pending });
  serveSite(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, resolve);
  });
  origin = 'http://' + loopback + ':' + server.address().port;
  async function close() {
    pending.abort();
    mailbox?.close();
    const stopped = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await Promise.all([stopped, browserPromise?.then(browser => browser.close(), () => {})]);
  }
  return { origin, url: origin + '/#' + token, controllerKey, close };
}

async function main(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    'single-site': { type: 'boolean' }, connected: { type: 'boolean' }, 'llama-port': { type: 'string' }
  } });
  if (positionals.length !== 1) {
    throw new Error('Usage: npm run browse -- https://site/path [--single-site] [--connected | --llama-port PORT]');
  }
  const port = values['llama-port'];
  const session = await startBrowserHost({ start: positionals[0], connected: values.connected,
    singleSite: values['single-site'], llamaPort: port === undefined ? undefined : Number(port),
    llamaKey: process.env.REPLOID_LLAMA_KEY });
  console.log('Open this private link on this computer. Press Ctrl+C to stop.\n' + session.url);
  if (session.controllerKey) console.log('Private Connected Agent controller key: ' + session.controllerKey);
  process.once('SIGINT', session.close);
  process.once('SIGTERM', session.close);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
