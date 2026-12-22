/**
 * The workspace's destinations: Mesh (the computers this browser can reach, and home), Jobs, Chat and Settings. Chat
 * also has the Threads drawer on its start side and Conversation details on its end side. The address bar records them
 * (`?view=`, and `threads=open` while both drawers are open), so Back and Forward move between them.
 */
export type WorkspaceView = 'computers' | 'jobs' | 'chat' | 'threads' | 'conversation' | 'settings';

/** The pages a person switches between. Mesh keeps the view name its links have always had. */
export type Destination = 'computers' | 'jobs' | 'chat' | 'settings';
export const DESTINATIONS: ReadonlyArray<Destination> = ['computers', 'jobs', 'chat', 'settings'];
export const HOME: Destination = 'computers';

export type WorkspaceLocation = {
  readonly view: WorkspaceView;
  /** The Threads drawer is open beside Conversation details. */
  readonly threads: boolean;
  /** Which part of Mesh shows: its first screen, sharing from this computer, or pairing and the account. */
  readonly tab?: 'network' | 'contribute' | 'devices';
  readonly pairingOpen?: boolean;
};

/**
 * The narrowest window in which both drawers lie beside the conversation's reading column without
 * covering it: two page gutters (2 x 16), the reading column (720 + 32) and room for the wider
 * drawer on each side (2 x (380 + 16)). Below it, opening one drawer closes the other.
 */
export const BOTH_DRAWERS_MIN_WIDTH = 1576;

const VIEWS: ReadonlySet<string> = new Set([...DESTINATIONS, 'threads', 'conversation']);
export const parseView = (value: string | null, fallback: Destination = HOME): WorkspaceView =>
  value && VIEWS.has(value) ? (value as WorkspaceView) : fallback;

/** The page a location shows. Threads and Conversation details are parts of Chat. */
export const destinationOf = (view: WorkspaceView): Destination => (view === 'threads' || view === 'conversation' ? 'chat' : view);

/** Whether the Threads drawer shows at this location. */
export const threadsOpen = (location: WorkspaceLocation) => location.view === 'threads' || (location.view === 'conversation' && location.threads);

/** Where pressing a destination or one of Chat's drawers goes. Switching pages closes both drawers. */
export function navigate(current: WorkspaceLocation, pressed: WorkspaceView, wide: boolean): WorkspaceLocation {
  const threads = threadsOpen(current);
  if (pressed === 'threads') {
    if (wide && current.view === 'conversation') return { view: 'conversation', threads: !threads };
    return { view: threads ? 'chat' : 'threads', threads: false };
  }
  if (pressed === 'conversation') return { view: 'conversation', threads: wide && threads };
  return { view: pressed, threads: false };
}

/** A location restored from the address bar keeps both drawers only where both fit, and drawers only in Chat. */
export const restore = (location: WorkspaceLocation, wide: boolean): WorkspaceLocation =>
  location.threads && !(wide && location.view === 'conversation') ? { ...location, threads: false } : location;

/** Closing one drawer leaves the other as it was. */
export function close(current: WorkspaceLocation, drawer: 'threads' | 'end'): WorkspaceLocation {
  if (drawer === 'threads') return current.view === 'conversation' ? { ...current, threads: false } : { view: 'chat', threads: false };
  return { view: threadsOpen(current) ? 'threads' : 'chat', threads: false };
}
