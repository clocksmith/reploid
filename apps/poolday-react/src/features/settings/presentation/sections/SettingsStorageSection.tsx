import { useEffect, useState, useSyncExternalStore } from '@reploid/poolday-dom';
import { ApprovalDialog, Button, List, ListItem, Section, Stack, StatusLine, Text, Toggle } from '@reploid/poolday-ui';
import type { SettingsServices, Store, StoredDownload } from '../../domain/services';
import { settingsStrings as t } from '../../../../l10n/settings';
import { FileSharingOptions } from './SettingsFileSharingOptions';

const useStore = <T,>(store: Store<T>) => useSyncExternalStore(store.subscribe, store.getState);
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function StorageSection({ services }: { readonly services: SettingsServices }) {
  const snapshot = useStore(services.snapshot);
  const storage = services.storage;
  const [rows, setRows] = useState<ReadonlyArray<StoredDownload>>([]);
  const [status, setStatus] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [removing, setRemoving] = useState<StoredDownload | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Settings measures storage each time it opens, and on Refresh.
  useEffect(() => {
    if (!storage) return undefined;
    let current = true;
    setStatus(t.checkingFiles);
    storage.list().then(
      (list) => {
        if (!current) return;
        setRows(list);
        setStatus(t.storedModels(list.length));
      },
      (cause: unknown) => current && setStatus(message(cause)),
    );
    return () => {
      current = false;
    };
  }, [storage, revision]);

  const confirmRemove = () => {
    if (!storage || !removing || busy) return;
    setBusy(true);
    storage.remove(removing.id).then(
      () => {
        setRemoving(null);
        setRevision((value) => value + 1);
      },
      (cause: unknown) => setRemoveError(message(cause)),
    ).finally(() => setBusy(false));
  };

  return (
    <Section title={t.storage} help={t.storageHelp} data={{ 'data-settings-storage': true }}>
      <List>
        {snapshot.automaticDownloads !== null && (
          <Toggle icon="download" title={services.choices.automaticDownloads.label} help={services.choices.automaticDownloads.help}
            checked={snapshot.automaticDownloads} onChange={(enabled) => {
              setDownloadError('');
              void services.setAutomaticDownloads(enabled).catch(cause => setDownloadError(message(cause)));
            }} controlData={{ 'data-automatic-downloads': true }} />
        )}
        {downloadError && <StatusLine muted={false}>{downloadError}</StatusLine>}
        {storage ? (
          <Stack gap="sm" data={{ 'data-model-storage': true }}>
            {rows.length > 0 && (
              <Stack gap="sm" data={{ 'data-stored-models': true }}>
                {rows.map((row) => (
                  <ListItem
                    key={row.id}
                    title={row.label}
                    trailing={
                      <Button
                        variant="quiet"
                        label={t.remove}
                        accessibleLabel={t.removeModel(row.name)}
                        onPress={() => {
                          setRemoveError(null);
                          setRemoving(row);
                        }}
                        data={{ 'data-storage-remove': row.id }}
                      />
                    }
                    data={{ 'data-stored-model': row.id }}
                  />
                ))}
              </Stack>
            )}
            <ListItem
              title={<StatusLine data={{ 'data-storage-status': true }}>{status}</StatusLine>}
              trailing={<Button variant="quiet" label={t.refresh} onPress={() => setRevision((value) => value + 1)} data={{ 'data-storage-refresh': true }} />}
            />
          </Stack>
        ) : (
          <Text variant="small" muted data={{ 'data-settings-storage-summary': true }}>
            {snapshot.storageSummary}
          </Text>
        )}
        <FileSharingOptions services={services} snapshot={snapshot} />
      </List>
      <ApprovalDialog
        title={t.removeTitle}
        open={removing !== null}
        onCancel={() => setRemoving(null)}
        closeLabel={t.close}
        cancelLabel={t.cancel}
        confirmLabel={t.removeConfirm}
        onConfirm={busy ? undefined : confirmRemove}
        cancelData={{ 'data-storage-cancel': true }}
        confirmData={{ 'data-storage-confirm': true }}
        data={{ 'data-storage-dialog': true }}
        status={removeError ? <Text as="span" variant="small" data={{ 'data-storage-remove-error': true }}>{removeError}</Text> : undefined}
      >
        <Stack gap="sm">
          <Text data={{ 'data-storage-remove-name': true }}>{removing?.name ?? ''}</Text>
          <Text variant="small" muted>
            {t.removeNote}
          </Text>
        </Stack>
      </ApprovalDialog>
    </Section>
  );
}
