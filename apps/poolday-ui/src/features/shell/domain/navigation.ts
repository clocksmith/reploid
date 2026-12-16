/**
 * The workspace's destinations: the conversation, the Threads drawer on the start side, and one of
 * Conversation details, Computers or Settings in the end drawer. The address bar records them
 * (`?view=`, and `threads=open` while both drawers are open), so Back and Forward move between them.
 */
export type WorkspaceView = 'chat' | 'threads' | 'conversation' | 'computers' | 'settings';
export type EndView = 'conversation' | 'computers' | 'settings';

export type WorkspaceLocation = {
  readonly view: WorkspaceView;
  /** The Threads drawer is open beside an end drawer. */
  readonly threads: boolean;
  /** Network is the default when opening Computers from the main navigation. */
  readonly tab?: 'network' | 'contribute' | 'devices';
  readonly pairingOpen?: boolean;
};

/**
 * The narrowest window in which both drawers lie beside the conversation's reading column without
 * covering it: two page gutters (2 x 16), the reading column (720 + 32) and room for the wider
 * drawer on each side (2 x (380 + 16)). Below it, opening one drawer closes the other.
 */
export const BOTH_DRAWERS_MIN_WIDTH = 1576;

const VIEWS: ReadonlySet<string> = new Set(['chat', 'threads', 'conversation', 'computers', 'settings']);
export const parseView = (value: string | null): WorkspaceView => (value && VIEWS.has(value) ? (value as WorkspaceView) : 'chat');

export const isEndView = (view: WorkspaceView): view is EndView => view === 'conversation' || view === 'computers' || view === 'settings';

/** Whether the Threads drawer shows at this location. */
export const threadsOpen = (location: WorkspaceLocation) => location.view === 'threads' || location.threads;

/** The end drawer that shows at this location, if any. */
export const endView = (location: WorkspaceLocation): EndView | null => (isEndView(location.view) ? location.view : null);

/** Where pressing a destination or contextual panel goes. Switching top-level pages closes any open inspector. */
export function navigate(current: WorkspaceLocation, pressed: WorkspaceView, wide: boolean): WorkspaceLocation {
  const threads = threadsOpen(current);
  if (pressed === 'threads') {
    if (wide && current.view === 'conversation') return { view: 'conversation', threads: !threads };
    // Computers and Settings stay beneath the phone's drawer.
    if (current.view === 'computers' || current.view === 'settings') return { ...current, threads: !threads };
    return { view: threads ? 'chat' : 'threads', threads: false };
  }
  if (pressed === 'conversation') {
    return { view: 'conversation', threads: wide && threads };
  }
  // Top-level destinations (chat, computers, settings) always switch cleanly with no stale inspector floating over them.
  return { view: pressed, threads: false };
}

/** A location restored from the address bar keeps both drawers only where both fit. */
export const restore = (location: WorkspaceLocation, wide: boolean): WorkspaceLocation =>
  !wide && location.threads && location.view === 'conversation' ? { view: location.view, threads: false } : location;

/** Closing one drawer leaves the other as it was. */
export function close(current: WorkspaceLocation, drawer: 'threads' | 'end'): WorkspaceLocation {
  if (drawer === 'threads') return isEndView(current.view) ? { ...current, threads: false } : { view: 'chat', threads: false };
  return { view: threadsOpen(current) ? 'threads' : 'chat', threads: false };
}
