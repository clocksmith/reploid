import { fireEvent, getQueriesForElement, screen, waitFor, within } from '@testing-library/dom';
import type { Child } from '../../packages/poolday-dom/src/index';
import { act, cleanup, renderRoot } from '../../packages/poolday-dom/src/testing';

export { act, cleanup, screen, within, fireEvent, waitFor };

export function render(ui: Child, options?: { readonly container?: HTMLElement }) {
  const mounted = renderRoot(ui, options);
  return {
    ...mounted,
    ...getQueriesForElement(mounted.container),
  };
}
