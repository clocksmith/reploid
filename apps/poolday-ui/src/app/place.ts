import type { Scope } from '@reploid/poolday-dom';
import type { ComputersFilter } from '../features/computers/domain/services';
import { close, destinationOf, navigate, restore, type Destination, type WorkspaceLocation, type WorkspaceView } from '../features/shell/domain/navigation';
import { hrefFor, isWide, readLocation, subscribeLocation, subscribeWidth, writeLocation } from '../features/shell/infrastructure/workspaceLocation';

type MeshPart = NonNullable<WorkspaceLocation['tab']>;

/** Where the person is: the page, Chat's drawers and Mesh's open part, kept in step with the address bar. */
export type Place = {
  readonly location: () => WorkspaceLocation;
  /** Mesh's open part, remembered while another page shows. */
  readonly meshPart: () => MeshPart;
  /** The model Mesh is narrowed to, until the person leaves its first screen. */
  readonly filter: () => ComputersFilter | null;
  readonly setFilter: (filter: ComputersFilter | null) => void;
  readonly go: (next: WorkspaceLocation, options?: { readonly replace?: boolean }) => void;
  readonly press: (view: WorkspaceView) => void;
  readonly hrefOf: (view: Destination) => string;
  readonly closeDrawer: (drawer: 'threads' | 'end') => void;
};

/** `changed` runs after every move, the browser's Back and Forward and a change of window width included. */
export function createPlace(scope: Scope, opened: WorkspaceLocation, changed: () => void): Place {
  let location = restore(opened, isWide());
  let part: MeshPart = location.tab ?? 'network';
  let filter: ComputersFilter | null = null;
  writeLocation(location, { replace: true });

  const go: Place['go'] = (next, { replace = false } = {}) => {
    if (next.view !== 'computers' || (next.tab && next.tab !== 'network')) filter = null;
    if (next.view === 'computers') part = next.tab ?? 'network';
    writeLocation(next, { replace });
    location = next;
    changed();
  };
  // Mesh comes back to the part it was left on; pressed while it shows, it goes to its first screen.
  const target = (view: WorkspaceView): WorkspaceLocation =>
    view === 'computers' && destinationOf(location.view) !== 'computers' && part !== 'network'
      ? { view, threads: false, tab: part }
      : navigate(location, view, isWide());
  scope.subscribe(subscribeLocation, () => go(restore(readLocation(), isWide()), { replace: true }));
  scope.onCleanup(subscribeWidth((wide) => {
    const next = restore(location, wide);
    if (next !== location) go(next, { replace: true });
  }));
  return {
    location: () => location,
    meshPart: () => part,
    filter: () => filter,
    setFilter: (next) => { filter = next; },
    go,
    press: (view) => go(target(view)),
    hrefOf: (view) => hrefFor(target(view)),
    closeDrawer: (drawer) => go(close(location, drawer)),
  };
}
