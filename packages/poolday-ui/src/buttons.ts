import { el, setAttr, setChildren } from '@reploid/poolday-dom';
import { BUTTON_VARIANT_CLASS } from './poolday-control-contract.js';
import { Icon, type IconName } from './icon.js';
import { cx, syncDataAttrs, syncFocusSignal, type ControlHandle, type DataAttributes } from './internal.js';

/**
 * Three weights: `primary` for the one commitment on a surface, `secondary` for other actions
 * that change something, `quiet` for Cancel, Refresh, Retry and navigation.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'quiet';

type CommonButtonProps = {
  readonly variant?: ButtonVariant;
  /** Omit to disable the control. */
  readonly onPress?: (() => void) | undefined;
  readonly disabled?: boolean;
  readonly type?: 'button' | 'submit';
  /** A toggle button's state. */
  readonly pressed?: boolean;
  /** The current destination in a set of navigation buttons. */
  readonly current?: boolean;
  readonly expanded?: boolean;
  readonly hasPopup?: 'dialog' | 'menu';
  readonly controls?: string;
  readonly describedBy?: string;
  /** The accessible name, when the visible label alone is not enough. */
  readonly accessibleLabel?: string;
  /** Tooltip and accessible description when needed. */
  readonly title?: string;
  /** Focuses the control each time this number changes. */
  readonly focusSignal?: number;
  readonly data?: DataAttributes;
};

export type ButtonProps = CommonButtonProps & {
  readonly label: string;
  readonly icon?: IconName;
  readonly href?: string;
  /** A destination on another site: it opens in a new tab and shares nothing with this page. */
  readonly external?: boolean;
  /** `action`: a page's one main action (Run), at the larger action height. */
  readonly size?: 'action';
  readonly pending?: boolean;
  readonly pendingLabel?: string;
};

export type IconButtonProps = Omit<CommonButtonProps, 'accessibleLabel' | 'title'> & {
  readonly label: string;
  readonly icon: IconName;
  readonly focusSignal?: number;
};

/** One ordered action in an ActionList: a link when `href` is given, otherwise a button. */
export type ActionItem = {
  readonly id: string;
  readonly label: string;
  readonly href?: string | null | undefined;
  readonly primary?: boolean | undefined;
  readonly data?: DataAttributes;
};

export type ActionListProps = {
  readonly actions: ReadonlyArray<ActionItem>;
  readonly onAction: (id: string) => void;
  readonly gap?: 'xs' | 'sm' | 'md';
  readonly data?: DataAttributes;
};

export type ChipProps = {
  readonly label: string;
  readonly onPress: () => void;
  /** Keeps its space but is not shown or reachable, so neighbours never move when it returns. */
  readonly concealed?: boolean;
  readonly data?: DataAttributes;
};

function buttonBaseClass(variant: ButtonVariant = 'secondary', size?: 'action'): string {
  return cx('pool-button', BUTTON_VARIANT_CLASS[variant], size === 'action' && 'pool-button-action');
}

function applyAnchorAttrs(
  anchor: HTMLAnchorElement,
  prevData: DataAttributes | undefined,
  props: ButtonProps,
): void {
  anchor.className = cx(buttonBaseClass(props.variant, props.size), 'pool-plain');
  setAttr(anchor, 'href', props.href);
  setAttr(anchor, 'aria-current', props.current ? 'page' : undefined);
  setAttr(anchor, 'aria-label', props.accessibleLabel);
  setAttr(anchor, 'title', props.title);
  setAttr(anchor, 'target', props.external ? '_blank' : undefined);
  setAttr(anchor, 'rel', props.external ? 'noopener noreferrer' : undefined);
  syncDataAttrs(anchor, prevData, props.data);
}

function applySharedButtonAttrs(
  button: HTMLButtonElement,
  prevData: DataAttributes | undefined,
  props: CommonButtonProps,
  className: string,
  disabled: boolean,
): void {
  const type = props.type ?? 'button';
  button.type = type;
  button.className = className;
  button.disabled = disabled;
  setAttr(button, 'aria-pressed', props.pressed);
  setAttr(button, 'aria-current', props.current ? 'true' : undefined);
  setAttr(button, 'aria-expanded', props.expanded);
  setAttr(button, 'aria-haspopup', props.hasPopup);
  setAttr(button, 'aria-controls', props.controls);
  setAttr(button, 'aria-describedby', props.describedBy);
  syncDataAttrs(button, prevData, props.data);
}

function applyButtonAttrs(
  button: HTMLButtonElement,
  prevData: DataAttributes | undefined,
  props: ButtonProps,
): void {
  const type = props.type ?? 'button';
  const pending = props.pending ?? false;
  const disabled = Boolean(props.disabled || pending || (type === 'button' && !props.onPress));
  applySharedButtonAttrs(button, prevData, props, buttonBaseClass(props.variant, props.size), disabled);
  setAttr(button, 'aria-busy', pending || undefined);
  setAttr(button, 'aria-live', pending ? 'polite' : undefined);
  setAttr(button, 'aria-label', props.accessibleLabel);
  setAttr(button, 'title', props.title);
}

/** Creates an updatable Button handle preserving the underlying button or anchor element and inner child nodes. */
export function createButton(
  initialProps: ButtonProps,
): ControlHandle<HTMLButtonElement | HTMLAnchorElement, ButtonProps> {
  let current = initialProps;
  let prevFocusSignal: number | undefined;
  let prevIcon: IconName | undefined;
  let iconEl: HTMLSpanElement | null = null;
  const labelEl = el('span');
  const isLink = initialProps.href !== undefined;
  const element = isLink
    ? el('a', null)
    : el('button', {
        on: {
          click: () => {
            current.onPress?.();
          },
        },
      });

  const apply = (next: ButtonProps, prevData: DataAttributes | undefined) => {
    if (next.icon !== prevIcon) {
      prevIcon = next.icon;
      iconEl = next.icon ? Icon({ name: next.icon }) : null;
    }
    const text = next.pending && next.pendingLabel ? next.pendingLabel : next.label;
    if (labelEl.textContent !== text) labelEl.textContent = text;
    setChildren(element, iconEl, labelEl);
    if (element instanceof HTMLAnchorElement) {
      applyAnchorAttrs(element, prevData, next);
    } else {
      applyButtonAttrs(element, prevData, next);
      prevFocusSignal = syncFocusSignal(element, prevFocusSignal, next.focusSignal);
    }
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

/** A labelled action, or a destination when `href` is given. */
export function Button(props: ButtonProps): HTMLButtonElement | HTMLAnchorElement {
  return createButton(props).element;
}

/** Creates an updatable IconButton handle preserving the underlying button element. */
export function createIconButton(
  initialProps: IconButtonProps,
): ControlHandle<HTMLButtonElement, IconButtonProps> {
  let current = initialProps;
  let prevFocusSignal: number | undefined;
  let prevIcon: IconName | undefined;
  const element = el('button', {
    on: {
      click: () => {
        current.onPress?.();
      },
    },
  });

  const apply = (next: IconButtonProps, prevData: DataAttributes | undefined) => {
    const type = next.type ?? 'button';
    const disabled = Boolean(next.disabled || (type === 'button' && !next.onPress));
    const className = cx('pool-button', 'pool-icon', BUTTON_VARIANT_CLASS[next.variant ?? 'quiet']);
    applySharedButtonAttrs(element, prevData, next, className, disabled);
    setAttr(element, 'aria-label', next.label);
    setAttr(element, 'title', next.label);
    if (next.icon !== prevIcon) {
      prevIcon = next.icon;
      setChildren(element, Icon({ name: next.icon }));
    }
    prevFocusSignal = syncFocusSignal(element, prevFocusSignal, next.focusSignal);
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

/** A square icon control at the touch-target size. `label` is its accessible name. */
export function IconButton(props: IconButtonProps): HTMLButtonElement {
  return createIconButton(props).element;
}

/** Creates an updatable ActionList handle whose container and keyed action buttons update in place. */
export function createActionList(
  initialProps: ActionListProps,
): ControlHandle<HTMLDivElement, ActionListProps> {
  let current = initialProps;
  const element = el('div');
  const keyedButtons = new Map<
    string,
    { handle: ControlHandle<HTMLButtonElement | HTMLAnchorElement, ButtonProps>; isLink: boolean }
  >();

  const toButtonProps = (action: ActionItem): ButtonProps =>
    action.href
      ? {
          label: action.label,
          href: action.href,
          variant: action.primary ? 'primary' : 'quiet',
          data: action.data,
        }
      : {
          label: action.label,
          variant: action.primary ? 'primary' : 'quiet',
          onPress: () => current.onAction(action.id),
          data: action.data,
        };

  const apply = (next: ActionListProps, prevData: DataAttributes | undefined) => {
    const gap = next.gap ?? 'sm';
    element.className = cx('pool-row', `pool-gap-${gap}`);
    element.hidden = next.actions.length === 0;
    syncDataAttrs(element, prevData, next.data);
    if (next.actions.length === 0) {
      keyedButtons.clear();
      element.replaceChildren();
      return;
    }
    const nextIds = new Set(next.actions.map((action) => action.id));
    for (const id of keyedButtons.keys()) {
      if (!nextIds.has(id)) keyedButtons.delete(id);
    }
    const items = next.actions.map((action) => {
      const isLink = Boolean(action.href);
      const props = toButtonProps(action);
      const existing = keyedButtons.get(action.id);
      if (existing && existing.isLink === isLink) {
        existing.handle.update(props);
        return existing.handle.element;
      }
      const handle = createButton(props);
      keyedButtons.set(action.id, { handle, isLink });
      return handle.element;
    });
    setChildren(element, ...items);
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

/** An ordered row of host-prioritized actions: renders `primary` consistently for links and buttons alike. */
export function ActionList(props: ActionListProps): HTMLDivElement | null {
  if (props.actions.length === 0) return null;
  return createActionList(props).element;
}

/** Creates an updatable Chip handle preserving the underlying button element. */
export function createChip(initialProps: ChipProps): ControlHandle<HTMLButtonElement, ChipProps> {
  let current = initialProps;
  const element = el('button', {
    type: 'button',
    on: {
      click: () => {
        if (!current.concealed) current.onPress();
      },
    },
  });

  const apply = (next: ChipProps, prevData: DataAttributes | undefined) => {
    const concealed = next.concealed ?? false;
    element.className = cx('pool-chip', concealed && 'pool-concealed');
    element.textContent = next.label;
    setAttr(element, 'aria-hidden', concealed || undefined);
    if (concealed) element.tabIndex = -1;
    else element.removeAttribute('tabindex');
    syncDataAttrs(element, prevData, next.data);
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

/** A suggestion the user can tap to fill the composer; lighter than a button. */
export function Chip(props: ChipProps): HTMLButtonElement {
  return createChip(props).element;
}
