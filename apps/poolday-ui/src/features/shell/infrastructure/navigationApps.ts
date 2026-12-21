import * as context from '../../../../../poolday/host/product-context.js';
import * as peerRoom from '../../../../../poolday/pool/peer-room.js';
import { changesAwaitingReview } from '../../../../../poolday/host/decisions/settings.js';

const { getPeerRoomId } = context as unknown as { readonly getPeerRoomId: () => string };
const { DEFAULT_PEER_ROOM_ID } = peerRoom as unknown as { readonly DEFAULT_PEER_ROOM_ID: string };

/** The address of another product route in this room (shell-view.js roomHref). */
function roomHref(path: string): string {
  const url = new URL(path, 'https://reploid.invalid');
  const room = getPeerRoomId();
  if (room) url.searchParams.set('room', room);
  const implicit = (window as unknown as { REPLOID_POOL_ROOM_ID?: string }).REPLOID_POOL_ROOM_ID || DEFAULT_PEER_ROOM_ID;
  if (implicit === DEFAULT_PEER_ROOM_ID && url.searchParams.get('room') === DEFAULT_PEER_ROOM_ID) url.searchParams.delete('room');
  return withServer(url.pathname + url.search);
}

/** Keeps the Node server this page asks (`?server=`) on a link to another route, so the next page asks it too. */
function withServer(href: string): string {
  const server = new URL(window.location.href).searchParams.get('server');
  if (!server) return href;
  const url = new URL(href, 'https://reploid.invalid');
  url.searchParams.set('server', server);
  return url.pathname + url.search;
}

export const navigationApps = () => [
  { id: 'models', label: 'Models', href: roomHref('/models'), icon: 'model' },
  { id: 'improve', label: 'Changes', href: roomHref('/improve'), icon: 'activity' },
  { id: 'examples', label: 'Examples', href: withServer('/examples'), icon: 'copy' },
  { id: 'experiments', label: 'Experiments', href: withServer('/experiments'), icon: 'model' },
] as const;

export async function pendingChanges(host: object): Promise<number> {
  const evolution = (host as { evolution?: { list(): Promise<ReadonlyArray<{ status: string }>> } }).evolution;
  return evolution ? changesAwaitingReview(await evolution.list()) : 0;
}
