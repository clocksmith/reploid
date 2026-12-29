// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCircleInvites } from '../../server/circles/invites.js';
import { createGuestAccess } from '../../server/circles/guest-access.js';
import { CIRCLE_JOIN_REQUEST, CIRCLE_JOIN_RESULT, CIRCLE_OWNER_RESULT, requestCircleJoin, requestCircleOwner }
  from '../../packages/reploid/src/transport/index.js';

const HOST = `peer:${'a'.repeat(24)}`;
const GUEST = `peer:${'b'.repeat(24)}`;
const OTHER = `peer:${'c'.repeat(24)}`;

/** Two endpoints joined by an in-memory channel; each peer id resolves to a verified participant. */
function pair(identities) {
  const handlers = { host: new Map(), guest: new Map() };
  const sent = [];
  const endpoint = (self, other) => ({
    getPeerBinding: peer => (peer === other ? { local: self, remote: other } : null),
    onMessage: (type, handler) => handlers[self].set(type, handler),
    sendToPeer: (peer, type, payload) => {
      sent.push({ from: self, type, payload: structuredClone(payload) });
      queueMicrotask(() => handlers[peer].get(type)?.(self, structuredClone(payload)));
      return true;
    }
  });
  return {
    sent,
    host: endpoint('host', 'guest'),
    guest: endpoint('guest', 'host'),
    verifyPeer: async peer => identities[peer],
    currentPeer: peer => identities[peer]
  };
}

describe('guest access over the mesh', () => {
  let directory, invites, access, time, busy;
  const issue = (maxRequests = 2) => invites.issue({ expiresAt: time + 60_000, maxRequests, maxOutputTokens: 256 });

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-guest-access-'));
    time = 1000; busy = false;
    invites = await openCircleInvites({ file: path.join(directory, 'invites.sqlite'), hostPeerId: HOST, hostLabel: 'Desk', now: () => time });
    access = createGuestAccess({ invites, hostParticipantId: HOST, isBusy: () => busy });
  });
  afterEach(async () => {
    access.close(); invites.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const join = async (net, token, identity = GUEST) => requestCircleJoin({ transport: net.guest, verifyPeer: net.verifyPeer,
    currentPeer: net.currentPeer, hostPeer: 'host', hostParticipantId: HOST, token, signal: AbortSignal.timeout(2000) })
    .then(result => ({ result, identity }));

  it('binds an invite to the verified guest once, and the token works on no other device', async () => {
    const invite = issue();
    const net = pair({ host: HOST, guest: GUEST });
    access.attach({ transport: net.host, verifyPeer: net.verifyPeer, currentPeer: net.currentPeer });
    const { result } = await join(net, invite.token);
    expect(result).toMatchObject({ hostParticipantId: HOST, hostLabel: 'Desk', remainingRequests: 2, maxOutputTokens: 256 });
    expect(access.inviteFor(GUEST)?.inviteId).toBe(invite.inviteId);
    // The token travels only in the join request to the verified host.
    expect(net.sent.filter(message => JSON.stringify(message.payload).includes(invite.token)).map(message => message.type)).toEqual([CIRCLE_JOIN_REQUEST]);

    const stolen = pair({ host: HOST, guest: OTHER });
    const otherAccess = createGuestAccess({ invites, hostParticipantId: HOST });
    otherAccess.attach({ transport: stolen.host, verifyPeer: stolen.verifyPeer, currentPeer: stolen.currentPeer });
    await expect(join(stolen, invite.token)).rejects.toThrow(/invalid, expired, revoked or already used/);
    expect(access.inviteFor(OTHER)).toBeNull();
    expect(stolen.sent.at(-1)).toMatchObject({ type: CIRCLE_JOIN_RESULT, payload: { joined: false } });
  });

  it('admits before disclosure only within the invite, defers while busy and stops on revocation', async () => {
    const invite = issue(2);
    invites.redeem({ token: invite.token, guestPeerId: GUEST });
    expect(access.admit({ participantId: OTHER, requestId: 'r0' })).toBe(false);

    busy = true;
    expect(access.admit({ participantId: GUEST, requestId: 'r1' })).toBe(false);
    expect(invites.lookup({ inviteId: invite.inviteId, guestPeerId: GUEST, hostPeerId: HOST }).usedRequests).toBe(0);

    busy = false;
    expect(access.admit({ participantId: GUEST, requestId: 'r1' })).toBe(true);
    expect(access.mayExecute({ participantId: GUEST, requestId: 'r1' })).toBe(true);
    expect(access.mayExecute({ participantId: GUEST, requestId: 'unadmitted' })).toBe(false);
    expect(access.settle({ participantId: GUEST, requestId: 'r1', outputTokens: 12 })).toMatchObject({ settled: true });

    invites.revoke(invite.inviteId);
    expect(access.admit({ participantId: GUEST, requestId: 'r2' })).toBe(false);
    expect(access.mayExecute({ participantId: GUEST, requestId: 'r1' })).toBe(false);
  });

  it('stops admitting when the invite has no requests left or has expired', async () => {
    const invite = issue(1);
    invites.redeem({ token: invite.token, guestPeerId: GUEST });
    expect(access.admit({ participantId: GUEST, requestId: 'r1' })).toBe(true);
    expect(access.admit({ participantId: GUEST, requestId: 'r2' })).toBe(false);

    const second = issue(5);
    invites.redeem({ token: second.token, guestPeerId: OTHER });
    time += 120_000;
    expect(access.admit({ participantId: OTHER, requestId: 'r3' })).toBe(false);
  });

  it.each(['revoked', 'expired'])('settles once against the %s invite after the guest accepts a replacement', reason => {
    const first = issue();
    const turn = { participantId: GUEST, requestId: 'finishing' };
    invites.redeem({ token: first.token, guestPeerId: GUEST });
    expect(access.admit(turn)).toBe(true);
    expect(access.mayExecute(turn)).toBe(true);
    if (reason === 'revoked') invites.revoke(first.inviteId);
    else time += 61_000;
    expect(access.admit({ ...turn, requestId: 'new' })).toBe(false);
    const replacement = issue();
    invites.redeem({ token: replacement.token, guestPeerId: GUEST });
    expect(access.mayExecute(turn)).toBe(false);
    expect(access.admit(turn)).toBe(false);
    expect(access.settle({ ...turn, participantId: OTHER })).toBeNull();
    const firstWrite = access.settle({ ...turn, outputTokens: 12 });
    expect(firstWrite).toMatchObject({ settled: true, record: { inviteId: first.inviteId, outputTokens: 12 } });
    expect(access.settle({ ...turn, outcome: 'stopped' })).toEqual({
      settled: false, alreadySettled: true, record: firstWrite.record
    });
    expect(access.inviteFor(GUEST)).toMatchObject({ inviteId: replacement.inviteId, usedRequests: 0 });
  });

  it('retains a revoked, unsettled turn when pruning the oldest expired or revoked invite', () => {
    const first = issue();
    const turn = { participantId: GUEST, requestId: 'waiting-for-receipt' };
    invites.redeem({ token: first.token, guestPeerId: GUEST });
    expect(access.admit(turn)).toBe(true);
    invites.revoke(first.inviteId);
    const other = issue();
    invites.revoke(other.inviteId);
    for (let i = 0; i < 255; i++) issue();
    expect(invites.list()).toHaveLength(256);
    expect(access.settle(turn)).toMatchObject({ settled: true, record: { inviteId: first.inviteId } });
  });

  it('rejects an owner command when the connection changes during verification', async () => {
    const net = pair({ host: HOST, guest: GUEST });
    const proof = Promise.withResolvers();
    access.attach({ ...net, transport: net.host, ownerPairing: { isOwner: id => id === GUEST }, verifyPeer: () => proof.promise });
    const controller = new AbortController();
    const request = { transport: net.guest, currentPeer: net.currentPeer, hostPeer: 'host', hostParticipantId: HOST,
      command: { op: 'circle-invites.issue', expiresAt: time + 1000, maxRequests: 2, maxOutputTokens: 32 } };
    await expect(requestCircleOwner({ ...request, hostParticipantId: OTHER })).rejects.toThrow('changed');
    expect(net.sent).toHaveLength(0);
    const result = requestCircleOwner({ ...request, signal: controller.signal });
    await Promise.resolve();
    net.host.getPeerBinding = () => ({ local: 'host', remote: 'reconnected' });
    proof.resolve(GUEST);
    await proof.promise;
    controller.abort();
    await expect(result).rejects.toThrow();
    expect(invites.list()).toEqual([]);
    expect(net.sent).toHaveLength(1);
  });

  it('rejects an invite reply delivered after the host binding changes', async () => {
    const net = pair({ host: HOST, guest: GUEST });
    access.attach({ ...net, transport: net.host, ownerPairing: { isOwner: id => id === GUEST } });
    const send = net.host.sendToPeer;
    net.host.sendToPeer = (...args) => {
      net.guest.getPeerBinding = () => ({ local: 'guest', remote: 'next-host' });
      return send(...args);
    };
    await expect(requestCircleOwner({ transport: net.guest, currentPeer: net.currentPeer, hostPeer: 'host',
      hostParticipantId: HOST, command: { op: 'circle-invites.list' } })).rejects.toThrow('changed');
  });

  it('bounds owner list frames and never returns a stored token', async () => {
    const net = pair({ host: HOST, guest: GUEST });
    access.attach({ ...net, transport: net.host, ownerPairing: { isOwner: id => id === GUEST } });
    for (let i = 0; i < 33; i++) issue();
    const list = await requestCircleOwner({ transport: net.guest, currentPeer: net.currentPeer, hostPeer: 'host',
      hostParticipantId: HOST, command: { op: 'circle-invites.list' } });
    expect(list.map(row => row.inviteId)).toEqual(invites.list().map(row => row.inviteId));
    expect(list.every(row => !('token' in row))).toBe(true);
    expect(net.sent.filter(m => m.type === CIRCLE_OWNER_RESULT).map(m => m.payload.offset)).toEqual([0, 32]);
  });
});
