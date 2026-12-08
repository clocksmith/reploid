import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import SignalingServer from '../../server/signaling-server.js';
import { resolveInferenceServiceConfig } from '../../server/inference-service.js';
import { createStandaloneSignalingServer } from '../../server/reploid-signaling.js';

const ROOM_CAPABILITY = 'test-room-capability-4ac3c462b01e4bce9ca7';

const waitForMessage = (socket, predicate, timeoutMs = 3000) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for message'));
    }, timeoutMs);

    const onMessage = (raw) => {
      const parsed = JSON.parse(raw.toString());
      if (!predicate(parsed)) return;
      cleanup();
      resolve(parsed);
    };

    const onError = (error) => {
      cleanup();
      reject(error);
    };

    const cleanup = () => {
      clearTimeout(timeout);
      socket.off('message', onMessage);
      socket.off('error', onError);
    };

    socket.on('message', onMessage);
    socket.on('error', onError);
  });

const waitForCollectedMessage = (messages, predicate, timeoutMs = 3000) =>
  new Promise((resolve, reject) => {
    const startedAt = Date.now();

    const timer = setInterval(() => {
      const matched = messages.find((message) => predicate(message));
      if (matched) {
        clearInterval(timer);
        resolve(matched);
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for collected message'));
      }
    }, 10);
  });

describe('SignalingServer', () => {
  let server;
  let signalingServer;
  let port;

  afterEach(async () => {
    signalingServer?.close();
    if (server?.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function bootServer(options = {}) {
    server = http.createServer((req, res) => {
      res.statusCode = 404;
      res.end('not found');
    });

    signalingServer = new SignalingServer({
      path: '/signaling',
      heartbeatInterval: 1000,
      peerTimeout: 3000,
      ...options
    });

    server.on('upgrade', (req, socket, head) => {
      if (signalingServer.shouldHandle(req)) {
        signalingServer.handleUpgrade(req, socket, head);
        return;
      }

      socket.destroy();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  }

  it('answers an absent target and a target in another private room alike, without ending the sender', async () => {
    await bootServer();
    const join = async (peerId, roomId) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
      const frames = [];
      socket.on('message', raw => frames.push(JSON.parse(raw.toString())));
      await new Promise(resolve => socket.once('open', resolve));
      const send = message => socket.send(JSON.stringify({ peerId, ...message }));
      send({ type: 'join', roomId, token: ROOM_CAPABILITY });
      await waitForCollectedMessage(frames, frame => frame.type === 'joined');
      return { socket, frames, send };
    };
    const sender = await join('peer-sender', 'reploid-swarm-one'), neighbor = await join('peer-neighbor', 'reploid-swarm-one');
    const departed = await join('peer-departed', 'reploid-swarm-one'), other = await join('peer-elsewhere', 'reploid-swarm-two');
    departed.socket.close();
    await waitForCollectedMessage(sender.frames, frame => frame.type === 'peer-left');
    sender.frames.length = 0;

    const requests = [
      { type: 'offer', offer: { type: 'offer', sdp: 'late' } }, { type: 'answer', answer: { type: 'answer', sdp: 'late' } },
      { type: 'ice-candidate', candidate: { candidate: '' } },
      { type: 'relay-message', envelope: { protocolVersion: 1, type: 'ping', peerId: 'peer-sender', timestamp: 1, payload: {}, payloadSize: 2 } }
    ];
    const targets = ['peer-never-joined', 'peer-departed', 'peer-elsewhere'];
    for (const request of requests) for (const targetPeer of targets) sender.send({ ...request, targetPeer });
    const expected = requests.flatMap(() => targets.map(targetPeer => ({
      type: 'peer-unavailable', targetPeer, error: 'Target peer is not in this namespace', code: 'peer_unavailable' })));
    await expect.poll(() => sender.frames.length).toBeGreaterThanOrEqual(expected.length);
    expect(sender.frames).toEqual(expected);
    expect(other.frames.map(frame => frame.type)).not.toContain('offer');
    expect(other.frames.map(frame => frame.type)).not.toContain('relay-message');

    // The sender keeps its membership and its other negotiations.
    sender.send({ ...requests[0], targetPeer: 'peer-neighbor' });
    expect((await waitForCollectedMessage(neighbor.frames, frame => frame.type === 'offer')).peerId).toBe('peer-sender');
    expect(sender.socket.readyState).toBe(WebSocket.OPEN);
    for (const peer of [sender, neighbor, other]) peer.socket.close();
  });

  it('forwards strict WebRTC signaling messages between peers in the same room', async () => {
    await bootServer();

    const roomId = 'reploid-swarm-openclaw';
    const token = ROOM_CAPABILITY;
    const peerA = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
    const peerB = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });

    await Promise.all([
      new Promise((resolve) => peerA.once('open', resolve)),
      new Promise((resolve) => peerB.once('open', resolve))
    ]);

    // Each join is awaited before the next, so no reply can arrive before its listener.
    const joinedA = waitForMessage(peerA, (message) => message.type === 'joined');
    peerA.send(JSON.stringify({ type: 'join', peerId: 'peer_alpha', roomId, token }));
    await joinedA;
    const joinB = waitForMessage(peerB, (message) => message.type === 'joined');
    peerB.send(JSON.stringify({ type: 'join', peerId: 'peer_beta', roomId, token }));
    const joinedB = await joinB;

    expect(joinedB.peers).toContain('peer_alpha');

    peerA.send(JSON.stringify({
      type: 'offer',
      peerId: 'peer_alpha',
      roomId,
      targetPeer: 'peer_beta',
      offer: { type: 'offer', sdp: 'fake-sdp' }
    }));

    const forwarded = await waitForMessage(peerB, (message) => message.type === 'offer');
    expect(forwarded.peerId).toBe('peer_alpha');
    expect(forwarded.targetPeer).toBe('peer_beta');
    expect(forwarded.offer).toEqual({ type: 'offer', sdp: 'fake-sdp' });

    peerA.close();
    peerB.close();
  });

  it('keeps rosters and membership notices inside a room', async () => {
    await bootServer();
    const join = async (peerId, roomId, token = ROOM_CAPABILITY) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false }), messages = [];
      socket.on('message', raw => messages.push(JSON.parse(raw.toString())));
      await new Promise(resolve => socket.once('open', resolve));
      socket.send(JSON.stringify({ type: 'join', peerId, roomId, token }));
      const joined = await waitForCollectedMessage(messages, message => message.type === 'joined');
      return { socket, messages, joined, notices: type => messages.filter(message => message.type === type).map(message => message.peerId) };
    };
    const first = await join('peer_alpha', 'reploid-swarm-room-a');
    const second = await join('peer_beta', 'reploid-swarm-room-a');
    const other = await join('peer_gamma', 'reploid-swarm-room-b');
    expect([first, second, other].map(peer => peer.joined.peers)).toEqual([[], ['peer_alpha'], []]);
    await waitForCollectedMessage(first.messages, message => message.type === 'peer-joined');

    other.socket.close();
    await expect.poll(() => signalingServer.getStats().rooms.length).toBe(1);
    second.socket.close();
    await waitForCollectedMessage(first.messages, message => message.type === 'peer-left');
    expect(first.notices('peer-joined')).toEqual(['peer_beta']);
    expect(first.notices('peer-left')).toEqual(['peer_beta']);
    expect(other.notices('peer-joined')).toEqual([]);
    first.socket.close();
  });

  it('rejects unsupported message types after join', async () => {
    await bootServer();

    const socket = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
    await new Promise((resolve) => socket.once('open', resolve));

    socket.send(JSON.stringify({
      type: 'join',
      peerId: 'peer_alpha',
      roomId: 'reploid-swarm-openclaw',
      token: ROOM_CAPABILITY
    }));
    await waitForMessage(socket, (message) => message.type === 'joined');

    socket.send(JSON.stringify({
      type: 'broadcast',
      peerId: 'peer_alpha',
      roomId: 'reploid-swarm-openclaw',
      data: { nope: true }
    }));

    const error = await waitForMessage(socket, (message) => message.type === 'error');
    expect(error.error).toContain('Unsupported message type');

    socket.close();
  });

  it('rejects non-loopback origins when localOnly mode is enabled', async () => {
    await bootServer({ localOnly: true });

    await expect(new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/signaling`, {
        origin: 'https://evil.example',
        perMessageDeflate: false
      });
      socket.once('open', resolve);
      socket.once('unexpected-response', (_req, res) => {
        if (res.statusCode === 403) {
          resolve(res.statusCode);
          return;
        }
        reject(new Error(`Unexpected status: ${res.statusCode}`));
      });
      socket.once('error', () => {
        // unexpected-response carries the assertion.
      });
    })).resolves.toBe(403);
  });

  it('keeps a private room bound to its capability after every member leaves', async () => {
    await bootServer();
    const roomId = 'reploid-swarm-emptied-room';
    const open = () => new Promise((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
      socket.once('open', () => resolve(socket));
    });
    const owner = await open();
    owner.send(JSON.stringify({ type: 'join', peerId: 'peer_owner', roomId, token: ROOM_CAPABILITY }));
    await waitForMessage(owner, (message) => message.type === 'joined');
    owner.close();
    await new Promise((resolve) => {
      const check = setInterval(() => { if (!signalingServer.rooms.has(roomId)) { clearInterval(check); resolve(); } }, 10);
    });

    const intruder = await open();
    intruder.send(JSON.stringify({ type: 'join', peerId: 'peer_intruder', roomId, token: 'different-capability-9a7612441ff64439b42d' }));
    await expect(waitForMessage(intruder, (message) => message.type === 'error'))
      .resolves.toMatchObject({ error: 'Unauthorized room access' });
    intruder.close();

    const returning = await open();
    returning.send(JSON.stringify({ type: 'join', peerId: 'peer_owner', roomId, token: ROOM_CAPABILITY }));
    await waitForMessage(returning, (message) => message.type === 'joined');
    returning.close();

    // After the retention period an emptied room's name is free again.
    signalingServer.vacatedRooms.set(roomId, 0);
    signalingServer.rooms.delete(roomId);
    signalingServer.pruneRoomCapabilities();
    expect(signalingServer.roomCapabilities.has(roomId)).toBe(false);
  });

  it('binds a room to its first capability and never replaces an existing peer ID', async () => {
    await bootServer();
    const roomId = 'reploid-swarm-private-room';
    const peerA = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
    const peerB = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
    await Promise.all([
      new Promise((resolve) => peerA.once('open', resolve)),
      new Promise((resolve) => peerB.once('open', resolve))
    ]);

    peerA.send(JSON.stringify({
      type: 'join', peerId: 'peer_alpha', roomId, token: ROOM_CAPABILITY
    }));
    await waitForMessage(peerA, (message) => message.type === 'joined');

    peerB.send(JSON.stringify({
      type: 'join', peerId: 'peer_beta', roomId, token: 'different-capability-9a7612441ff64439b42d'
    }));
    await expect(waitForMessage(peerB, (message) => message.type === 'error'))
      .resolves.toMatchObject({ error: 'Unauthorized room access' });

    peerB.send(JSON.stringify({
      type: 'join', peerId: 'peer_alpha', roomId, token: ROOM_CAPABILITY
    }));
    await expect(waitForMessage(peerB, (message) => message.type === 'error'))
      .resolves.toMatchObject({ error: 'peerId is already connected' });
    expect(signalingServer.getStats().rooms[0].peers).toEqual(['peer_alpha']);

    peerA.close();
    peerB.close();
  });

  it('syncs a server-backed inference peer and relays generation results', async () => {
    const providerPeerId = 'peer_signal_provider';
    const virtualPeer = {
      peerId: providerPeerId,
      metadata: {
        transport: 'signaling-relay',
        capabilities: ['generation']
      },
      matchesRoom: () => true,
      async onPeerJoined({ targetPeerId, sendEnvelope }) {
        sendEnvelope(targetPeerId, {
          protocolVersion: 1,
          type: 'reploid:peer-advertisement',
          peerId: providerPeerId,
          timestamp: Date.now(),
          payload: {
            kind: 'peer_advertisement',
            peerId: providerPeerId,
            swarmEnabled: true,
            hasInference: true,
            capabilities: ['generation'],
            updatedAt: Date.now()
          },
          payloadSize: 0
        });
      },
      async onMessage({ sourcePeerId, envelope, sendEnvelope }) {
        if (envelope.type !== 'reploid:generation-request') {
          return;
        }

        sendEnvelope(sourcePeerId, {
          protocolVersion: 1,
          type: 'reploid:generation-result',
          peerId: providerPeerId,
          timestamp: Date.now(),
          payload: {
            requestId: envelope.payload.requestId,
            response: {
              content: 'server inference response',
              raw: 'server inference response',
              provider: 'openai',
              model: 'gpt-test',
              timestamp: Date.now()
            }
          },
          payloadSize: 0
        });
      }
    };

    await bootServer({ virtualPeers: [virtualPeer] });

    const roomId = 'reploid-swarm-openclaw';
    const token = ROOM_CAPABILITY;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/signaling`, { perMessageDeflate: false });
    const messages = [];
    socket.on('message', (raw) => {
      messages.push(JSON.parse(raw.toString()));
    });
    await new Promise((resolve) => socket.once('open', resolve));

    socket.send(JSON.stringify({ type: 'join', peerId: 'peer_alpha', roomId, token }));

    await waitForCollectedMessage(messages, (message) => message.type === 'joined');
    const virtualJoined = await waitForCollectedMessage(
      messages,
      (message) => message.type === 'peer-joined' && message.peerId === providerPeerId
    );
    expect(virtualJoined.metadata.transport).toBe('signaling-relay');

    const advertisement = await waitForCollectedMessage(
      messages,
      (message) => message.type === 'relay-message' && message.peerId === providerPeerId
    );
    expect(advertisement.envelope.type).toBe('reploid:peer-advertisement');

    socket.send(JSON.stringify({
      type: 'relay-message',
      peerId: 'peer_alpha',
      roomId,
      targetPeer: providerPeerId,
      envelope: {
        protocolVersion: 1,
        type: 'reploid:generation-request',
        peerId: 'peer_alpha',
        timestamp: Date.now(),
        payload: {
          requestId: 'req-1',
          messages: [{ role: 'user', content: 'Hello from test' }]
        },
        payloadSize: 0
      }
    }));

    const result = await waitForCollectedMessage(
      messages,
      (message) => message.type === 'relay-message' && message.envelope?.type === 'reploid:generation-result'
    );

    expect(result.peerId).toBe(providerPeerId);
    expect(result.envelope.payload.requestId).toBe('req-1');
    expect(result.envelope.payload.response.content).toBe('server inference response');

    socket.close();
  });

  it('defaults env-backed Gemini inference to Gemini 3.5 Flash', () => {
    const config = resolveInferenceServiceConfig({
      env: {
        GEMINI_API_KEY: 'gemini-key'
      }
    });

    expect(config.provider).toBe('gemini');
    expect(config.model).toBe('gemini-3.5-flash');
    expect(config.peerAvailable).toBe(true);
  });

  it('serves env-backed chat and proxy status from the standalone server', async () => {
    const inferenceService = {
      getConfig: () => ({
        provider: 'openai',
        model: 'gpt-test'
      }),
      getProxyStatus: () => ({
        proxyAvailable: true,
        hasApiKey: true,
        providers: {
          gemini: false,
          openai: true,
          anthropic: false,
          groq: false,
          ollama: true,
          vllm: true
        },
        primaryProvider: 'openai',
        primaryModel: 'gpt-test',
        peerAvailable: true,
        localEndpoint: 'http://localhost:11434',
        vllmEndpoint: 'http://localhost:8000'
      }),
      isPeerAvailable: () => true,
      generate: async ({ provider, model, messages }) => ({
        content: `${provider}:${model}:${messages[0].content}`,
        raw: `${provider}:${model}:${messages[0].content}`,
        provider,
        model,
        timestamp: Date.now()
      })
    };

    const instance = createStandaloneSignalingServer({
      host: '127.0.0.1',
      port: 0,
      inferenceService
    });

    server = instance.server;
    signalingServer = instance.signalingServer;

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const statusResponse = await fetch(`http://127.0.0.1:${port}/api/proxy-status`);
    expect(statusResponse.ok).toBe(true);
    const status = await statusResponse.json();
    expect(status.primaryProvider).toBe('openai');
    expect(status.peerAvailable).toBe(true);

    const chatResponse = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-test',
        messages: [{ role: 'user', content: 'hello-http' }]
      })
    });

    expect(chatResponse.ok).toBe(true);
    const chat = await chatResponse.json();
    expect(chat.content).toBe('openai:gpt-test:hello-http');
  });

  it('admits /api/chat only for callers the WebSocket admits, and never echoes other origins', async () => {
    const calls = [];
    const inferenceService = { isPeerAvailable: () => false, getProxyStatus: () => ({ primaryProvider: 'openai', primaryModel: 'm', peerAvailable: false }),
      generate: async (request) => { calls.push(request); return { content: 'ok' }; } };
    const instance = createStandaloneSignalingServer({ host: '127.0.0.1', port: 0, localOnly: false, accessToken: 'secret-token',
      allowedOrigins: ['https://allowed.example'], inferenceService });
    server = instance.server;
    signalingServer = instance.signalingServer;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    const chat = (headers) => fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] }) });

    expect((await chat({})).status).toBe(403);
    expect((await chat({ Authorization: 'Bearer wrong' })).status).toBe(403);
    const foreign = await chat({ Authorization: 'Bearer secret-token', Origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    expect(calls).toHaveLength(0);

    const allowed = await chat({ Authorization: 'Bearer secret-token', Origin: 'https://allowed.example' });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://allowed.example');
    expect(calls).toHaveLength(1);
  });

  it('refuses /api/chat from a non-loopback page origin in local-only mode', async () => {
    const inferenceService = { isPeerAvailable: () => false, getProxyStatus: () => ({ primaryProvider: 'openai', primaryModel: 'm', peerAvailable: false }),
      generate: async () => ({ content: 'ok' }) };
    const instance = createStandaloneSignalingServer({ host: '127.0.0.1', port: 0, inferenceService });
    server = instance.server;
    signalingServer = instance.signalingServer;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    const body = JSON.stringify({ provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    const fromPage = await fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', Origin: 'https://any-website.example' } });
    expect(fromPage.status).toBe(403);
    const fromLocalApp = await fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8000' } });
    expect(fromLocalApp.status).toBe(200);
  });

  it('forwards accessToken and allowedOrigins in createStandaloneSignalingServer', async () => {
    const instance = createStandaloneSignalingServer({
      host: '127.0.0.1',
      port: 0,
      localOnly: false,
      accessToken: 'secret-token',
      allowedOrigins: ['https://allowed.example']
    });
    server = instance.server;
    signalingServer = instance.signalingServer;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const deniedOrigin = new WebSocket(`ws://127.0.0.1:${port}/signaling?access_token=secret-token`, {
      headers: { Origin: 'https://blocked.example' }
    });
    const deniedOriginError = await new Promise((resolve) => deniedOrigin.once('unexpected-response', (_req, res) => resolve(res.statusCode)));
    expect(deniedOriginError).toBe(403);

    const deniedToken = new WebSocket(`ws://127.0.0.1:${port}/signaling?access_token=wrong-token`, {
      headers: { Origin: 'https://allowed.example' }
    });
    const deniedTokenError = await new Promise((resolve) => deniedToken.once('unexpected-response', (_req, res) => resolve(res.statusCode)));
    expect(deniedTokenError).toBe(403);

    const allowed = new WebSocket(`ws://127.0.0.1:${port}/signaling?access_token=secret-token`, {
      headers: { Origin: 'https://allowed.example' }
    });
    const welcome = await waitForMessage(allowed, (msg) => msg.type === 'welcome');
    expect(welcome.type).toBe('welcome');
    allowed.close();
  });
});
