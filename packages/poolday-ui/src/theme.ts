import { el, setAttr, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type Theme = 'dark' | 'light';

export type PooldayRootProps = {
  readonly theme?: Theme;
  /** A theme scope inside a page: the tokens without the page material. */
  readonly inline?: boolean;
  readonly children?: DomChild;
  readonly data?: DataAttributes;
};

/**
 * The Poolday scope. Tokens (`styles/poolday/tokens.css`) attach to `.pool-home`, and every
 * primitive rule is scoped under it, so each Poolday tree starts here. A nested root re-scopes
 * the tokens to its own theme, which is how one page shows both themes side by side.
 */
export function createPooldayRoot(
  _scope: Scope | undefined,
  props: PooldayRootProps,
): ControlHandle<HTMLDivElement, PooldayRootProps> {
  const element = el('div');
  let prevData: DataAttributes | undefined;
  let hasMounted = false;
  let prevChildren: DomChild;

  const update = (next: PooldayRootProps): void => {
    const theme = next.theme ?? 'dark';
    const inline = next.inline ?? false;
    element.className = inline ? 'pool-home pool-theme-inline' : 'pool-home';
    syncDataAttrs(element, prevData, next.data);
    prevData = next.data;
    setAttr(element, 'data-pool-theme', theme);
    if (!hasMounted || !Object.is(next.children, prevChildren)) {
      hasMounted = true;
      prevChildren = next.children;
      setChildren(element, next.children);
    }
  };

  update(props);
  return { element, update };
}

/**
 * The Poolday scope. Tokens (`styles/poolday/tokens.css`) attach to `.pool-home`, and every
 * primitive rule is scoped under it, so each Poolday tree starts here. A nested root re-scopes
 * the tokens to its own theme, which is how one page shows both themes side by side.
 */
export function PooldayRoot(props: PooldayRootProps, scope?: Scope): HTMLDivElement {
  return createPooldayRoot(scope, props).element;
}
