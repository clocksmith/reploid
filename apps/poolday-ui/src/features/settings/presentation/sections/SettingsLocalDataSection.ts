import { createSlot, setChildren, type Child, type Scope } from '@reploid/poolday-dom';
import {
  List,
  Section,
  Stack,
  Text,
  createButton,
  createDialog,
  createFilePicker,
  createListItem,
  createStatusLine,
  createText,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { settingsStrings as t } from '../../../../l10n/settings';
import type { ImportPlan, SettingsServices } from '../../domain/services';

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export type LocalDataSectionProps = {
  readonly port: NonNullable<SettingsServices['localData']>;
};

function createImportDialog(scope: Scope, onClose: () => void, onConfirm: () => void) {
  const summaryText = createText(scope, { data: { 'data-data-summary': true }, children: '' });
  const body = Stack({ gap: 'sm', children: [summaryText.element, Text({ variant: 'small', muted: true, children: t.importNote })] });
  const footer: Child[] = [
    createButton({ variant: 'quiet', label: t.cancel, onPress: onClose, data: { 'data-data-cancel': true } }).element,
    createButton({ variant: 'primary', label: t.importConfirm, onPress: onConfirm, data: { 'data-data-confirm': true } }).element,
  ];
  const dialog = createDialog(scope, { title: t.importTitle, open: false, onClose, closeLabel: t.close, data: { 'data-data-dialog': true }, footerStatus: null, footer, children: body });
  return {
    element: dialog.element,
    update(plan: ImportPlan | null, error: string | null) {
      summaryText.update({ data: { 'data-data-summary': true }, children: plan?.summary ?? '' });
      dialog.update({ title: t.importTitle, open: plan !== null, onClose, closeLabel: t.close, data: { 'data-data-dialog': true }, footerStatus: error, footer, children: body });
    },
  };
}

/** Creates an updatable LocalDataSection handle preserving export/import rows and confirmation dialog. */
export function createLocalDataSection(
  scope: Scope,
  initialProps: LocalDataSectionProps,
): ControlHandle<HTMLElement, LocalDataSectionProps> {
  let props = initialProps;
  let status = '';
  let plan: ImportPlan | null = null;
  let error: string | null = null;

  const guard = (work: () => Promise<void> | void): void => {
    Promise.resolve().then(work).catch((cause: unknown) => { if (!scope.disposed) { status = message(cause); sync(); } });
  };
  const exportItem = createListItem({ icon: 'download', title: t.exportData, status: t.exportStatus, onPress: () => guard(() => { status = props.port.exportFile(); sync(); }), data: { 'data-data-export': true } });
  const importItem = createListItem({ icon: 'upload', title: t.importData, status: t.importStatus, onPress: () => undefined, data: { 'data-data-import': true } });
  const filePicker = createFilePicker({
    label: t.dataFile, accept: '.json,application/json',
    onFiles: ([file]) => guard(async () => {
      if (!file) return;
      const next = await props.port.plan(file);
      if (scope.disposed) return;
      if (next.empty) { plan = null; status = `${next.summary} ${t.nothingToImport}`; }
      else { error = null; plan = next; }
      sync();
    }),
    data: { 'data-data-file': true },
    children: (open) => {
      importItem.update({ icon: 'upload', title: t.importData, status: t.importStatus, onPress: () => { status = ''; sync(); open(); }, data: { 'data-data-import': true } });
      return importItem.element;
    },
  });
  const statusLine = createStatusLine({ data: { 'data-data-status': true }, children: '' });
  const statusSlot = createSlot();
  const dialog = createImportDialog(scope, () => { plan = null; sync(); }, () => {
    if (!plan) return;
    try { const done = plan.apply(); plan = null; status = done; }
    catch (cause) { error = message(cause); }
    sync();
  });

  const sync = (): void => {
    if (status !== '') { statusLine.update({ data: { 'data-data-status': true }, children: status }); setChildren(statusSlot, statusLine.element); }
    else setChildren(statusSlot);
    dialog.update(plan, error);
  };
  sync();

  const element = Section({ title: t.yourData, note: t.dataNote, data: { 'data-settings-data': true }, children: [List({ children: [exportItem.element, filePicker.element] }), statusSlot, dialog.element] });
  return { element, update(next) { props = next; sync(); } };
}

/** Local browser data export and reviewed import section. */
export function LocalDataSection(props: LocalDataSectionProps, scope: Scope): HTMLElement {
  return createLocalDataSection(scope, props).element;
}
