// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import rtcModule from '@roamhq/wrtc';
import { WebSocket } from 'ws';
import { describe, expect, it, vi } from 'vitest';
import { CANONICAL_CHAT_MODELS, createChatSession } from '../../apps/poolday/host/chat-session.js';
import { parseCircleInviteUrl } from '../../apps/poolday/host/circle-invites.js';
import { createTranscript } from '../../apps/poolday/host/decisions/transcript.js';
import { createCoalescedRefresh } from '../../apps/poolday/host/coalesced-refresh.js';
import { createWorkSwarm } from '../../shared/host/work-swarm.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createPeerGenerationMesh } from '../../packages/reploid/src/mesh/peer-generation.js';
import { createRoomIntroductionAdmission, createSwarmTransport, ownerPairingRoomMarker, requestCircleOwner } from '../../packages/reploid/src/transport/index.js';
import { createGuestAccess } from '../../server/circles/guest-access.js';
import { openOwnerPairing } from '../../server/circles/owner-pairing.js';
import { createNativeParticipant } from '../../server/native-participant-runtime.js';
import { openCircleInvites } from '../../server/circles/invites.js';
import { guestInviteLink } from '../../server/circles/owner-pairing-terminal.js';
import { PublicSwarmServer } from '../../server/public-swarm-server.js';
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };

const rtc = rtcModule.default ?? rtcModule;
class OriginWebSocket extends WebSocket {
  constructor(url, protocols) { super(url, protocols, { headers: { origin: 'http://localhost:8000' } }); }
}
const logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map(level => [level, () => {}]));
const ROOM = 'reploid-swarm-guest-mesh-185';
const MODEL = CANONICAL_CHAT_MODELS[0];
const PROMPT = 'Guest question about tide tables';

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key), dump: () => Object.fromEntries(data.entries()) };
}

describe('guest invites over the mesh (#185)', () => {
  it('joins one device, answers within the invite, and a revoked waiting guest sends zero prompt bytes to any host', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'reploid-guest-mesh-'));
    const signalingServer = new PublicSwarmServer({ logger, bootstrap: { ...bootstrap, allowLoopbackOrigins: true } });
    const httpServer = http.createServer();
    httpServer.on('upgrade', (req, socket, head) => signalingServer.handleUpgrade(req, socket, head));
    const signalingFrames = [];
    signalingServer.wss.on('connection', ws => {
      ws.on('message', data => signalingFrames.push(Buffer.from(data).toString('utf8')));
      const send = ws.send.bind(ws);
      ws.send = (data, ...args) => { signalingFrames.push(Buffer.from(data).toString('utf8')); return send(data, ...args); };
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const baseSignalingUrl = `ws://127.0.0.1:${httpServer.address().port}${bootstrap.path}`;
    const [hostIdentity, decoyIdentity] = await Promise.all([createSigningIdentity({ algorithm: 'Ed25519' }), createSigningIdentity({ algorithm: 'Ed25519' })]);
    const cleanups = [];
    let busy = false;
    const hostPrompts = [], decoyPrompts = [], generations = [];
    const sent = vi.spyOn(rtc.RTCDataChannel.prototype, 'send');
    const sentText = text => sent.mock.calls.some(([data]) => Buffer.from(data).includes(text));
    const release = Promise.withResolvers();

    async function startHost({ label, identity, roomId, token, onPrompt }) {
      const url = new URL(baseSignalingUrl);
      url.searchParams.set('scope', roomId === bootstrap.publicRoomId ? 'public' : 'private');
      url.searchParams.set('roomId', roomId);
      const config = resolveConfig({ overrides: {
        mesh: { enabled: true, executeJobs: true, roomId, maxInboundJobs: 1 },
        webrtc: { signalingUrl: url.href, broadcastRoomId: roomId, transportOrder: ['webrtc'], rtcConfig: { iceServers: [] } } } });
      const hub = new EventEmitter();
      const events = { emit: hub.emit.bind(hub), on(name, fn) { hub.on(name, fn); return () => hub.off(name, fn); } };
      const instanceId = `${label}-${randomUUID()}`;
      const admission = roomId === bootstrap.publicRoomId ? null : createRoomIntroductionAdmission({ roomId, token });
      const mesh = createPeerGenerationMesh({ config, ports: {
        instanceId, modelConfig: { id: MODEL.id }, admitsBeforeDisclosure: true,
        getExecutionState: () => ({ phase: busy ? 'executing' : 'ready', modelIdentity: MODEL.identity, adapterIdentities: [] }),
        identity: { ensure: async () => identity, sync: async () => {}, save: async () => {} },
        events, eventBus: events, utils: { logger, generateId: prefix => `${prefix}:${randomUUID()}` },
        authorize: async () => true,
        generate: async messages => {
          onPrompt(messages);
          return { model: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content: `reply-from-${label}`,
            completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 4, generatedTokenCount: 3, stopReason: 'eos-token' } };
        },
        createTransport: () => createSwarmTransport({ Utils: { logger, generateId: () => randomUUID() }, EventBus: events, config, ...rtc,
          WebSocket: OriginWebSocket, getSessionId: () => instanceId, getRtcConfig: async () => ({ iceServers: [] }),
          getRoomCredentials: () => ({ roomId, token }),
          introductions: { getIdentity: () => identity, ...(admission ? { createAdmission: admission.create } : {}), authorize: async req => req.roomId === roomId } })
      } });
      await mesh.connect();
      cleanups.push(() => mesh.close());
      return mesh;
    }

    function openGuestBrowser(storage = memoryStorage()) {
      let refresh = null;
      const defaultUrl = new URL(baseSignalingUrl);
      defaultUrl.searchParams.set('scope', 'public');
      defaultUrl.searchParams.set('roomId', bootstrap.publicRoomId);
      const sessionId = `guest-${randomUUID()}`;
      const swarm = createWorkSwarm({ storage, onChange: () => refresh?.request(), service: { getState: () => ({ phase: 'idle' }), subscribe: () => () => {} },
        createModelFiles: () => ({ attach: async () => {}, announce() {}, stop: async () => {}, close: async () => {}, getState: () => ({ sharing: false, preparing: false }) }),
        networkOptions: deps => ({ ...deps, ...rtc, WebSocket: OriginWebSocket, getSessionId: () => sessionId,
          config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: bootstrap.publicRoomId },
            webrtc: { signalingUrl: defaultUrl.href, broadcastRoomId: bootstrap.publicRoomId, transportOrder: ['webrtc'], rtcConfig: { iceServers: [] } } } }),
          getRtcConfig: async () => ({ iceServers: [] }), autoConnect: false, discoveryScope: 'public',
          getRoomCredentials: () => ({ roomId: bootstrap.publicRoomId, token: bootstrap.publicJoinMarker }), getInviteUrl: () => 'https://replo.id/' }) });
      const session = createChatSession({ storage, service: { getState: () => ({ phase: 'idle' }), subscribe: () => () => {} }, swarm });
      refresh = createCoalescedRefresh(() => session.refreshNetwork(), { minimumMs: 100 });
      const close = async () => { refresh?.close?.(); refresh = null; await session.close(); await swarm.close(); };
      cleanups.push(close);
      return { storage, swarm, session, close };
    }

    let invites;
    try {
      invites = await openCircleInvites({ file: path.join(directory, 'invites.sqlite'), hostPeerId: hostIdentity.peerId, hostLabel: 'Desk' });
      const guestAccess = createGuestAccess({ invites, hostParticipantId: hostIdentity.peerId });
      const ownerPairing = await openOwnerPairing({ file: path.join(directory, 'pairing.sqlite'), hostParticipantId: hostIdentity.peerId,
        onRequest: request => ownerPairing.decide(request.requestId, true) });
      cleanups.push(() => { ownerPairing.close(); guestAccess.close(); });
      const marker = ownerPairingRoomMarker(ROOM);
      await startHost({ label: 'decoy', identity: decoyIdentity, roomId: bootstrap.publicRoomId, token: bootstrap.publicJoinMarker,
        onPrompt: messages => decoyPrompts.push(messages) });
      // Exercise native admission and countersigned settlement. Only the resident model is scripted.
      const binding = { modelIdentity: MODEL.identity, adapterIdentities: [] };
      const host = await createNativeParticipant({ identity: hostIdentity, model: MODEL, modelDirectory: directory,
        executionMode: 'whole-model', rtc, WebSocket: OriginWebSocket, signalingUrl: baseSignalingUrl, roomId: ROOM,
        roomToken: marker, guestAccess, ownerPairing, logger, getRtcConfig: async () => ({ iceServers: [] }),
        nativeGpu: async () => { throw Error('Unexpected GPU request'); },
        createWholeModel: () => ({
          getState: () => ({ ...binding, ready: true, phase: busy ? 'executing' : 'ready' }),
          getExecutionState: () => ({ ...binding, phase: 'ready' }),
          supportedOperations: () => [], close() {},
          async generate(messages, _update, controls) {
            hostPrompts.push(messages);
            generations.push(controls);
            if (messages.at(-1).content === 'Guest follow-up') await release.promise;
            return { ...binding, model: MODEL.id, content: 'reply-from-desk',
              completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 4, generatedTokenCount: 3, stopReason: 'eos-token' } };
          }
        }) });
      cleanups.push(() => host.close());
      const owner = openGuestBrowser();
      expect(owner.session.circleInvites).toBeNull();
      await owner.session.ownerPairing.pair({ ...ownerPairing.issue(), roomId: ROOM, signal: AbortSignal.timeout(15000) });
      const port = owner.session.circleInvites;
      expect(await port.list()).toEqual([]);
      vi.stubGlobal('location', new URL('https://replo.id/'));
      const { link, inviteId } = await port.issue({ expiresAt: Date.now() + 3_600_000, maxRequests: 3, maxOutputTokens: 256 });
      vi.unstubAllGlobals();
      const issued = await port.list();
      expect(issued).toMatchObject([{ inviteId, status: 'active', revocationPolicy: 'finish' }]);
      expect(issued[0]).not.toHaveProperty('token');
      expect(new URL(link).search).toBe('');
      expect(link).not.toContain(marker);
      const parsed = parseCircleInviteUrl(link);
      expect(parsed).toEqual({ token: expect.any(String), hostPeerId: hostIdentity.peerId, roomId: ROOM });
      expect(link).toBe(guestInviteLink({ token: parsed.token, hostParticipantId: hostIdentity.peerId, room: ROOM }));
      expect(JSON.stringify(owner.storage.dump())).not.toContain(parsed.token);

      // Join from a fresh browser that starts in the public room.
      const guest = openGuestBrowser();
      await guest.swarm.connect({ automatic: false });
      const joined = await guest.session.guestJoin.join({ ...parsed, signal: AbortSignal.timeout(10000) });
      expect(joined).toMatchObject({ hostParticipantId: hostIdentity.peerId, hostLabel: 'Desk', roomId: ROOM, remainingRequests: 3 });
      expect(guest.swarm.getNetworkId()).toBe(ROOM);
      expect(signalingFrames.some(frame => frame.includes(parsed.token))).toBe(false);
      expect(JSON.stringify(guest.storage.dump())).not.toContain(parsed.token);
      await expect.poll(() => guest.session.guestJoin.state().status, { timeout: 8000 }).toBe('online');
      const channel = guest.swarm.getOwnerPairingChannel();
      const hostPeer = channel.transport.getConnectedPeers().find(p => channel.currentPeer(p.id) === hostIdentity.peerId).id;
      await expect(requestCircleOwner({ ...channel, hostPeer, hostParticipantId: hostIdentity.peerId,
        command: { op: 'circle-invites.revoke', inviteId } })).rejects.toThrow('declined');

      // The invite works on no second device.
      const thief = openGuestBrowser();
      await expect(thief.session.guestJoin.join({ ...parsed, signal: AbortSignal.timeout(8000) })).rejects.toThrow(/invalid, expired, revoked or already used/);

      // One answer within the invite, from the invited host only, settled against the invite.
      const policy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [hostIdentity.peerId] }, computation: 'plaintext' });
      await expect.poll(() => guest.session.getState().models?.find(model => model.id === MODEL.id)?.networkAvailability, { timeout: 8000 }).toBe('ready');
      const model = guest.session.getState().models.find(item => item.id === MODEL.id);
      const thread = guest.session.createThread({ model, privacy: policy, executionLocation: 'network' });
      await guest.session.send(thread, PROMPT);
      expect(hostPrompts.map(messages => JSON.stringify(messages).includes(PROMPT))).toEqual([true]);
      expect(sentText(PROMPT)).toBe(true);
      expect(generations[0].maxOutputTokens).toBe(256);
      const settlement = i => invites.getSettlement({ guestPeerId: generations[i].consumer, requestId: generations[i].requestId });
      await expect.poll(() => settlement(0), { timeout: 5000 }).toMatchObject({ inviteId, outputTokens: 3 });

      // A guest and the paired owner can both continue their own conversations.
      const ownThread = owner.session.createThread({ model, privacy: policy, executionLocation: 'network' });
      await owner.session.send(ownThread, 'Owner question');
      const follow = guest.session.send(thread, 'Guest follow-up');
      await expect.poll(() => hostPrompts.length, { timeout: 5000 }).toBe(3);
      sent.mockClear();
      const ownFollow = owner.session.send(ownThread, 'Owner follow-up');
      // The only advertised slot is occupied. The second browser can start its turn but keeps the text locally.
      await expect.poll(() => owner.session.getState().activeThread.attempts.length, { timeout: 5000 }).toBe(2);
      expect(sentText('Owner follow-up')).toBe(false);
      expect(hostPrompts).toHaveLength(3);
      release.resolve();
      await Promise.all([follow, ownFollow]);
      expect(hostPrompts.map(messages => messages.at(-1).content)).toEqual([PROMPT, 'Owner question', 'Guest follow-up', 'Owner follow-up']);
      expect(JSON.stringify(hostPrompts[3])).not.toContain(PROMPT);
      expect(JSON.stringify(hostPrompts[2])).not.toContain('Owner question');
      expect(generations[3].maxOutputTokens).toBeUndefined();
      expect(invites.list()[0].usedRequests).toBe(2);

      // Revoked while waiting for a busy host: nothing is reserved, no prompt reaches any computer.
      busy = true;
      sent.mockClear();
      const waiting = guest.session.send(thread, 'Withheld while waiting').catch(error => error);
      await expect.poll(() => sentText('reploid:generation-admit'), { timeout: 5000 }).toBe(true);
      expect(await port.revoke(inviteId)).toMatchObject({ inviteId, status: 'revoked' });
      busy = false;
      await waiting;
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(sentText('Withheld while waiting')).toBe(false);
      expect(hostPrompts).toHaveLength(4);
      expect(decoyPrompts).toEqual([]);
      expect(invites.list()[0]).toMatchObject({ status: 'revoked', usedRequests: 2 });
      const state = guest.session.getState();
      const declined = state.activeThread.attempts.at(-1);
      expect(declined.error).toBe('The provider declined this request. The prompt was not sent.');
      const transcript = createTranscript();
      const lastRow = snapshot => transcript.update(state.activeThread, { usable: true, busy: false, state: snapshot }).at(-1);
      const last = lastRow(state);
      expect(last.systemText).toContain('declined');
      expect(last.systemText).toMatch(/guest link.*revoked/i);
      expect(last.activity.readable).not.toContain('Sent to');
      expect(lastRow({ ...state, guestAccess: { hostParticipantId: decoyIdentity.peerId } }).systemText)
        .toBe('The computer declined this request.');

      // Two guests at once: one reloads while the other stays, finds the host again, and its next message arrives there.
      const joinAs = async tab => {
        const { token } = invites.issue({ expiresAt: Date.now() + 3_600_000, maxRequests: 3, maxOutputTokens: 256 });
        await tab.session.guestJoin.join({ token, hostPeerId: hostIdentity.peerId, roomId: ROOM, signal: AbortSignal.timeout(30000) });
      };
      const friend = openGuestBrowser(), returning = openGuestBrowser();
      await joinAs(friend); await joinAs(returning);
      await returning.close();
      // Another computer in the same private room offers the same model; it is not the host and must be sent nothing.
      const impostorPrompts = [];
      await startHost({ label: 'impostor', identity: decoyIdentity, roomId: ROOM, token: marker,
        onPrompt: messages => impostorPrompts.push(messages) });
      const reloaded = openGuestBrowser(returning.storage);
      await expect.poll(() => reloaded.session.guestJoin.state().status, { timeout: 30000 }).toBe('online');
      await expect.poll(() => reloaded.session.getState().models?.find(item => item.id === MODEL.id)?.networkAvailability, { timeout: 30000 }).toBe('ready');
      const again = reloaded.session.createThread({ model: reloaded.session.getState().models.find(item => item.id === MODEL.id), privacy: policy, executionLocation: 'network' });
      await reloaded.session.send(again, 'Back after a reload');
      expect(hostPrompts).toHaveLength(5);
      expect(JSON.stringify(hostPrompts.at(-1))).toContain('Back after a reload');
      expect(impostorPrompts).toEqual([]);
      expect(decoyPrompts).toEqual([]);
    } finally {
      release.resolve();
      vi.unstubAllGlobals();
      sent.mockRestore();
      for (const close of cleanups.reverse()) { try { await close(); } catch { /* best effort */ } }
      invites?.close();
      await signalingServer.close();
      httpServer.closeAllConnections?.();
      await new Promise(resolve => httpServer.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  }, 150000);
});
