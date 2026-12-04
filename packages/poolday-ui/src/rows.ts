import {
  el,
  fragment,
  nextId,
  setAttr,
  setChildren,
  type DomChild,
} from '@reploid/poolday-dom';
import { Icon, type IconName } from './icon.js';
import { cx, dataProps, syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type SettingHelpProps = {
  readonly label: string;
  readonly text: string;
  readonly id: string;
};

export type RowTextProps = {
  readonly title: DomChild;
  readonly status?: DomChild;
  readonly htmlFor?: string;
  readonly titleId?: string;
  readonly statusId?: string;
  readonly statusData?: DataAttributes;
  readonly alwaysStatus?: boolean;
};

export type SectionProps = {
  readonly title: string;
  readonly note?: DomChild;
  readonly help?: string;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type ListProps = {
  readonly children: DomChild;
  readonly gap?: 'xs' | 'sm';
  readonly data?: DataAttributes;
};

export type ListItemProps = {
  readonly id?: string;
  readonly title: DomChild;
  readonly status?: DomChild;
  readonly icon?: IconName;
  readonly href?: string;
  readonly onPress?: () => void;
  /** Shown in the trailing slot: a badge, a time or a count. Never another control. */
  readonly trailing?: DomChild;
  /** The one selected row of a navigation list. */
  readonly current?: boolean;
  readonly disabled?: boolean;
  /** Accessible name, when the visible title and status are not enough. */
  readonly label?: string;
  /** Constrain title and status to a single line each when the full text is available on activation. */
  readonly compact?: boolean;
  readonly opensDialog?: boolean;
  readonly data?: DataAttributes;
};

export type DisclosureProps = {
  /** A stable hook on the status beside the summary (a count), for tests and routing. */
  readonly statusData?: DataAttributes;
  readonly summary: string;
  readonly status?: string;
  readonly quiet?: boolean;
  readonly defaultOpen?: boolean;
  /** Controlled: the caller owns whether it is open and hears each toggle through `onToggle`. */
  readonly open?: boolean;
  /** Called with the new state whenever the person (or `open`) opens or closes it. */
  readonly onToggle?: (open: boolean) => void;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type DisclosureHandle = ControlHandle<HTMLDetailsElement, DisclosureProps> & {
  readonly body: HTMLDivElement;
};

/** Native popovers open by touch or keyboard, support Escape, and keep the explanation out of the row. */
export function SettingHelp({ label, text, id }: SettingHelpProps): DocumentFragment {
  return fragment(
    el(
      'button',
      {
        type: 'button',
        className: 'pool-help-trigger',
        title: text,
        popoverTarget: id,
        attrs: {
          'aria-label': `About ${label}`,
          'aria-describedby': id,
        },
      },
      Icon({ name: 'help', size: 'sm' }),
    ),
    el('span', { id, className: 'pool-help-text', role: 'tooltip', popover: 'auto' }, text),
  );
}

function createRowText(initialProps: RowTextProps): ControlHandle<HTMLLabelElement | HTMLSpanElement, RowTextProps> {
  let prevStatusData = initialProps.statusData;
  const titleSpan = el('span', { className: 'pool-row-title', id: initialProps.titleId }, initialProps.title);
  const statusSpan = el('span', {
    className: 'pool-row-status',
    id: initialProps.statusId,
    attrs: dataProps(initialProps.statusData),
  });
  const element = initialProps.htmlFor
    ? el('label', { className: 'pool-row-text', htmlFor: initialProps.htmlFor })
    : el('span', { className: 'pool-row-text' });

  const update = (next: RowTextProps) => {
    if (typeof next.title === 'string') {
      if (titleSpan.textContent !== next.title) titleSpan.textContent = next.title;
    } else {
      setChildren(titleSpan, next.title);
    }
    setAttr(titleSpan, 'id', next.titleId);
    const showStatus = Boolean(next.alwaysStatus || next.status !== undefined);
    if (showStatus) {
      setAttr(statusSpan, 'id', next.statusId);
      syncDataAttrs(statusSpan, prevStatusData, next.statusData);
      prevStatusData = next.statusData;
      if (typeof next.status === 'string') {
        if (statusSpan.textContent !== next.status) statusSpan.textContent = next.status;
      } else {
        setChildren(statusSpan, next.status);
      }
      setChildren(element, titleSpan, statusSpan);
    } else {
      setChildren(element, titleSpan);
    }
  };

  update(initialProps);
  return { element, update };
}

/** Internal row text pair shared by ListItem, Disclosure, SingleChoice, MultiChoice and Toggle. */
export function RowText(props: RowTextProps): HTMLLabelElement | HTMLSpanElement {
  return createRowText(props).element;
}

/**
 * A panel is a column of Sections. A Section is a small uppercase title over one List of rows on a
 * quiet film, with an optional note below. Never box a group twice.
 */
export function Section({ title, note, help, children, data }: SectionProps): HTMLElement {
  const id = nextId('section');
  const heading = el('h3', { className: 'pool-section-title', id }, title);
  const header = help
    ? el('div', { className: 'pool-setting-label' }, heading, SettingHelp({ label: title, text: help, id: `${id}-help` }))
    : heading;
  return el(
    'section',
    {
      className: 'pool-section',
      attrs: { 'aria-labelledby': id, ...dataProps(data) },
    },
    header,
    children,
    note !== undefined ? el('p', { className: 'pool-section-note' }, note) : null,
  );
}

/** Rows that belong together, separated by hairlines; `gap` spaces rows that hold controls. */
export function List({ children, gap, data }: ListProps): HTMLDivElement {
  return el(
    'div',
    {
      className: cx('pool-group', gap && `pool-gap-${gap}`),
      attrs: dataProps(data),
    },
    children,
  );
}

function createListItemElement(initialProps: ListItemProps, onPress: () => void): HTMLElement {
  if (initialProps.href !== undefined) return el('a', null);
  if (initialProps.onPress) {
    return el('button', { type: 'button', on: { click: onPress } });
  }
  return el('div', null);
}

function syncListItemNode(
  element: HTMLElement,
  next: ListItemProps,
  leadingEl: HTMLSpanElement | null,
  rowTextEl: HTMLElement,
  trailingEl: HTMLSpanElement,
  linkChevronEl: HTMLSpanElement,
): void {
  const compact = next.compact ?? false;
  const currentItem = next.current ?? false;
  if (element instanceof HTMLAnchorElement) {
    element.className = cx('pool-action-row', 'pool-plain', compact && 'pool-action-row-compact');
    setAttr(element, 'href', next.href);
    setAttr(element, 'aria-current', currentItem ? 'page' : undefined);
    setChildren(element, leadingEl, rowTextEl, next.trailing ?? linkChevronEl);
    return;
  }
  setChildren(trailingEl, next.trailing);
  if (element instanceof HTMLButtonElement) {
    element.className = cx('pool-action-row', compact && 'pool-action-row-compact');
    element.disabled = next.disabled ?? false;
    setAttr(element, 'aria-current', currentItem ? 'true' : undefined);
    setAttr(element, 'aria-haspopup', next.opensDialog ? 'dialog' : undefined);
    setChildren(element, leadingEl, rowTextEl, trailingEl);
    return;
  }
  element.className = cx('pool-action-row', 'pool-row-static', compact && 'pool-action-row-compact');
  if (next.onPress) {
    throw new Error('createListItem: cannot attach onPress after construction; provide onPress initially');
  }
  setChildren(element, leadingEl, rowTextEl, trailingEl);
}

/** Creates an updatable ListItem handle preserving the row element and inner child nodes in place. */
export function createListItem(
  initialProps: ListItemProps,
): ControlHandle<HTMLElement, ListItemProps> {
  let current = initialProps;
  let prevIcon = initialProps.icon;
  let leadingEl: HTMLSpanElement | null = prevIcon ? Icon({ name: prevIcon }) : null;
  const rowText = createRowText({ title: initialProps.title, status: initialProps.status });
  const trailingEl = el('span', { className: 'pool-row-trailing' });
  const linkChevronEl = Icon({ name: 'next', size: 'sm' });
  const element = createListItemElement(initialProps, () => {
    current.onPress?.();
  });

  const apply = (next: ListItemProps, prevData: DataAttributes | undefined) => {
    if (next.id !== undefined) element.id = next.id;
    else element.removeAttribute('id');
    setAttr(element, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);
    if (next.icon !== prevIcon) {
      prevIcon = next.icon;
      leadingEl = prevIcon ? Icon({ name: prevIcon }) : null;
    }
    rowText.update({ title: next.title, status: next.status });
    syncListItemNode(element, next, leadingEl, rowText.element, trailingEl, linkChevronEl);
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
 * One row of the alignment grid: [icon] [title over one status line] [trailing]. With `href` it is
 * a destination and ends in a chevron; with `onPress` it is an action; with neither it is static.
 */
export function ListItem(props: ListItemProps): HTMLElement {
  return createListItem(props).element;
}

function createSummarySync(initialProps: DisclosureProps) {
  const quietRowText = createRowText({
    title: initialProps.summary,
    status: initialProps.status,
    statusData: initialProps.statusData,
  });
  const doc = typeof document !== 'undefined' ? document : null;
  const plainSummaryText = doc ? doc.createTextNode(initialProps.summary) : el('span', null, initialProps.summary);
  const plainStatusEl = el('span', { attrs: dataProps(initialProps.statusData) });
  let prevPlainStatusData = initialProps.statusData;

  return (summaryEl: HTMLElement, next: DisclosureProps) => {
    if (next.quiet) {
      quietRowText.update({ title: next.summary, status: next.status, statusData: next.statusData });
      setChildren(summaryEl, quietRowText.element);
      return;
    }
    if (plainSummaryText instanceof Text) {
      if (plainSummaryText.data !== next.summary) plainSummaryText.data = next.summary;
    } else if (plainSummaryText.textContent !== next.summary) {
      plainSummaryText.textContent = next.summary;
    }
    if (next.status !== undefined) {
      syncDataAttrs(plainStatusEl, prevPlainStatusData, next.statusData);
      prevPlainStatusData = next.statusData;
      if (plainStatusEl.textContent !== next.status) plainStatusEl.textContent = next.status;
      setChildren(summaryEl, plainSummaryText, plainStatusEl);
      return;
    }
    setChildren(summaryEl, plainSummaryText);
  };
}

/** Creates an updatable Disclosure handle preserving `<details>`, `<summary>`, and body container. */
export function createDisclosure(initialProps: DisclosureProps): DisclosureHandle {
  let current = initialProps;
  let prevControlledOpen = initialProps.open;
  let suppressedOpen: boolean | null = null;
  let hasMountedChildren = false;
  let prevChildren: DomChild;

  const summaryEl = el('summary');
  const syncSummary = createSummarySync(initialProps);
  const body = el('div', { className: 'pool-stack pool-gap-sm' });
  const element = el(
    'details',
    {
      on: {
        toggle: () => {
          if (suppressedOpen !== null && element.open === suppressedOpen) {
            suppressedOpen = null;
            return;
          }
          suppressedOpen = null;
          if (current.open !== undefined) prevControlledOpen = element.open;
          current.onToggle?.(element.open);
        },
      },
    },
    summaryEl,
    body,
  );

  const initialOpen = initialProps.open ?? initialProps.defaultOpen ?? false;
  if (initialOpen) {
    suppressedOpen = true;
    element.open = true;
  }

  const apply = (next: DisclosureProps, prevData: DataAttributes | undefined) => {
    element.className = cx('pool-disclosure', next.quiet && 'pool-disclosure-quiet');
    syncDataAttrs(element, prevData, next.data);
    if (next.open !== undefined && next.open !== prevControlledOpen) {
      prevControlledOpen = next.open;
      if (element.open !== next.open) {
        suppressedOpen = next.open;
        element.open = next.open;
      }
    }
    syncSummary(summaryEl, next);
    if (!hasMountedChildren || next.children !== prevChildren) {
      hasMountedChildren = true;
      prevChildren = next.children;
      setChildren(body, next.children);
    }
  };

  apply(initialProps, undefined);

  return {
    element,
    body,
    update(next) {
      const prevData = current.data;
      current = next;
      apply(next, prevData);
    },
  };
}

/** Show or hide more detail. `quiet` reads as a row inside a List. */
export function Disclosure(props: DisclosureProps): HTMLDetailsElement {
  return createDisclosure(props).element;
}
