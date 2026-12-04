import { el, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import { createButton } from './buttons.js';
import { createDialog, createSheet, type DialogProps } from './dialog.js';
import { Icon, type IconName } from './icon.js';
import { dataProps, type ControlHandle, type DataAttributes } from './internal.js';
import { Row, Stack } from './layout.js';
import { createListItem } from './rows.js';
import { Text } from './text.js';

export type DetailSheetProps = {
  readonly title: string;
  readonly status?: DomChild;
  readonly icon?: IconName;
  readonly sheetTitle?: string;
  readonly closeLabel: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly footer?: DomChild;
  readonly footerStatus?: DomChild;
  readonly wide?: boolean;
  readonly tall?: boolean;
  readonly presentation?: 'modal' | 'inline';
  readonly children: DomChild;
  readonly data?: DataAttributes;
  readonly sheetData?: DataAttributes;
};

export type EmptyStateProps = {
  readonly title: string;
  readonly description?: DomChild;
  readonly action?: DomChild;
  readonly data?: DataAttributes;
};

export type PageProps = {
  readonly title: string;
  readonly eyebrow?: DomChild;
  readonly description?: DomChild;
  readonly headerExtra?: DomChild;
  readonly trailing?: DomChild;
  readonly headingData?: DataAttributes;
  readonly children: DomChild;
  readonly data?: DataAttributes;
};

export type ApprovalDialogProps = {
  readonly title: string;
  readonly open: boolean;
  /** Cancel, Close, Escape and a backdrop dismissal. */
  readonly onCancel: () => void;
  readonly closeLabel: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly onConfirm?: (() => void) | undefined;
  readonly confirmPending?: boolean;
  readonly status?: DomChild;
  readonly extraAction?: DomChild;
  readonly presentation?: 'modal' | 'inline';
  readonly children: DomChild;
  readonly headingData?: DataAttributes;
  readonly cancelData?: DataAttributes;
  readonly confirmData?: DataAttributes;
  readonly data?: DataAttributes;
};

function toSheetProps(
  props: DetailSheetProps,
  isOpen: boolean,
  onClose: () => void,
): DialogProps {
  return {
    title: props.sheetTitle ?? props.title,
    open: isOpen,
    onClose,
    closeLabel: props.closeLabel,
    footer: props.footer,
    footerStatus: props.footerStatus,
    wide: props.wide,
    tall: props.tall,
    presentation: props.presentation,
    data: props.sheetData,
    children: props.children,
  };
}

/**
 * Creates an updatable DetailSheet handle supporting controlled and uncontrolled open state.
 */
export function createDetailSheet(
  scope: Scope | undefined,
  initialProps: DetailSheetProps,
): ControlHandle<HTMLDivElement, DetailSheetProps> {
  let current = initialProps;
  let internalOpen = false;
  const wrapper = el('div', { className: 'pool-detail-sheet' });

  const setOpen = (next: boolean) => {
    if (current.open === undefined) {
      internalOpen = next;
      sheet.update(toSheetProps(current, next, () => setOpen(false)));
    }
    current.onOpenChange?.(next);
  };

  const trailingIcon = Icon({ name: 'next', size: 'sm' });
  const trigger = createListItem({
    title: initialProps.title,
    status: initialProps.status,
    icon: initialProps.icon,
    onPress: () => setOpen(true),
    trailing: trailingIcon,
    data: initialProps.data,
  });

  const sheet = createSheet(
    scope,
    toSheetProps(initialProps, initialProps.open ?? internalOpen, () => setOpen(false)),
  );

  setChildren(wrapper, trigger.element, sheet.element);

  return {
    element: wrapper,
    update(next) {
      current = next;
      trigger.update({
        title: next.title,
        status: next.status,
        icon: next.icon,
        onPress: () => setOpen(true),
        trailing: trailingIcon,
        data: next.data,
      });
      sheet.update(toSheetProps(next, next.open ?? internalOpen, () => setOpen(false)));
    },
  };
}

/**
 * Progressive disclosure into a bounded Sheet instead of nesting Disclosure inside Disclosure.
 * Renders a ListItem row with a chevron that opens the Sheet; supports controlled or uncontrolled state.
 */
export function DetailSheet(props: DetailSheetProps, scope?: Scope): HTMLDivElement {
  return createDetailSheet(scope, props).element;
}

/**
 * Compact empty state: one clear title, an optional one-line explanation, and at most one primary action.
 */
export function EmptyState({
  title,
  description,
  action,
  data,
}: EmptyStateProps): HTMLDivElement {
  const descriptionEl =
    description !== undefined && description !== null && description !== ''
      ? Text({ variant: 'caption', muted: true, children: description })
      : null;
  const actionEl =
    action !== undefined && action !== null && action !== false
      ? el('div', { className: 'pool-empty-state-action' }, action)
      : null;
  return el(
    'div',
    { className: 'pool-empty-state pool-well', attrs: dataProps(data) },
    Text({ variant: 'small', children: title }),
    descriptionEl,
    actionEl,
  );
}

/** A destination's page: its one h1 (with optional eyebrow, description, and trailing artwork), then its sections, in the same order and rhythm on every page. */
export function Page({
  title,
  eyebrow,
  description,
  headerExtra,
  trailing,
  headingData,
  children,
  data,
}: PageProps): HTMLDivElement {
  const eyebrowEl =
    eyebrow !== undefined && eyebrow !== null && eyebrow !== ''
      ? Text({ variant: 'small', muted: true, children: eyebrow })
      : null;
  const descriptionEl =
    description !== undefined && description !== null && description !== ''
      ? Text({ variant: 'caption', muted: true, children: description })
      : null;
  const titleEl = Text({ as: 'h1', variant: 'title', children: title });
  const heading = Stack({
    gap: 'xs',
    data: headingData,
    children: [eyebrowEl, titleEl, descriptionEl, headerExtra],
  });
  const hasRichHeading = Boolean(eyebrow || description || headerExtra || headingData);
  const top =
    trailing !== undefined
      ? Row({ gap: 'md', children: [heading, trailing] })
      : hasRichHeading
        ? heading
        : titleEl;

  return Stack({ gap: 'lg', data, children: [top, children] });
}

function approvalFooterNodes(
  extraAction: DomChild | undefined,
  cancelEl: HTMLElement,
  confirmEl: HTMLElement,
): readonly DomChild[] {
  return extraAction !== undefined ? [extraAction, cancelEl, confirmEl] : [cancelEl, confirmEl];
}

function toApprovalDialogProps(
  props: ApprovalDialogProps,
  getCurrent: () => ApprovalDialogProps,
  footer: readonly DomChild[],
): DialogProps {
  return {
    title: props.title,
    open: props.open,
    onClose: () => getCurrent().onCancel(),
    closeLabel: props.closeLabel,
    presentation: props.presentation,
    headingData: props.headingData,
    data: props.data,
    footerStatus: props.status,
    footer,
    children: props.children,
  };
}

/**
 * Creates an updatable ApprovalDialog handle preserving the underlying dialog element across updates.
 */
export function createApprovalDialog(
  scope: Scope | undefined,
  initialProps: ApprovalDialogProps,
): ControlHandle<HTMLElement, ApprovalDialogProps> {
  let current = initialProps;
  let prevExtraAction = initialProps.extraAction;
  const cancelButton = createButton({
    variant: 'quiet',
    label: initialProps.cancelLabel,
    onPress: () => current.onCancel(),
    data: initialProps.cancelData,
  });
  const confirmButton = createButton({
    variant: 'primary',
    label: initialProps.confirmLabel,
    pending: initialProps.confirmPending,
    onPress: initialProps.onConfirm ? () => current.onConfirm?.() : undefined,
    data: initialProps.confirmData,
  });
  let footerNodes = approvalFooterNodes(
    initialProps.extraAction,
    cancelButton.element,
    confirmButton.element,
  );
  const dialog = createDialog(
    scope,
    toApprovalDialogProps(initialProps, () => current, footerNodes),
  );

  return {
    element: dialog.element,
    update(next) {
      current = next;
      cancelButton.update({
        variant: 'quiet',
        label: next.cancelLabel,
        onPress: () => current.onCancel(),
        data: next.cancelData,
      });
      confirmButton.update({
        variant: 'primary',
        label: next.confirmLabel,
        pending: next.confirmPending,
        onPress: next.onConfirm ? () => current.onConfirm?.() : undefined,
        data: next.confirmData,
      });
      if (next.extraAction !== prevExtraAction) {
        prevExtraAction = next.extraAction;
        footerNodes = approvalFooterNodes(next.extraAction, cancelButton.element, confirmButton.element);
      }
      dialog.update(toApprovalDialogProps(next, () => current, footerNodes));
    },
  };
}

/**
 * A reviewed action: what will happen, then Cancel and one named confirmation. Nothing happens until it is pressed;
 * without `onConfirm` the confirmation is unavailable, and `status` says why or what it will cost.
 */
export function ApprovalDialog(props: ApprovalDialogProps, scope?: Scope): HTMLElement {
  return createApprovalDialog(scope, props).element;
}
