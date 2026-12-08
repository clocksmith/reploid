import http from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountProviderProxyRoutes } from '../../server/proxy-providers.js';

// A real Express app over a fake vLLM upstream: the legacy /api/chat stream boundary.
const servers = [];
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => { servers.push(server); resolve(server.address().port); }));
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise(done => { server.closeAllConnections?.(); server.close(done); }))); });

async function proxyTo(upstream) {
  const upstreamPort = await listen(http.createServer(upstream));
  const app = express();
  app.use(express.json());
  const noop = (req, res, next) => next();
  mountProviderProxyRoutes(app, { VLLM_ENDPOINT: `http://127.0.0.1:${upstreamPort}`, getGeminiHeaders: () => ({}), requireServerAccess: noop,
    admitAnonymousInference: (req, res, next) => { req.publicInferenceAdmission = { policy: { provider: 'vllm', model: 'm' }, inputTokens: 1, outputTokens: 8 }; next(); } });
  return listen(http.createServer(app));
}
const ask = port => fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ provider: 'vllm', model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true }) });

describe('legacy /api/chat streaming', () => {
  it('ends a stream that fails upstream with an error event instead of crashing the process', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {});
    const crashes = [];
    const onRejection = error => crashes.push(error);
    process.on('unhandledRejection', onRejection);
    try {
      const port = await proxyTo((req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n');
        setTimeout(() => res.socket.destroy(), 20);
      });
      const body = await (await ask(port)).text();
      expect(body).toContain('"content":"Hel"');
      expect(body).toContain('"error":"The model stream failed"');
      expect(body).not.toMatch(/socket|ECONNRESET|terminated/i);
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(crashes).toEqual([]);
    } finally { process.off('unhandledRejection', onRejection); vi.restoreAllMocks(); }
  });

  it('stops the upstream request when the client leaves', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let upstreamClosed;
    const closed = new Promise(resolve => { upstreamClosed = resolve; });
    const port = await proxyTo((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"x"}}]}\n\n');
      const tick = setInterval(() => res.write('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'), 10);
      res.on('close', () => { clearInterval(tick); upstreamClosed(); });
    });
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'vllm', model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true }) });
    const reader = response.body.getReader(); await reader.read();
    controller.abort();
    await expect(Promise.race([closed.then(() => 'closed'), new Promise(resolve => setTimeout(() => resolve('still running'), 10000))])).resolves.toBe('closed');
    vi.restoreAllMocks();
  });
});
