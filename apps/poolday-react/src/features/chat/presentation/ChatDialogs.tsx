import { ApprovalDialog, Button, Dialog, Disclosure, Field, MultiChoice, SingleChoice, Stack, Swap, Text, Toggle } from '@reploid/poolday-ui';
import type { ConversationCommands, ConversationSnapshot, DownloadView, PrivacyView } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';

/**
 * "Who can read it?": the answer for the next message, the one audience choice, and everything about where it runs
 * and what else can be seen behind Advanced. A choice with no alternative is not shown. Nothing changes until Apply.
 */
export function PrivacyDialog({ privacy, commands, presentation = 'modal' }: { readonly privacy: PrivacyView; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  const local = privacy.route === 'local';
  const protections = privacy.protections.filter((option) => !option.disabled || option.value === privacy.protection);
  return (
    <ApprovalDialog
      title={t.privacy.title}
      open={privacy.open}
      presentation={presentation}
      onCancel={commands.closePrivacy}
      closeLabel={t.close}
      cancelLabel={t.cancel}
      confirmLabel={t.privacy.apply}
      confirmPending={privacy.applying}
      onConfirm={privacy.editable && !privacy.applying ? commands.applyPrivacy : undefined}
      cancelData={{ 'data-privacy-cancel': true }}
      confirmData={{ 'data-privacy-apply': true }}
      data={{ 'data-privacy-dialog': true }}
      status={privacy.error ? <Text as="span" variant="small" data={{ 'data-privacy-error': true }}>{privacy.error}</Text> : undefined}
    >
      <Stack gap="md">
        <Text data={{ 'data-privacy-answer': true }}>{privacy.answer}</Text>
        <Toggle
          title={privacy.ownDevicesOption.title}
          status={local ? privacy.routes.find((option) => option.value === 'local')?.status : privacy.ownDevicesOption.status}
          checked={local || privacy.ownDevices}
          disabled={privacy.ownDevicesOption.disabled}
          onChange={commands.setOwnDevices}
          controlData={{ 'data-privacy-own-devices': true }}
          data={{ 'data-participant-choices': true }}
        />
        <Disclosure quiet summary={t.privacy.advanced} data={{ 'data-privacy-detail': true }}>
          <Stack gap="md">
            <SingleChoice
              label={t.privacy.route}
              value={privacy.route}
              onChange={(value) => commands.pickRoute(value)}
              options={privacy.routes.map((option) => ({ ...option, inputData: { 'data-privacy-route': true }, statusData: { 'data-route-status': option.value } }))}
              data={{ 'data-privacy-controls': true, 'data-route-choices': true }}
            />
            {protections.length > 1 && (
              <SingleChoice
                label={t.privacy.protection}
                value={privacy.protection}
                onChange={(value) => commands.pickProtection(value)}
                options={protections.map((option) => ({ ...option, inputData: { 'data-privacy-protection': true }, statusData: { 'data-protection-status': option.value } }))}
                data={{ 'data-privacy-controls': true, 'data-protection-choices': true }}
              />
            )}
            {privacy.splitNote !== '' && (
              <Text variant="small" muted data={{ 'data-split-note': true }}>
                {privacy.splitNote}
              </Text>
            )}
            <Swap
              shown={privacy.preset}
              options={{
                standard: <Text variant="small" muted data={{ 'data-preset-note': 'standard' }}>{privacy.notes.standard}</Text>,
                'own-devices': <Text variant="small" muted data={{ 'data-preset-note': 'own-devices' }}>{privacy.notes['own-devices']}</Text>,
              }}
            />
            <Text variant="small" muted>
              {t.privacy.newOnly}
            </Text>
          </Stack>
        </Disclosure>
      </Stack>
    </ApprovalDialog>
  );
}

/** The reviewed download: its size is checked and shown before anything downloads, and the sharing choices apply with it. */
export function DownloadDialog({ download, commands, presentation = 'modal' }: { readonly download: DownloadView | null; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  return (
    <ApprovalDialog
      title={download?.title ?? ''}
      open={!!download?.open}
      onCancel={commands.closeDownload}
      closeLabel={t.close}
      cancelLabel={t.cancel}
      confirmLabel={download?.confirm ?? ''}
      onConfirm={download?.ready ? commands.confirmDownload : undefined}
      presentation={presentation}
      headingData={{ 'data-download-title': true }}
      cancelData={{ 'data-download-cancel': true }}
      confirmData={{ 'data-download-confirm': true }}
      data={{ 'data-model-dialog': true }}
      status={<Text as="span" variant="small" muted data={{ 'data-download-size': true }}>{download?.size ?? ''}</Text>}
      extraAction={download?.retry && <Button variant="quiet" label={t.download.retry} onPress={commands.retryDownloadCheck} data={{ 'data-retry-download-check': true }} />}
    >
      {download && (
        <Stack gap="md">
          {download.choose && (
            <SingleChoice
              label={t.download.model}
              value={download.modelId}
              onChange={(value) => commands.selectDownloadModel(value)}
              options={download.models.map((model) => ({ value: model.value, title: model.title }))}
              data={{ 'data-download-model': true }}
            />
          )}
          <MultiChoice
            label={t.download.sharing}
            values={download.sharingValues}
            onChange={(values) => commands.setDownloadSharing(values)}
            options={download.sharing.map((option) => ({ ...option, data: { [`data-download-${option.value}`]: true } }))}
            data={{ 'data-download-sharing': true }}
          />
          <Text variant="small" muted data={{ 'data-download-explanation': true }}>
            {download.explanation}
          </Text>
          {download.fit !== '' && (
            <Text variant="small" muted data={{ 'data-download-fit': true }}>
              {download.fit}
            </Text>
          )}
        </Stack>
      )}
    </ApprovalDialog>
  );
}

/** Rename a thread: one field, Save or Cancel. */
export function RenameDialog({ rename, commands, presentation = 'modal' }: { readonly rename: ConversationSnapshot['rename']; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  return (
    <Dialog
      title={t.rename.title}
      open={rename.open}
      onClose={commands.closeRename}
      closeLabel={t.close}
      presentation={presentation}
      data={{ 'data-rename-dialog': true }}
      footer={
        <>
          <Button variant="quiet" label={t.cancel} onPress={commands.closeRename} data={{ 'data-rename-cancel': true }} />
          <Button variant="primary" label={t.rename.save} onPress={rename.value.trim() ? commands.saveRename : undefined} data={{ 'data-rename-save': true }} />
        </>
      }
    >
      <Field label={t.rename.name} value={rename.value} onChange={commands.setRenameValue} required maxLength={256} autoFocus={presentation !== 'inline'} data={{ 'data-thread-name': true }} />
    </Dialog>
  );
}

/** A conversation that needs permission to reach another computer: what is sent, to whom, Allow or Cancel. */
export function RemotePermissionDialog({ permission, commands, presentation = 'modal' }: { readonly permission: ConversationSnapshot['remotePermission']; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  const decline = () => { if (permission) commands.declineRemote(permission.key); };
  return (
    <ApprovalDialog
      title={permission?.title ?? ''}
      open={!!permission}
      onCancel={decline}
      closeLabel={t.cancel}
      cancelLabel={t.cancel}
      confirmLabel={t.remote.allow}
      onConfirm={() => { if (permission) commands.allowRemote(permission.key); }}
      presentation={presentation}
      cancelData={{ 'data-remote-permission-decline': true }}
      confirmData={{ 'data-remote-permission-allow': true }}
      data={{ 'data-remote-permission': true }}
    >
      {permission && (
        <Stack gap="sm">
          <Text>{permission.what}</Text>
          <Text variant="small" muted>
            {`${t.remote.recipient} `}
            <Text as="code" variant="small" mono>
              {permission.recipient}
            </Text>
          </Text>
        </Stack>
      )}
    </ApprovalDialog>
  );
}
