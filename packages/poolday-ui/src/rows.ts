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

/** Internal row text pair shared by ListItem, Disclosure, SingleChoice, MultiChoice and Toggle. */
export function RowText({
  title,
  status,
  htmlFor,
  titleId,
  statusId,
  statusData,
  alwaysStatus = false,
}: RowTextProps): HTMLLabelElement | HTMLSpanElement {
  const titleSpan = el('span', { className: 'pool-row-title', id: titleId }, title);
  const statusSpan =
    alwaysStatus || status !== undefined
      ? el(
          'span',
          {
            className: 'pool-row-status',
            id: statusId,
            attrs: dataProps(statusData),
          },
          status,
        )
      : null;

  if (htmlFor) {
    return el('label', { className: 'pool-row-text', htmlFor }, titleSpan, statusSpan);
  }
  return el('span', { className: 'pool-row-text' }, titleSpan, statusSpan);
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

/** Creates an updatable ListItem handle preserving the row element in place. */
export function createListItem(
  initialProps: ListItemProps,
): ControlHandle<HTMLElement, ListItemProps> {
  let current = initialProps;
  const trailingEl = el('span', { className: 'pool-row-trailing' });
  const element = createListItemElement(initialProps, () => {
    current.onPress?.();
  });

  const apply = (next: ListItemProps, prevData: DataAttributes | undefined) => {
    const compact = next.compact ?? false;
    const currentItem = next.current ?? false;
    if (next.id !== undefined) element.id = next.id;
    else element.removeAttribute('id');
    setAttr(element, 'aria-label', next.label);
    syncDataAttrs(element, prevData, next.data);

    const leading = next.icon ? Icon({ name: next.icon }) : null;
    const text = RowText({ title: next.title, status: next.status });

    if (element instanceof HTMLAnchorElement) {
      element.className = cx('pool-action-row', 'pool-plain', compact && 'pool-action-row-compact');
      setAttr(element, 'href', next.href);
      setAttr(element, 'aria-current', currentItem ? 'page' : undefined);
      setChildren(element, leading, text, next.trailing ?? Icon({ name: 'next', size: 'sm' }));
      return;
    }

    setChildren(trailingEl, next.trailing);
    if (element instanceof HTMLButtonElement) {
      element.className = cx('pool-action-row', compact && 'pool-action-row-compact');
      element.disabled = next.disabled ?? false;
      setAttr(element, 'aria-current', currentItem ? 'true' : undefined);
      setAttr(element, 'aria-haspopup', next.opensDialog ? 'dialog' : undefined);
      setChildren(element, leading, text, trailingEl);
      return;
    }

    element.className = cx('pool-action-row', 'pool-row-static', compact && 'pool-action-row-compact');
    setChildren(element, leading, text, trailingEl);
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

/** Creates an updatable Disclosure handle preserving `<details>`, `<summary>`, and body container. */
export function createDisclosure(initialProps: DisclosureProps): DisclosureHandle {
  let current = initialProps;
  let prevControlledOpen = initialProps.open;
  let suppressedOpen: boolean | null = null;
  let hasMountedChildren = false;
  let prevChildren: DomChild;

  const summaryEl = el('summary');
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
    const quiet = next.quiet ?? false;
    element.className = cx('pool-disclosure', quiet && 'pool-disclosure-quiet');
    syncDataAttrs(element, prevData, next.data);

    if (next.open !== undefined && next.open !== prevControlledOpen) {
      prevControlledOpen = next.open;
      if (element.open !== next.open) {
        suppressedOpen = next.open;
        element.open = next.open;
      }
    }

    if (quiet) {
      setChildren(
        summaryEl,
        RowText({ title: next.summary, status: next.status, statusData: next.statusData }),
      );
    } else {
      const statusEl =
        next.status !== undefined
          ? el('span', { attrs: dataProps(next.statusData) }, next.status)
          : null;
      setChildren(summaryEl, next.summary, statusEl);
    }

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
