import { useState } from 'react';
import { Button, Dialog, Disclosure, Field, Sheet, SingleChoice, Stack, StatusLine, Text, Toggle } from '@reploid/poolday-ui';
import type { FileDownload, FileMode, FileSharingSelection, SettingsServices, SettingsSnapshot } from '../../domain/services';
import { settingsStrings as t } from '../../../../l10n/settings';

type Props = { readonly services: SettingsServices; readonly snapshot: SettingsSnapshot };

export function FileSharingOptions({ services, snapshot }: Props) {
  const { choices } = services;
  const [selection, setSelection] = useState<FileSharingSelection>({ modelId: null, mode: snapshot.defaultFileMode, allowance: null });
  const [picker, setPicker] = useState<{ modelId: string | null } | null>(null);
  const [download, setDownload] = useState<FileDownload | null>(null);
  const [error, setError] = useState('');
  const files = snapshot.fileSharing(selection);
  if (!files) return null;

  const selected = files.models.find(model => model.id === files.modelId);
  const stage = (changes: Partial<FileSharingSelection>) => setSelection(current => ({ ...current, ...changes }));
  const chooseModel = (modelId: string) => {
    stage({ modelId });
    setPicker(null);
  };
  const run = (action: () => Promise<unknown>) => {
    setError('');
    void action().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  };
  return (
    <>
      <Toggle icon="copy" title={choices.shareModelFiles.label} help={choices.shareModelFiles.help}
        status={files.status} checked={files.enabled} disabled={files.toggleDisabled}
        onChange={(on) => run(() => services.setFileSharing(on))}
        controlData={{ 'data-toggle-file-contribution': true }} data={{ 'data-file-sharing-row': true }} />
      {error && <StatusLine muted={false}>{error}</StatusLine>}
      {files.progress && <StatusLine muted={false} data={{ 'data-file-progress': true }}>{files.progress}</StatusLine>}
      <Disclosure quiet summary={t.downloadOptions} data={{ 'data-model-sharing-limits': true }}>
        <Stack gap="md">
          <SingleChoice<FileMode> label={choices.filesToShare.label} value={files.mode}
            onChange={(mode) => stage({ mode })}
            options={files.modes.map(({ value, title, status, disabled }) => ({ value, title, status, disabled, inputData: { 'data-file-mode': value } }))} />
          {files.allowanceShown && (
            <>
              <Button label={selected?.name ?? t.chooseModel} hasPopup="dialog"
                accessibleLabel={selected ? t.changeModel(selected.name) : t.chooseModel}
                disabled={files.modelDisabled || !files.models.length} onPress={() => setPicker({ modelId: files.modelId })}
                data={{ 'data-choose-download-model': true }} />
              <Field type="number" label={choices.downloadAllowance.label} help={choices.downloadAllowance.help}
                value={files.allowance} min={1} max={files.allowanceMax} disabled={files.allowanceDisabled}
                onChange={(allowance) => stage({ allowance })} data={{ 'data-file-download': true }} />
              {files.suggestedAllowance !== null && <Button variant="quiet" label={t.useFullSize(files.suggestedAllowance)}
                onPress={() => stage({ allowance: String(files.suggestedAllowance) })} />}
              <Stack gap="xs">
                <Button label={t.reviewDownload} hasPopup="dialog" disabled={!files.download}
                  onPress={() => setDownload(files.download)} data={{ 'data-review-file-download': true }} />
                {files.downloadIssue && <StatusLine>{files.downloadIssue}</StatusLine>}
              </Stack>
            </>
          )}
          {files.limits && <Text variant="small" muted data={{ 'data-file-limits': true }}>{files.limits}</Text>}
        </Stack>
      </Disclosure>
      <Sheet title={t.chooseModel} closeLabel={t.close} open={picker !== null} onClose={() => setPicker(null)}>
        <SingleChoice label={choices.downloadModel.label} labelHidden value={picker?.modelId ?? null}
          onChange={(modelId, input) => input.browsing ? setPicker({ modelId }) : chooseModel(modelId)}
          onCommit={chooseModel} autoFocusChecked disabled={files.modelDisabled}
          options={files.models.map(({ id, name }) => ({ value: id, title: name, data: { 'data-contribution-model': id } }))}
          data={{ 'data-contribution-models': true }} />
      </Sheet>
      <Dialog title={t.reviewDownload} open={download !== null} onClose={() => setDownload(null)} closeLabel={t.close}
        footer={<>
          <Button variant="quiet" label={t.cancel} onPress={() => setDownload(null)} />
          <Button variant="primary" label={download?.mode === 'full-model' ? t.confirmDownload : t.allowDownloads}
            onPress={download ? () => {
              setDownload(null);
              run(() => services.downloadFiles(download));
            } : undefined} data={{ 'data-confirm-file-download': true }} />
        </>}>
        {download && <Stack gap="sm">
          <Text>{download.name}</Text>
          <Text variant="small">{files.modes.find(({ value }) => value === download.mode)?.title}</Text>
          <Text variant="small">{t.maximumTotal(download.downloadBytes)}</Text>
          <Text variant="small" muted>{t.allowancePolicy}</Text>
        </Stack>}
      </Dialog>
    </>
  );
}
