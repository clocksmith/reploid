import express from 'express';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { tokensEqual } from '../../server/token-auth.js';
import { publicUrl } from '../../self/web-reader/pages.js';
import { createLocalDecision } from './decision.js';
import { connectMailbox } from './connected.js';

const key = () => randomBytes(32).toString('base64url');
const loopback = '127.0.0.1';
const site = 'https://replo.id';
const string = (value, limit) => typeof value === 'string' && value.length <= limit;
const fields = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(name => names.includes(name));

function validOption(option) {
  if (!fields(option, ['id', 'action', 'host', 'text']) || !string(option.action, 96) || !option.action ||
      !string(option.text, 280) || !option.text) return false;
  if (!Object.hasOwn(option, 'id')) return !Object.hasOwn(option, 'host');
  return string(option.id, 16) && /^\d+\.\d+$/.test(option.id) && string(option.host, 253) && /^[a-z0-9.-]+$/.test(option.host);
}

function validInput(input) {
  if (!fields(input, ['sessionId', 'snapshotId', 'title', 'request', 'options', 'mode'])) return false;
  const { sessionId, snapshotId, title, request, options } = input;
  return string(sessionId, 48) && /^reader_[a-f0-9-]{36}$/.test(sessionId) &&
    string(snapshotId, 48) && /^[a-f0-9-]{36}\.\d+$/.test(snapshotId) && string(title, 180) &&
    string(request, 1000) && request.trim() && Array.isArray(options) && options.length > 0 && options.length <= 12 &&
    options.every(validOption);
}

function browserOnly(token) {
  return (req, res, next) => {
    if (req.headers.origin !== site) return res.sendStatus(403);
    res.set({ 'Access-Control-Allow-Origin': site, 'Vary': 'Origin' });
    if (req.method === 'OPTIONS') {
      if (req.headers['access-control-request-method'] !== 'POST') return res.sendStatus(403);
      res.set({ 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' });
      if (req.headers['access-control-request-private-network'] === 'true') res.set('Access-Control-Allow-Private-Network', 'true');
      return res.sendStatus(204);
    }
    if (req.method !== 'POST' || !req.is('application/json') ||
        !tokensEqual(req.headers.authorization, 'Bearer ' + token)) return res.sendStatus(403);
    next();
  };
}

function decisionHandler(decide, pending, mode) {
  let busy = false, remaining = 30;
  return async (req, res) => {
    if (busy) return res.status(409).json({ error: 'Another decision is running.' });
    if (!validInput(req.body)) return res.status(400).json({ error: 'Expected one bounded decision.' });
    if (req.body.mode !== mode) return res.status(400).json({ error: 'Wrong provider. Reopen the private link.' });
    if (!remaining) return res.status(429).json({ error: 'Model budget reached. Restart the inference connection.' });
    remaining--;
    busy = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([pending.signal, controller.signal, AbortSignal.timeout(45000)]);
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const answer = await decide(req.body, signal);
      signal.throwIfAborted();
      res.json({ ...answer, snapshotId: req.body.snapshotId, mode });
    } catch (error) {
      if (res.destroyed) return;
      let message = error.message;
      if (signal.aborted) message = 'Inference timed out.';
      if (error.cause?.code === 'ECONNREFUSED') message = 'Check that llama.cpp is running on the selected port.';
      res.status(502).json({ error: message });
    } finally {
      busy = false;
    }
  };
}

export function readerLink({ start, singleSite, mode, port, token } = {}) {
  const url = new URL('/browse', site);
  const params = new URLSearchParams();
  if (start) params.set('start', publicUrl(start).href);
  if (singleSite) params.set('singleSite', '1');
  if (mode) {
    params.set('mode', mode);
    params.set('port', port);
    params.set('key', token);
  }
  url.hash = params.toString();
  return url.href;
}

// This process has no page route, browser, navigation history or web target.
// The only outbound destinations are fixed loopback inference endpoints.
export async function startInferenceBridge({ start, singleSite, connected = false, llamaPort, llamaKey } = {}) {
  if (connected === (llamaPort !== undefined)) throw new Error('Choose one inference provider.');
  if (start) publicUrl(start);
  const mode = connected ? 'connected' : 'llama';
  const pending = new AbortController();
  const app = express();
  const server = createServer(app);
  const token = key(), controllerKey = connected ? key() : null;
  let origin;
  app.disable('x-powered-by');
  app.enable('strict routing');
  app.enable('case sensitive routing');
  app.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (!origin || req.socket.remoteAddress !== loopback || 'http://' + req.headers.host !== origin) return res.sendStatus(403);
    next();
  });
  const mailbox = connected && connectMailbox(app, () => origin, { controllerKey, publisherKey: key() });
  const decide = connected ? mailbox.decide : createLocalDecision(llamaPort, { key: llamaKey });
  app.all('/v1/decision', browserOnly(token), express.json({ strict: true, inflate: false, limit: '32kb' }),
    decisionHandler(decide, pending, mode));
  app.use((_req, res) => res.sendStatus(404));
  app.use((_error, _req, res, _next) => res.status(400).json({ error: 'Invalid inference request.' }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, resolve);
  });
  const port = server.address().port;
  origin = 'http://' + loopback + ':' + port;
  const url = readerLink({ start, singleSite, mode, port, token });
  async function close() {
    pending.abort();
    if (mailbox) mailbox.close();
    const stopped = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await stopped;
  }
  return { origin, url, controllerKey, close };
}

async function main(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    'single-site': { type: 'boolean' }, connected: { type: 'boolean' }, 'llama-port': { type: 'string' }
  } });
  if (positionals.length > 1) throw new Error('Usage: npm run browse -- [https://site/path] [--single-site] [--connected | --llama-port PORT]');
  const options = { start: positionals[0], singleSite: values['single-site'] };
  const port = values['llama-port'];
  if (!values.connected && port === undefined) {
    console.log(readerLink(options));
    return;
  }
  const session = await startInferenceBridge({ ...options, connected: values.connected,
    llamaPort: port === undefined ? undefined : Number(port), llamaKey: process.env.REPLOID_LLAMA_KEY });
  console.log('Open this private link on this computer. Press Ctrl+C to stop inference.\n' + session.url);
  if (session.controllerKey) console.log('Controller endpoint: ' + session.origin + '/api/external-brain\nPrivate controller key: ' + session.controllerKey);
  process.once('SIGINT', session.close);
  process.once('SIGTERM', session.close);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
