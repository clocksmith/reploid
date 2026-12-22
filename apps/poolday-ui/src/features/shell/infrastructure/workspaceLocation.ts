// The workspace location in the address bar: `?view=` and `threads=open`, with history entries so
// Back and Forward move between destinations. The drawers' state is the URL's.
import * as ownerPairing from '../../../../../poolday/host/owner-pairing.js';
import { BOTH_DRAWERS_MIN_WIDTH, HOME, parseView, type Destination, type WorkspaceLocation } from '../domain/navigation';

const { parseOwnerPairingUrl } = ownerPairing as unknown as { readonly parseOwnerPairingUrl: (href: string) => unknown };

/** Matches the phone layout in workspace.css. The external store updates only when this boolean changes. */
export const compactWorkspace = () => window.innerWidth <= 760;
export const subscribeViewport = (changed: () => void) => {
  window.addEventListener('resize', changed);
  return () => window.removeEventListener('resize', changed);
};

export const isWide = () => (window.innerWidth || 0) >= BOTH_DRAWERS_MIN_WIDTH;

/** The page an address shows when it names none: /work was made for asking; every other address opens at home. */
const defaultView = (pathname: string): Destination => (pathname.replace(/\/+$/, '') === '/work' ? 'chat' : HOME);

export function readLocation(): WorkspaceLocation {
  const url = new URL(window.location.href);
  const view = parseView(url.searchParams.get('view'), defaultView(url.pathname));
  const tab = url.searchParams.get('tab');
  const threads = url.searchParams.get('threads') === 'open';
  if (view === 'computers' && (tab === 'devices' || tab === 'contribute')) {
    return { view, threads, tab, pairingOpen: tab === 'devices' && url.searchParams.get('pair') === 'open' };
  }
  return { view, threads };
}

function writeComputersParams(params: URLSearchParams, location: WorkspaceLocation) {
  const tab = location.view === 'computers' ? location.tab : undefined;
  if (tab && tab !== 'network') params.set('tab', tab);
  else params.delete('tab');
  if (tab === 'devices' && location.pairingOpen) params.set('pair', 'open');
  else if (params.get('pair') === 'open') params.delete('pair');
}

/** The address of a location, keeping the room and other parameters; a pairing link's hash is dropped. */
export function hrefFor(location: WorkspaceLocation): string {
  const url = new URL(window.location.href);
  if (!['/', '/network', '/work'].includes(url.pathname) || (url.pathname === '/network' && location.view !== 'computers')) {
    url.pathname = '/';
  }
  if (parseOwnerPairingUrl(url.href)) url.hash = '';
  if (location.view === defaultView(url.pathname)) url.searchParams.delete('view');
  else url.searchParams.set('view', location.view);
  if (location.threads && location.view === 'conversation') url.searchParams.set('threads', 'open');
  else url.searchParams.delete('threads');
  writeComputersParams(url.searchParams, location);
  return url.pathname + url.search + url.hash;
}

const current = () => window.location.pathname + window.location.search + window.location.hash;

/** Records a location as a new history entry; `replace` rewrites the current one. */
export function writeLocation(location: WorkspaceLocation, { replace = false } = {}) {
  const href = hrefFor(location);
  if (href === current()) return;
  if (replace) window.history.replaceState(window.history.state, '', href);
  else window.history.pushState(window.history.state, '', href);
}

/** Calls back on Back and Forward. */
export function subscribeLocation(listener: () => void): () => void {
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}

/** Calls back when the window crosses the width where both drawers fit. */
export function subscribeWidth(listener: (wide: boolean) => void): () => void {
  let wide = isWide();
  const onResize = () => {
    if (isWide() !== wide) {
      wide = isWide();
      listener(wide);
    }
  };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}
