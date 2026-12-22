/**
 * @fileoverview The one HTTP address where a computer answers the computers it is paired with, with no room and no
 * relay. A question is one signed JSON message in a POST and its answer is the response. `reploid jobs` and
 * `reploid checks` both answer and ask here.
 *
 * Only a question's size, its time to arrive and the number of open connections are bounded here. Who signed it, for whom
 * and whether it was asked before is for `answer` to check before it keeps or starts anything. Neither side trusts the
 * network: what is asked and answered is signed, not encrypted.
 */
import http from 'node:http';

const MAX_QUESTION_BYTES = 64 * 1024;
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;
const MAX_CONNECTIONS = 64;
// So one computer that only holds connections open does not keep the others out.
const MAX_CONNECTIONS_PER_ADDRESS = 16;
// How long a question may take to arrive; an answer may wait longer.
const ARRIVE_MS = 10_000;
const ASK_MS = 30_000;

/** An error whose message and HTTP status go to whoever asked. */
export const refusal = (status, message) => Object.assign(new Error(message), { status });

async function readJson(chunks, limit) {
  const kept = [];
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    if (bytes > limit) throw refusal(413, 'the message is too large');
    kept.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(kept).toString('utf8')); } catch { throw refusal(400, 'the message is not JSON'); }
}

/** Closes a connection of `server` from an address that already holds its share. */
function shareConnections(server) {
  const held = new Map();
  server.on('connection', socket => {
    const from = socket.remoteAddress, count = (held.get(from) ?? 0) + 1;
    held.set(from, count);
    socket.once('close', () => { if (held.get(from) > 1) held.set(from, held.get(from) - 1); else held.delete(from); });
    if (count > MAX_CONNECTIONS_PER_ADDRESS) socket.destroy();
  });
}

/**
 * Serves `path` on `host`:`port` (0 picks a free port) and resolves with its address and a close. `answer(message, { gone })`
 * resolves with the answer; `gone` aborts when the asker hangs up. An error without a status is this computer's own: it
 * goes to `onError`, and the asker hears only that there was one.
 */
export async function serveQuestions({ host, port, path, answer, onError = () => {} }) {
  const read = request => {
    if (request.method !== 'POST' || request.url !== path) throw refusal(404, 'not found');
    if (!/^application\/json\s*(;|$)/i.test(request.headers['content-type'] || '')) throw refusal(415, 'a question is JSON');
    return readJson(request, MAX_QUESTION_BYTES);
  };
  const server = http.createServer({ headersTimeout: ARRIVE_MS, requestTimeout: ARRIVE_MS, connectionsCheckingInterval: 2000 }, async (request, response) => {
    const left = new AbortController();
    response.once('close', () => left.abort());
    let status = 200, value;
    try { value = await answer(await read(request), { gone: left.signal }); }
    catch (error) {
      if (!error.status) onError(error);
      status = error.status || 500;
      value = { error: error.status ? error.message : 'this computer failed to answer' };
      // What is left of a refused question is not read.
      response.setHeader('Connection', 'close');
    }
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
  });
  server.maxConnections = MAX_CONNECTIONS;
  shareConnections(server);
  await new Promise((resolve, reject) => { server.once('error', reject).listen(port, host, resolve); });
  const bound = server.address().port;
  return {
    port: bound, address: `http://${host.includes(':') ? `[${host}]` : host}:${bound}${path}`,
    /** Whoever still reads an answer has a second to finish. */
    close: () => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); setTimeout(() => server.closeAllConnections(), 1000).unref(); })
  };
}

/** Asks `address` one question. A refusal throws with its `status`; a lost connection throws without one. */
export async function ask(address, message, { signal = null } = {}) {
  const limit = AbortSignal.timeout(ASK_MS);
  const response = await fetch(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message),
    redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit });
  // An answer that cannot be read is no refusal: something else may answer at that address for now.
  if (response.ok) return readJson(response.body, MAX_ANSWER_BYTES).catch(error => { throw error.status ? new Error(error.message) : error; });
  const refused = await readJson(response.body ?? [], MAX_QUESTION_BYTES).catch(() => { /* its status alone refuses */ });
  throw refusal(response.status, typeof refused?.error === 'string' ? refused.error : `The computer answered ${response.status}`);
}
