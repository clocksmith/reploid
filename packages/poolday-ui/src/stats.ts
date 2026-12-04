import { el, setAttr } from '@reploid/poolday-dom';
import {
  syncDataAttrs,
  syncDefinitionList,
  type ControlHandle,
  type DataAttributes,
  type DefinitionRow,
} from './internal.js';

export type StatsProps = {
  /** Names the group for assistive technology. */
  readonly label: string;
  readonly items: ReadonlyArray<readonly [term: string, value: string]>;
  readonly data?: DataAttributes;
};

/** Creates an updatable Stats handle preserving the underlying definition list. */
export function createStats(initialProps: StatsProps): ControlHandle<HTMLDListElement, StatsProps> {
  let current = initialProps;
  const rows: DefinitionRow[] = [];
  const element = el('dl', { className: 'pool-stats pool-columns pool-gap-sm' });

  const apply = (next: StatsProps, prevData: DataAttributes | undefined) => {
    setAttr(element, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);
    syncDefinitionList(element, rows, next.items);
  };

  apply(initialProps, undefined);

  return {
    element,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/** Measured values as tiles: a caption over a large value, in columns that fold on narrow screens. */
export function Stats(props: StatsProps): HTMLDListElement {
  return createStats(props).element;
}
