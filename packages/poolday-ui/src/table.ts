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

type RowEntry = {
  readonly tr: HTMLTableRowElement;
  readonly cells: Array<{ node: HTMLTableCellElement; isHeader: boolean; value: DomChild }>;
};

function columnsEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Creates an updatable DataTable handle preserving table, header, and row cells in place. */
export function createDataTable(
  initialProps: DataTableProps,
): ControlHandle<HTMLDivElement, DataTableProps> {
  let current = initialProps;
  let prevColumns: ReadonlyArray<string> | undefined;
  const headerCells: HTMLTableCellElement[] = [];
  const rowEntries: RowEntry[] = [];
  const theadRow = el('tr');
  const tbody = el('tbody');
  const table = el('table', null, el('thead', null, theadRow), tbody);
  const element = el('div', { className: 'pool-table' }, table);

  const syncHeader = (columns: ReadonlyArray<string>) => {
    if (prevColumns && columnsEqual(prevColumns, columns)) return;
    prevColumns = columns;
    while (headerCells.length > columns.length) headerCells.pop();
    for (let i = 0; i < columns.length; i += 1) {
      const text = columns[i] ?? '';
      let th = headerCells[i];
      if (!th) {
        th = el('th', { scope: 'col' });
        headerCells[i] = th;
      }
      if (th.textContent !== text) th.textContent = text;
    }
    setChildren(theadRow, headerCells);
  };

  const syncRows = (rows: ReadonlyArray<ReadonlyArray<DomChild>>, rowHeaders: boolean) => {
    while (rowEntries.length > rows.length) rowEntries.pop();
    const trNodes: HTMLTableRowElement[] = [];
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r]!;
      let entry = rowEntries[r];
      if (!entry) {
        entry = { tr: el('tr'), cells: [] };
        rowEntries.push(entry);
      }
      while (entry.cells.length > row.length) entry.cells.pop();
      const cellNodes: HTMLTableCellElement[] = [];
      for (let c = 0; c < row.length; c += 1) {
        const value = row[c];
        const isHeader = rowHeaders && c === 0;
        let cell = entry.cells[c];
        if (!cell || cell.isHeader !== isHeader) {
          const node = isHeader ? el('th', { scope: 'row' }) : el('td');
          setChildren(node, value);
          cell = { node, isHeader, value };
          entry.cells[c] = cell;
        } else if (!Object.is(cell.value, value)) {
          setChildren(cell.node, value);
          cell.value = value;
        }
        cellNodes.push(cell.node);
      }
      setChildren(entry.tr, cellNodes);
      trNodes.push(entry.tr);
    }
    setChildren(tbody, trNodes);
  };

  const apply = (next: DataTableProps, prevData: DataAttributes | undefined) => {
    setAttr(table, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);
    syncHeader(next.columns);
    syncRows(next.rows, next.rowHeaders ?? false);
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
