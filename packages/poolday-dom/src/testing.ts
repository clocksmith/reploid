import { mount, type MountHandle, type Scope } from './lifecycle.js';

export type RenderResult = {
  readonly container: HTMLElement;
  readonly unmount: () => void;
};

const activeMounts = new Set<{ container: HTMLElement; handle: MountHandle }>();

/** Mounts an imperative view into a detached div attached to `document.body` for DOM tests. */
export function render(build: (scope: Scope) => Node): RenderResult {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let handle: MountHandle;
  try {
    handle = mount(container, build);
  } catch (error) {
    container.remove();
    throw error;
  }
  const entry = { container, handle };
  activeMounts.add(entry);
  return {
    container,
    unmount() {
      if (!activeMounts.has(entry)) return;
      activeMounts.delete(entry);
      handle.unmount();
      container.remove();
    },
  };
}

/** Unmounts every view rendered during a test. Call in `afterEach`. */
export function cleanup(): void {
  for (const entry of [...activeMounts]) {
    activeMounts.delete(entry);
    entry.handle.unmount();
    entry.container.remove();
  }
}
