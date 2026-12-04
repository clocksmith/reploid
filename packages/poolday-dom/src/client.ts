import { mount, type MountHandle } from './reconcile.js';
import type { Child } from './vnode.js';

export type Root = {
  readonly render: (element: Child) => void;
  readonly unmount: () => void;
};

export function createRoot(container: Element): Root {
  let handle: MountHandle | null = null;
  return {
    render(element) {
      if (handle) handle.update(element);
      else handle = mount(container, element);
    },
    unmount() {
      handle?.unmount();
      handle = null;
    },
  };
}
