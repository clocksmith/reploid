const refusesSwarm = mode => ['off', 'false'].includes(mode?.trim().toLowerCase());

/** An explicit off in the URL, or a saved choice to stay off the network, refuses every connection. */
export function isSwarmRefused({ location, storage }) {
  return refusesSwarm(new URL(location.href).searchParams.get('swarm')) || storage?.getItem('REPLOID_NETWORK_ENABLED_V2') === 'false';
}

/** Whether a page that joins only on request was asked to: by its URL, or by the saved setting. */
export function isSwarmRequested({ location, storage }) {
  if (isSwarmRefused({ location, storage })) return false;
  return !!new URL(location.href).searchParams.get('swarm') || storage?.getItem('REPLOID_SWARM_ENABLED') === 'true';
}

/** Pure discovery selection. Namespace membership grants no resource permission. */
export function resolveSwarmJoin({ location, storage, policy }) {
  const url = new URL(location.href);
  const mode = url.searchParams.get('swarm');
  const disabled = isSwarmRefused({ location, storage });
  const room = url.searchParams.get('room');
  // Application room links are not invitations. Preserve explicitly scoped legacy links.
  const legacyInvitation = room && (room.startsWith('reploid-swarm-') || url.searchParams.has('swarmToken'))
    ? room : null;
  const privateRoom = mode && !['true', 'public'].includes(mode) && !refusesSwarm(mode)
    ? mode : mode === 'public' ? null : legacyInvitation;
  if (!privateRoom) return { scope: 'public', roomId: policy.publicRoomId,
    token: policy.publicJoinMarker, autoConnect: policy.autoConnect && !disabled };
  const roomId = privateRoom.startsWith('reploid-swarm-') ? privateRoom : `reploid-swarm-${privateRoom}`;
  const token = url.searchParams.get('swarmToken') || storage?.getItem(`REPLOID_SWARM_TOKEN:${roomId}`);
  if (!/^reploid-swarm-[a-z0-9][a-z0-9_-]{0,127}$/i.test(roomId) || roomId === policy.publicRoomId
    || typeof token !== 'string' || token.length < 32) throw new Error('Private invitation requires its room capability');
  return { scope: 'private', roomId, token, autoConnect: policy.autoConnect && !disabled };
}

export function resolveSwarmSignalingUrl({ location, policy, join, privateOverride }) {
  const page = new URL(location.href);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(page.hostname);
  const endpoint = join.scope === 'private' && privateOverride ? privateOverride
    : join.scope === 'private' && local ? `${page.protocol === 'https:' ? 'wss:' : 'ws:'}//${page.host}${policy.path}` : policy.signalingUrl;
  const url = new URL(endpoint, page);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error('Invalid swarm signaling endpoint');
  url.searchParams.set('scope', join.scope);
  // Route to the namespace owner before the capability is sent in the join frame.
  url.searchParams.set('roomId', join.roomId);
  return url.href;
}
