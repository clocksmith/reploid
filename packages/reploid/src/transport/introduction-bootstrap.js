import defaults from './introduction-policy.json' with { type: 'json' };
import { boundedSnapshot, verifyContact } from './introduction-records.js';
import { abortable, untilAborted } from '../cancellation.js';
import { freezeJson } from '../config/index.js';

/** Host-owned entry points, tried in retained-contact order, then configured order. Returns at the first that connects,
 * or with `every` tries each one whose computer is not connected yet. */
export async function bootstrapIntroductions({ introductions, routes, store, signal, isConnected, every = false,
  policy = defaults, onState = () => {} }) {
  if (!Array.isArray(routes) || routes.length > policy.maxBootstrapRoutes
    || new Set(routes.map(route => route.id)).size !== routes.length
    || routes.some(route => typeof route.id !== 'string' || !route.id || typeof route.open !== 'function')) {
    throw new Error('Explicit bounded introduction routes required');
  }
  signal?.throwIfAborted();
  const local = await (introductions.currentContact?.() ?? introductions.exportContact()), roomId = local.body.roomId;
  signal?.throwIfAborted();
  const loadSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(policy.messageTtlMs)]) : AbortSignal.timeout(policy.messageTtlMs);
  const loaded = store ? await abortable(() => store.load(), loadSignal) : [];
  const saved = boundedSnapshot(loaded, policy.maxMessageBytes);
  if (!Array.isArray(saved) || saved.length > policy.maxBootstrapRoutes) throw new Error('Invalid retained introduction routes');
  const retained = new Map();
  for (const entry of saved) {
    if (!routes.some(route => route.id === entry.routeId)) continue;
    try { retained.set(entry.routeId, await verifyContact(entry.contact, { roomId, policy })); }
    catch { /* Expired/corrupt records grant no authority. Reopen only configured routes. */ }
  }
  const ordered = [...routes].sort((a, b) => Number(retained.has(b.id)) - Number(retained.has(a.id)));
  const failures = [], connected = [];
  for (const route of ordered) {
    signal?.throwIfAborted();
    if (every && retained.has(route.id) && isConnected(retained.get(route.id).body.peerId)) continue;
    const timeout = AbortSignal.timeout(policy.messageTtlMs);
    const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let session, remotePeerId, expired = false;
    onState({ state: 'connecting', routeId: route.id });
    // Each step stops waiting when this route attempt's lifetime ends.
    const step = operation => untilAborted(operation, lifetime);
    try {
      session = await step(Promise.resolve(route.open({ contact: local, retainedContact: retained.get(route.id) || null,
        signal: lifetime, receive: packet => introductions.receive(null, 'reploid:introduction-signal', packet,
          answer => { if (!session || lifetime.aborted) throw new Error('Bootstrap route closed'); return session.publish(answer); })
      })).then(opened => { if (expired || lifetime.aborted) { opened?.close(); throw new Error('Stale bootstrap opening'); } return opened; }));
      if (!session || typeof session.publish !== 'function' || typeof session.close !== 'function') throw new Error('Invalid bootstrap session');
      const remote = await step(verifyContact(session.contact, { roomId, policy }));
      remotePeerId = remote.body.peerId;
      if (retained.has(route.id) && retained.get(route.id).body.participantId !== remote.body.participantId) throw new Error('Bootstrap participant changed');
      await step(introductions.connect(remote, packet => {
        lifetime.throwIfAborted(); return session.publish(packet);
      }, lifetime));
      while (!isConnected(remote.body.peerId)) {
        await step(new Promise(resolve => {
          const finish = () => { clearTimeout(timer); lifetime.removeEventListener('abort', finish); resolve(); };
          const timer = setTimeout(finish, 25);
          lifetime.addEventListener('abort', finish, { once: true });
        }));
      }
      lifetime.throwIfAborted();
      // Store public verified contact records, never keys, prompts or credentials.
      retained.set(route.id, remote);
      if (store) await step(store.save([...retained].slice(-policy.maxBootstrapRoutes)
        .map(([routeId, contact]) => ({ routeId, contact }))));
      onState({ state: 'connected', routeId: route.id, peerId: remote.body.peerId });
      connected.push({ routeId: route.id, peerId: remote.body.peerId });
      if (!every) return { ...connected[0], failures };
    } catch (error) {
      signal?.throwIfAborted();
      failures.push({ routeId: route.id, message: error.message });
      onState({ state: 'unavailable', routeId: route.id, message: error.message });
    } finally { expired = true; if (remotePeerId && !isConnected(remotePeerId)) introductions.cancelPending?.(remotePeerId); session?.close(); }
  }
  if (every && (connected.length || !failures.length)) return { ...(connected[0] ?? { routeId: null, peerId: null }), connected, failures };
  const error = new Error('No introduction route connected; supply a current invitation or reachable participant');
  error.failures = failures;
  throw error;
}

/** The limits both sides of an introduction keep to by default. */
export const introductionPolicy = freezeJson(structuredClone(defaults));

/**
 * The answering side of createWebSocketIntroductionRoute, for one connection of a host-owned endpoint: `receive` takes
 * its messages in order and rejects when the connection should end. Only `participants` are answered. The first message
 * must be a contact one of them signed for this room; after it, only that participant's own sealed records pass.
 */
export function createIntroductionEndpointSession({ getIntroductions, participants, send, policy = defaults }) {
  let sender = null, received = 0, work = Promise.resolve();
  const answer = async text => {
    if (typeof text !== 'string' || ++received > policy.maxMessagesPerWindow) throw new Error('Introduction endpoint allocation exhausted');
    const message = boundedSnapshot(JSON.parse(text), policy.maxMessageBytes), introductions = getIntroductions();
    if (!introductions) throw new Error('Introductions are closed');
    if (sender) {
      if (message?.type !== 'signal' || message.envelope?.forwarded !== false || message.envelope.record?.body?.participantId !== sender) {
        throw new Error('Unexpected introduction record');
      }
      await introductions.receive(null, 'reploid:introduction-signal', message.envelope, envelope => send({ type: 'signal', envelope }));
      return;
    }
    if (message?.type !== 'contact' || !participants.includes(message.contact?.body?.participantId)) throw new Error('This computer does not answer that participant');
    const contact = await introductions.currentContact();
    await verifyContact(message.contact, { roomId: contact.body.roomId, policy });
    sender = message.contact.body.participantId;
    send({ type: 'contact', contact });
  };
  return Object.freeze({ receive(text) { return work = work.then(() => answer(text)); } });
}

/** A participant-operated endpoint speaks contact/signal JSON; admission stays at endpoints. */
export function createWebSocketIntroductionRoute({ id, url, expectedParticipantId, maxMessageBytes = defaults.maxMessageBytes,
  WebSocket: Socket = globalThis.WebSocket }) {
  const parsed = new URL(url);
  if (!['wss:', 'ws:'].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.protocol === 'ws:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('Introduction endpoint requires WSS or loopback WS');
  }
  if (typeof expectedParticipantId !== 'string' || !expectedParticipantId.startsWith('peer:')) throw new Error('Pinned bootstrap participant required');
  return Object.freeze({ id, open({ contact, receive, signal }) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const socket = new Socket(url);
      let admitted = false, closed = false;
      const close = () => { if (closed) return; closed = true; signal.removeEventListener('abort', aborted); socket.close(); };
      const failed = error => { close(); reject(error); };
      const aborted = () => failed(signal.reason);
      signal.addEventListener('abort', aborted, { once: true });
      const publish = record => {
        signal.throwIfAborted();
        if (closed || socket.readyState !== Socket.OPEN || socket.bufferedAmount > maxMessageBytes) throw new Error('Bootstrap endpoint unavailable');
        socket.send(JSON.stringify(boundedSnapshot(record, maxMessageBytes))); return true;
      };
      socket.onopen = () => { try { publish({ type: 'contact', contact }); } catch (error) { failed(error); } };
      socket.onerror = () => failed(new Error('Bootstrap endpoint connection failed'));
      socket.onclose = () => failed(new Error('Bootstrap endpoint closed'));
      socket.onmessage = event => {
        try {
          if (closed || typeof event.data !== 'string' || new TextEncoder().encode(event.data).length > maxMessageBytes) throw new Error('Invalid bootstrap record size');
          const message = JSON.parse(event.data);
          if (!admitted) {
            if (message.type !== 'contact' || message.contact?.body?.participantId !== expectedParticipantId) throw new Error('Bootstrap endpoint identity mismatch');
            admitted = true;
            resolve({ contact: message.contact, publish: record => publish({ type: 'signal', envelope: record }), close });
          } else if (message.type === 'signal') Promise.resolve(receive(message.envelope)).catch(failed);
          else throw new Error('Unexpected bootstrap record');
        } catch (error) { failed(error); }
      };
    });
  } });
}
