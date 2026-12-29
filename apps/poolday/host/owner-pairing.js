import {
  ownerPairingCode,
  ownerPairingRoomId,
  ownerParticipantId,
  requestCircleOwner,
  requestOwnerPairing,
  sendConnectionEcho
} from '../../../packages/reploid/src/transport/index.js';
import { describeCircleHost } from './circle-invites.js';
import { createHostRecheck, currentHostPeer, findVerifiedHostPeer, resolveVerifiedPeer } from './verified-host-peer.js';

const STORAGE_KEY = 'reploid.owner-paired-desktop:v1';
const DEFAULT_PEER_WAIT_MS = 6000;
const APPROVAL_WAIT_MS = 10 * 60 * 1000;
const validLabel = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 128;

/**
 * The pairing link a desktop shows. It names no computer: a desktop's name is private to its owner and stays in
 * device management. A link from an older desktop may still carry `name`; parseOwnerPairingUrl reads it for that.
 */
export function createOwnerPairingUrl({ hostParticipantId, code, roomId }, baseUrl = globalThis.location?.href || 'https://replo.id/') {
  if (!ownerParticipantId(hostParticipantId) || !ownerPairingCode(code)) {
    throw new Error('Valid desktop identity and 24-character pairing code are required');
  }
  if (roomId !== undefined && roomId !== null && roomId !== '' && !ownerPairingRoomId(roomId)) {
    throw new Error('Valid desktop room hint is required');
  }
  const url = new URL('/', baseUrl);
  const params = new URLSearchParams({ pair: code, host: hostParticipantId });
  if (ownerPairingRoomId(roomId)) params.set('room', roomId.trim());
  url.hash = params.toString();
  return url.href;
}

export function parseOwnerPairingUrl(value = globalThis.location?.href || '') {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (fragment.getAll('pair').length !== 1 || fragment.getAll('host').length !== 1) return null;
  if (fragment.getAll('name').length > 1 || fragment.getAll('room').length > 1) return null;
  const code = fragment.get('pair'), hostParticipantId = fragment.get('host');
  if (!ownerPairingCode(code) || !ownerParticipantId(hostParticipantId)) return null;
  const rawName = fragment.get('name'), rawRoom = fragment.get('room');
  if (rawName !== null && !validLabel(rawName)) return null;
  if (rawRoom !== null && !ownerPairingRoomId(rawRoom.trim())) return null;
  return {
    code,
    hostParticipantId,
    ...(rawName ? { hostLabel: rawName.trim() } : {}),
    ...(rawRoom ? { roomId: rawRoom.trim() } : {})
  };
}

function loadSaved(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem?.(STORAGE_KEY) || 'null');
    if (!parsed || !ownerParticipantId(parsed.hostParticipantId)) return null;
    const hostLabel = validLabel(parsed.hostLabel) ? parsed.hostLabel.trim() : parsed.hostParticipantId;
    const roomId = ownerPairingRoomId(parsed.roomId) ? parsed.roomId : null;
    return {
      hostParticipantId: parsed.hostParticipantId,
      hostLabel,
      roomId,
      pairedAt: Number.isSafeInteger(parsed.pairedAt) ? parsed.pairedAt : null
    };
  } catch {
    return null;
  }
}

/**
 * Browser-side owner pairing over WebRTC without any local address or room-token file.
 * Room hints are treated strictly as routing metadata, never authority.
 * Persists only the confirmed desktop identity and optional routing room hint; pairing codes are never stored.
 */
export function createBrowserOwnerPairing({
  storage = globalThis.localStorage,
  getChannel = () => null,
  connect = null,
  onChange = () => {},
  peerWaitMs = DEFAULT_PEER_WAIT_MS,
  now = Date.now
} = {}) {
  let saved = loadSaved(storage);
  let pairing = false;
  let pendingTarget = null;
  let error = '';
  let closed = false;
  let activeAbort = null;
  let diagnosticAbort = null;
  let invitePort = null;

  function closeInvitePort() {
    invitePort?.controller.abort(new Error('The paired computer connection changed.'));
    invitePort = null;
  }

  const findAndVerifyHostPeer = (hostParticipantId, targetRoomId, signal, waitMs) => findVerifiedHostPeer({
    getChannel, hostParticipantId, targetRoomId, signal, waitMs, now, isClosed: () => closed,
    unavailable: 'Desktop connection unavailable',
    notFound: 'Could not find the verified desktop on this connection. Confirm it is online and retry.'
  });

  function state() {
    if (pairing && pendingTarget) {
      const disclosure = describeCircleHost(pendingTarget.hostLabel, pendingTarget.hostParticipantId);
      return Object.freeze({
        status: 'pairing',
        paired: false,
        canSend: false,
        hostParticipantId: pendingTarget.hostParticipantId,
        hostLabel: disclosure.hostLabel,
        roomId: pendingTarget.roomId,
        disclosure,
        transportPath: null,
        readyModel: null,
        pairedAt: null,
        error
      });
    }
    if (!saved) {
      return Object.freeze({
        status: 'unpaired',
        paired: false,
        canSend: false,
        hostParticipantId: null,
        hostLabel: null,
        roomId: null,
        disclosure: null,
        transportPath: null,
        readyModel: null,
        pairedAt: null,
        error
      });
    }
    const disclosure = describeCircleHost(saved.hostLabel, saved.hostParticipantId);
    const live = resolveVerifiedPeer(getChannel(), saved.hostParticipantId, saved.roomId);
    if (live) {
      return Object.freeze({
        status: 'online',
        paired: true,
        canSend: true,
        hostParticipantId: saved.hostParticipantId,
        hostLabel: disclosure.hostLabel,
        roomId: saved.roomId,
        hostPeer: live.hostPeer,
        disclosure,
        transportPath: live.transportPath,
        readyModel: live.readyModel,
        pairedAt: saved.pairedAt,
        error
      });
    }
    return Object.freeze({
      status: 'offline',
      paired: true,
      canSend: false,
      hostParticipantId: saved.hostParticipantId,
      hostLabel: disclosure.hostLabel,
      roomId: saved.roomId,
      hostPeer: null,
      disclosure,
      transportPath: null,
      readyModel: null,
      pairedAt: saved.pairedAt,
      error
    });
  }

  async function pair({ hostParticipantId, code, hostLabel, roomId, signal, peerWaitMs: customWaitMs } = {}) {
    if (closed) throw new Error('Owner pairing is closed');
    if (pairing) throw new Error('Pairing is already waiting for desktop confirmation');
    if (!ownerParticipantId(hostParticipantId) || !ownerPairingCode(code)) {
      throw new Error('Enter a valid desktop ID and 24-character pairing code');
    }
    const targetRoomId = typeof roomId === 'string' && roomId.trim() ? roomId.trim() : null;
    if (targetRoomId !== null && !ownerPairingRoomId(targetRoomId)) {
      throw new Error('Desktop room hint is invalid');
    }
    const label = validLabel(hostLabel) ? hostLabel.trim() : hostParticipantId;
    const controller = new AbortController();
    activeAbort = controller;
    closeInvitePort();
    const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    pairing = true;
    pendingTarget = { hostParticipantId, hostLabel: label, roomId: targetRoomId };
    recheck.cancel();
    error = '';
    onChange();
    try {
      let channel = getChannel();
      const needsRoomSwitch = Boolean(targetRoomId && channel?.roomId !== targetRoomId);
      if ((!channel || needsRoomSwitch) && typeof connect === 'function') {
        await connect(targetRoomId ? { roomId: targetRoomId } : {});
        channel = getChannel();
      }
      requestSignal.throwIfAborted();
      if (!channel?.transport || typeof channel.verifyPeer !== 'function' || typeof channel.currentPeer !== 'function') {
        throw new Error('Connect to the Reploid network before pairing your desktop');
      }
      if (targetRoomId && channel.roomId !== targetRoomId) {
        throw new Error('Could not reach the desktop room specified in the pairing link');
      }
      const waitBudget = Number.isSafeInteger(customWaitMs) && customWaitMs >= 0 ? customWaitMs : peerWaitMs;
      const matched = await findAndVerifyHostPeer(hostParticipantId, targetRoomId, requestSignal, waitBudget);
      const confirmed = await requestOwnerPairing({
        transport: matched.channel.transport,
        verifyPeer: matched.channel.verifyPeer,
        currentPeer: matched.currentPeer,
        hostPeer: matched.hostPeer,
        hostParticipantId,
        code,
        signal: AbortSignal.any([requestSignal, AbortSignal.timeout(APPROVAL_WAIT_MS)])
      });
      if (closed) throw new Error('Owner pairing is closed');
      const resolvedRoom = targetRoomId || (ownerPairingRoomId(matched.channel.roomId) ? matched.channel.roomId : null);
      saved = {
        hostParticipantId: confirmed.hostParticipantId,
        hostLabel: label,
        roomId: resolvedRoom,
        pairedAt: now()
      };
      storage?.setItem?.(STORAGE_KEY, JSON.stringify(saved));
      error = '';
      return {
        ...saved,
        disclosure: describeCircleHost(saved.hostLabel, saved.hostParticipantId)
      };
    } catch (cause) {
      error = cause?.message || 'Owner pairing failed';
      throw cause;
    } finally {
      if (activeAbort === controller) activeAbort = null;
      pairing = false;
      pendingTarget = null;
      recheck.refresh(); // A pairing that failed leaves the earlier desktop remembered.
      if (!closed) onChange();
    }
  }

  async function reconnect() {
    if (closed || pairing || !saved || typeof connect !== 'function') return state();
    const channel = getChannel();
    const needsRoomSwitch = Boolean(saved.roomId && channel?.roomId !== saved.roomId);
    if (!channel || needsRoomSwitch) {
      await connect(saved.roomId ? { roomId: saved.roomId } : {});
    }
    refreshConnection();
    if (!closed) onChange();
    return state();
  }

  // Returning devices prove their identity again, even when they have no model to advertise.
  const recheck = createHostRecheck({ getChannel, target: () => closed || pairing ? null : saved, onVerified: () => onChange() });
  const refreshConnection = () => recheck.refresh();

  function connectionDetails() {
    const channel = getChannel();
    const live = saved && resolveVerifiedPeer(channel, saved.hostParticipantId, saved.roomId);
    return {
      path: live?.transportPath || null,
      introductions: channel?.getIntroductionState?.() || null
    };
  }

  /** A retained control must never send a command to a different paired computer. */
  function circleOwnerRequest() {
    const target = saved, channel = getChannel();
    const live = !closed && !pairing && target && resolveVerifiedPeer(channel, target.hostParticipantId, target.roomId);
    if (!live) { closeInvitePort(); return null; }
    const { transport } = channel, { hostPeer } = live;
    if (invitePort?.target !== target || invitePort.transport !== transport || invitePort.hostPeer !== hostPeer) {
      closeInvitePort();
      const controller = new AbortController();
      const request = command => requestCircleOwner({
        transport, hostPeer, hostParticipantId: target.hostParticipantId, command,
        currentPeer: peer => !closed && !pairing && saved === target
          ? currentHostPeer(getChannel(), transport, target.roomId, peer) : null,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
      });
      invitePort = { target, transport, hostPeer, request, controller };
    }
    return invitePort.request;
  }

  async function testConnection(requestedPath, onProgress) {
    if (diagnosticAbort) throw Error('A test message is already in progress.');
    const channel = getChannel(), participant = saved?.hostParticipantId;
    if (!participant) throw Error('Pair a computer before sending a test message.');
    const live = resolveVerifiedPeer(channel, participant, saved.roomId);
    if (closed || !live) throw Error('Open Reploid on the other computer.');
    const controller = new AbortController();
    diagnosticAbort = controller;
    try {
      return await sendConnectionEcho({ transport: channel.transport, peer: live.hostPeer, participant, requestedPath, onProgress,
        currentPeer: peer => saved?.hostParticipantId === participant
          ? currentHostPeer(getChannel(), channel.transport, saved.roomId, peer) : null,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]) });
    } catch (cause) {
      if (cause?.name === 'TimeoutError') throw Error('The paired computer did not finish the echo within 6 seconds. Check its connection and Reploid version.');
      throw cause;
    } finally { diagnosticAbort = null; }
  }

  async function retryRelay() {
    await reconnect();
    await getChannel()?.refreshRtcConfig?.();
  }

  function unpair() {
    closeInvitePort();
    activeAbort?.abort(new Error('Owner pairing cancelled'));
    diagnosticAbort?.abort(new Error('Computer forgotten.'));
    recheck.cancel();
    saved = null;
    error = '';
    storage?.removeItem?.(STORAGE_KEY);
    if (!closed) onChange();
  }

  function close() {
    if (closed) return;
    closed = true;
    closeInvitePort();
    activeAbort?.abort(new Error('Owner pairing closed'));
    diagnosticAbort?.abort(new Error('Connection closed.'));
    recheck.cancel();
    activeAbort = null;
  }

  return Object.freeze({ state, pair, reconnect, unpair, close, refreshConnection, connectionDetails, testConnection, retryRelay, circleOwnerRequest });
}
