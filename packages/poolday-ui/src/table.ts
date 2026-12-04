import { el, setAttr, setChildren, type DomChild } from '@reploid/poolday-dom';
import { syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type DataTableProps = {
  readonly label: string;
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<DomChild>>;
  /** The first cell of each row names it. */
  readonly rowHeaders?: boolean;
  readonly data?: DataAttributes;
};

/** Creates an updatable DataTable handle preserving the wrapper and table elements. */
export function createDataTable(
  initialProps: DataTableProps,
): ControlHandle<HTMLDivElement, DataTableProps> {
  let current = initialProps;
  const theadRow = el('tr');
  const tbody = el('tbody');
  const table = el('table', null, el('thead', null, theadRow), tbody);
  const element = el('div', { className: 'pool-table' }, table);

  const apply = (next: DataTableProps, prevData: DataAttributes | undefined) => {
    const rowHeaders = next.rowHeaders ?? false;
    setAttr(table, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);
    setChildren(
      theadRow,
      next.columns.map((column) => el('th', { scope: 'col' }, column)),
    );
    setChildren(
      tbody,
      next.rows.map((row) =>
        el(
          'tr',
          null,
          row.map((cell, column) =>
            rowHeaders && column === 0 ? el('th', { scope: 'row' }, cell) : el('td', null, cell),
          ),
        ),
      ),
    );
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

/**
 * Rows of recorded values under labelled columns: small text, label headers, hairline rows. `label` names the table
 * for assistive technology; the first cell of a row can name that row.
 */
export function DataTable(props: DataTableProps): HTMLDivElement {
  return createDataTable(props).element;
}
