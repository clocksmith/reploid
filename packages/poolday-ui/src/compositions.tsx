import { useState, type ReactNode } from '@reploid/poolday-dom';
import { Button } from './buttons.js';
import { Dialog, Sheet } from './dialog.js';
import { Icon, type IconName } from './icon.js';
import { dataProps, type DataAttributes } from './internal.js';
import { Row, Stack } from './layout.js';
import { ListItem } from './rows.js';
import { Text } from './text.js';

/**
 * Progressive disclosure into a bounded Sheet instead of nesting Disclosure inside Disclosure.
 * Renders a ListItem row with a chevron that opens the Sheet; supports controlled or uncontrolled state.
 */
export function DetailSheet({
  title,
  status,
  icon,
  sheetTitle,
  closeLabel,
  open,
  onOpenChange,
  footer,
  footerStatus,
  wide = false,
  tall = false,
  presentation = 'modal',
  children,
  data,
  sheetData,
}: {
  readonly title: string;
  readonly status?: ReactNode;
  readonly icon?: IconName;
  readonly sheetTitle?: string;
  readonly closeLabel: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly footer?: ReactNode;
  readonly footerStatus?: ReactNode;
  readonly wide?: boolean;
  readonly tall?: boolean;
  readonly presentation?: 'modal' | 'inline';
  readonly children: ReactNode;
  readonly data?: DataAttributes;
  readonly sheetData?: DataAttributes;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  return (
    <>
      <ListItem
        title={title}
        status={status}
        icon={icon}
        onPress={() => setOpen(true)}
        trailing={<Icon name="next" size="sm" />}
        data={data}
      />
      <Sheet
        title={sheetTitle ?? title}
        open={isOpen}
        onClose={() => setOpen(false)}
        closeLabel={closeLabel}
        footer={footer}
        footerStatus={footerStatus}
        wide={wide}
        tall={tall}
        presentation={presentation}
        data={sheetData}
      >
        {children}
      </Sheet>
    </>
  );
}

/**
 * Compact empty state: one clear title, an optional one-line explanation, and at most one primary action.
 */
export function EmptyState({
  title,
  description,
  action,
  data,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly data?: DataAttributes;
}) {
  return (
    <div className="pool-empty-state pool-well" {...dataProps(data)}>
      <Text variant="small">{title}</Text>
      {description !== undefined && description !== null && description !== '' && (
        <Text variant="caption" muted>
          {description}
        </Text>
      )}
      {action !== undefined && <div className="pool-empty-state-action">{action}</div>}
    </div>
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
}: {
  readonly title: string;
  readonly eyebrow?: ReactNode;
  readonly description?: ReactNode;
  readonly headerExtra?: ReactNode;
  readonly trailing?: ReactNode;
  readonly headingData?: DataAttributes;
  readonly children: ReactNode;
  readonly data?: DataAttributes;
}) {
  const heading = (
    <Stack gap="xs" data={headingData}>
      {eyebrow !== undefined && eyebrow !== null && eyebrow !== '' && (
        <Text variant="small" muted>
          {eyebrow}
        </Text>
      )}
      <Text as="h1" variant="title">
        {title}
      </Text>
      {description !== undefined && description !== null && description !== '' && (
        <Text variant="caption" muted>
          {description}
        </Text>
      )}
      {headerExtra}
    </Stack>
  );
  return (
    <Stack gap="lg" data={data}>
      {trailing !== undefined ? <Row gap="md">{heading}{trailing}</Row> : eyebrow || description || headerExtra || headingData ? heading : <Text as="h1" variant="title">{title}</Text>}
      {children}
    </Stack>
  );
}

/**
 * A reviewed action: what will happen, then Cancel and one named confirmation. Nothing happens until it is pressed;
 * without `onConfirm` the confirmation is unavailable, and `status` says why or what it will cost.
 */
export function ApprovalDialog({
  title,
  open,
  onCancel,
  closeLabel,
  cancelLabel,
  confirmLabel,
  onConfirm,
  confirmPending = false,
  status,
  extraAction,
  presentation = 'modal',
  children,
  headingData,
  cancelData,
  confirmData,
  data,
}: {
  readonly title: string;
  readonly open: boolean;
  /** Cancel, Close, Escape and a backdrop dismissal. */
  readonly onCancel: () => void;
  readonly closeLabel: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly onConfirm?: (() => void) | undefined;
  readonly confirmPending?: boolean;
  readonly status?: ReactNode;
  readonly extraAction?: ReactNode;
  readonly presentation?: 'modal' | 'inline';
  readonly children: ReactNode;
  readonly headingData?: DataAttributes;
  readonly cancelData?: DataAttributes;
  readonly confirmData?: DataAttributes;
  readonly data?: DataAttributes;
}) {
  return (
    <Dialog
      title={title}
      open={open}
      onClose={onCancel}
      closeLabel={closeLabel}
      presentation={presentation}
      headingData={headingData}
      data={data}
      footerStatus={status}
      footer={
        <>
          {extraAction}
          <Button variant="quiet" label={cancelLabel} onPress={onCancel} data={cancelData} />
          <Button variant="primary" label={confirmLabel} pending={confirmPending} onPress={onConfirm} data={confirmData} />
        </>
      }
    >
      {children}
    </Dialog>
  );
}
