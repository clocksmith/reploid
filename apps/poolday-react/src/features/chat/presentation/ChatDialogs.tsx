import { useState } from '@reploid/poolday-dom';
import { ApprovalDialog, Button, Disclosure, Field, MultiChoice, Section, SingleChoice, Stack, Swap, Text, TextArea, Toggle } from '@reploid/poolday-ui';
import type { ConversationCommands, ConversationSnapshot, DownloadView, PrivacyView } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';
import { AdapterChoices } from './AdapterChoices';
import { modelFamilyGroups } from './modelFamilyGroups';

/**
 * "Who can read it?": the answer for the next message, the one audience choice, and everything about where it runs
 * and what else can be seen behind Advanced. A choice with no alternative is not shown. Nothing changes until Apply.
 */
export function PrivacyDialog({ privacy, commands, presentation = 'modal' }: { readonly privacy: PrivacyView; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  const local = privacy.route === 'local';
  const routes = privacy.routes;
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
      onConfirm={privacy.editable && !privacy.applying && routes.length ? commands.applyPrivacy : undefined}
      cancelData={{ 'data-privacy-cancel': true }}
      confirmData={{ 'data-privacy-apply': true }}
      data={{ 'data-privacy-dialog': true }}
      status={privacy.error || !routes.length ? <Text as="span" variant="small" data={{ 'data-privacy-error': true }}>{privacy.error || t.privacy.noRoute}</Text> : undefined}
    >
      <Stack gap="md">
        <Text data={{ 'data-privacy-answer': true }}>{privacy.answer}</Text>
        <Toggle
          title={privacy.deviceOnlyOption.title}
          status={privacy.deviceOnlyOption.status}
          checked={local}
          disabled={privacy.deviceOnlyOption.disabled}
          onChange={commands.setDeviceOnly}
          controlData={{ 'data-privacy-device-only': true }}
          data={{ 'data-device-only-choice': true }}
        />
        <Toggle
          title={privacy.ownDevicesOption.title}
          status={privacy.ownDevicesOption.status}
          checked={local || privacy.ownDevices}
          disabled={privacy.ownDevicesOption.disabled}
          onChange={commands.setOwnDevices}
          controlData={{ 'data-privacy-own-devices': true }}
          data={{ 'data-participant-choices': true }}
        />
        <Disclosure quiet summary={t.privacy.advanced} data={{ 'data-privacy-detail': true }}>
          <Stack gap="md">
            {routes.length > 0 && <SingleChoice
              label={t.privacy.route}
              value={privacy.route}
              onChange={(value) => commands.pickRoute(value)}
              options={routes.map((option) => ({ ...option, inputData: { 'data-privacy-route': true }, statusData: { 'data-route-status': option.value } }))}
              data={{ 'data-privacy-controls': true, 'data-route-choices': true }}
            />}
            {privacy.editable && privacy.splitModelChoice && (
              <Button variant="quiet" label={t.privacy.pickModel} onPress={() => { commands.closePrivacy(); commands.openSheet(); }} />
            )}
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
                'own-devices': privacy.notes['own-devices'] ? <Text variant="small" muted data={{ 'data-preset-note': 'own-devices' }}>{privacy.notes['own-devices']}</Text> : null,
              }}
            />
          </Stack>
        </Disclosure>
      </Stack>
    </ApprovalDialog>
  );
}

/** The reviewed download: its size is checked and shown before anything downloads, and the sharing choices apply with it. */
export function DownloadDialog({ download, commands, presentation = 'modal' }: { readonly download: DownloadView | null; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  const selectedModel = download?.models.find(model => model.value === download.modelId
    || model.adapterOptions?.some(option => option.value === download.modelId));
  const selected = selectedModel?.value ?? null;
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
            <Section title={t.download.model}>
              <SingleChoice
                label={t.download.model}
                labelHidden
                density="compact"
                value={selected}
                onChange={(value) => commands.selectDownloadModel(value)}
                groups={modelFamilyGroups(download.models, selected)}
                data={{ 'data-download-model': true }}
              />
            </Section>
          )}
          <AdapterChoices download options={selectedModel?.adapterOptions} value={download.modelId}
            onChange={commands.selectDownloadModel} />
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
    <ApprovalDialog
      title={t.rename.title}
      open={rename.open}
      onCancel={commands.closeRename}
      closeLabel={t.close}
      cancelLabel={t.cancel}
      confirmLabel={t.rename.save}
      onConfirm={rename.value.trim() ? commands.saveRename : undefined}
      presentation={presentation}
      cancelData={{ 'data-rename-cancel': true }}
      confirmData={{ 'data-rename-save': true }}
      data={{ 'data-rename-dialog': true }}
    >
      <Field label={t.rename.name} value={rename.value} onChange={commands.setRenameValue} required maxLength={256} autoFocus={presentation !== 'inline'} data={{ 'data-thread-name': true }} />
    </ApprovalDialog>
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

/** Reviewed carry-forward: choose earlier messages to copy into a new thread's draft. Nothing is sent from here. */
export function CarryForwardDialog({ carry, commands, presentation = 'modal' }: { readonly carry: ConversationSnapshot['carryForward']; readonly commands: ConversationCommands; readonly presentation?: 'modal' | 'inline' }) {
  if (!carry.open) return null;
  return <ReviewedCarryForward carry={carry} commands={commands} presentation={presentation} />;
}

function ReviewedCarryForward({ carry, commands, presentation }: {
  readonly carry: Extract<ConversationSnapshot['carryForward'], { open: true }>;
  readonly commands: ConversationCommands;
  readonly presentation: 'modal' | 'inline';
}) {
  const [edited, setEdited] = useState<string | null>(null);
  const draft = edited ?? carry.draft;
  const canApply = edited === null ? carry.canApply : Boolean(draft.trim());
  return (
    <ApprovalDialog
      title={t.context.title}
      open={carry.open}
      onCancel={commands.closeCarryForward}
      closeLabel={t.close}
      cancelLabel={t.cancel}
      confirmLabel={t.context.apply}
      onConfirm={canApply ? () => commands.applyCarryForward(draft) : undefined}
      presentation={presentation}
      cancelData={{ 'data-carry-cancel': true }}
      confirmData={{ 'data-carry-apply': true }}
      data={{ 'data-carry-dialog': true }}
    >
      <Stack gap="md">
        <Text variant="small" data={{ 'data-carry-note': true }}>{t.context.note}</Text>
        {edited === null && (
          <MultiChoice
            label={t.context.choose}
            values={carry.items.filter((item) => item.checked).map((item) => item.id)}
            onChange={(ids) => commands.setCarrySelection(ids)}
            options={carry.items.map((item) => ({ value: item.id, title: item.role, status: item.text, inputData: { 'data-carry-item': item.id } }))}
            data={{ 'data-carry-items': true }}
          />
        )}
        <Disclosure quiet summary={t.context.review} data={{ 'data-carry-review': true }}>
          <TextArea label={t.context.draft} rows={4} value={draft} hint={t.context.draftHint}
            onChange={setEdited} data={{ 'data-carry-draft': true }} />
        </Disclosure>
      </Stack>
    </ApprovalDialog>
  );
}
