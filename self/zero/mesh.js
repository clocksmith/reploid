/**
 * Zero's and X's turn on the Reploid network: pick the best model served now, ask for a whole answer, and continue one
 * that was cut off. It reaches the network only through the client API of the host it is given.
 */
import { openZeroHost, NETWORK_OFF, SERVER_COPY } from './request-inference.js';

// Peers appear one by one: the best model is awaited briefly before another is taken.
const FIND_MS = 45_000, PREFER_MS = 4_000, POLL_MS = 250;
const MAX_PARTS = 6, TAIL = 40;
// What the answering computer necessarily learns besides the text itself.
const EXECUTION = Object.freeze({ protection: 'plaintext', route: 'remote', participants: { kind: 'open' },
  allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] });
const continueFrom = tail => `Your reply was cut off after these exact characters: ${tail}
First repeat those characters exactly, then write the rest. Output nothing else.`;

/** Joins a continued answer on the characters it was asked to repeat; without that overlap the seam is unknown. */
export function joinAnswer(content, next) {
  const tail = content.slice(-TAIL), at = next.indexOf(tail);
  if (at < 0) throw new Error('The mesh could not finish its answer. Try again.');
  return content + next.slice(at + tail.length);
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
});

/** `openHost(hostOptions)` returns `{ inference, connect?, close? }`; by default openZeroHost: a chosen Node server or this page's own connection. */
export function createZeroMesh({ openHost = openZeroHost, findMs = FIND_MS, preferMs = PREFER_MS, onStatus = null, ...hostOptions } = {}) {
  const host = openHost(hostOptions), { inference } = host;
  // A host for a chosen Node server names it (`server`); the status line then names that server, not the network.
  const { server = null } = host;
  let status = { phase: 'idle', model: null, detail: server ? SERVER_COPY.label(server) : 'Reploid network' }, connected = false;
  const report = patch => {
    status = { ...status, ...patch };
    try { onStatus?.({ ...status }); } catch { /* status observation cannot affect execution */ }
  };

  async function connect() {
    if (!connected) report({ phase: 'connecting', detail: server ? SERVER_COPY.connecting(server) : 'Connecting to Reploid network' });
    try { await host.connect?.(); }
    catch (error) {
      if (error.code === NETWORK_OFF) report({ phase: 'opted-out', model: null, detail: 'Reploid mesh is turned off in this browser' });
      throw error;
    }
    connected = true;
    report({ phase: 'discovering', detail: 'Finding a ready computer' });
  }

  /** The first of `models` that another computer serves now. The best one is awaited briefly before another is taken. */
  async function find(models, signal) {
    for (const from = Date.now(), until = from + findMs; ;) {
      signal?.throwIfAborted();
      const { models: listed } = await inference.listModels({ signal });
      const model = (Date.now() - from < preferMs ? models.slice(0, 1) : models).find(({ id, identity }) => listed.some(row => row.id === id
        && row.identity === identity && !row.adapterIdentities.length && row.routes.some(({ route }) => route === 'remote')));
      if (model) return model;
      if (Date.now() >= until) {
        report({ phase: 'unavailable', model: null, detail: server ? SERVER_COPY.unavailable(server) : 'No ready computer on the Reploid network' });
        throw new Error('No computer on the Reploid mesh is ready. Nothing was sent. Try again.');
      }
      await pause(POLL_MS, signal);
    }
  }

  async function ask({ id, identity }, messages, signal) {
    const plan = await inference.prepare({ model: { id, identity }, execution: EXECUTION }, { signal });
    const run = await inference.run({ planId: plan.id, requestId: crypto.randomUUID(), input: { messages } }, { signal });
    const result = await run.result;
    signal?.throwIfAborted();
    if (result.status !== 'completed') throw Object.assign(new Error(result.error.message), { code: result.error.code });
    return result.output;
  }

  return Object.freeze({
    getStatus: () => ({ ...status }),
    /** One whole request to one computer serving one of `models` (each with its own fitted messages), best first. */
    async generate({ models, signal }) {
      signal?.throwIfAborted();
      await connect();
      const model = await find(models, signal);
      report({ phase: 'answering', model: model.id, detail: `Answering with ${model.id}` });
      let content = '';
      // A host limits one answer's length. The same model continues its own cut-off answer, a fixed number of times.
      for (let part = 0; part < MAX_PARTS; part++) {
        const messages = part ? [...model.messages, { role: 'assistant', content }, { role: 'user', content: continueFrom(content.slice(-TAIL)) }] : model.messages;
        const output = await ask(model, messages, signal);
        content = part ? joinAnswer(content, output.text) : output.text;
        if (output.stopReason !== 'max-tokens') {
          report({ phase: 'ready', model: model.id, detail: `Answered by ${model.id}` });
          return { content, model: model.id };
        }
      }
      throw new Error('The answer was too long for the mesh. Ask for something smaller.');
    },
    close: async () => { await host.close?.(); }
  });
}
