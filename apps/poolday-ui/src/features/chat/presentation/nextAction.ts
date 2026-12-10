import type { createButton } from '@reploid/poolday-ui';
import type { ComposerView, ConversationCommands, NextAction } from '../domain/conversation';
import { conversation as t } from '../../../l10n/conversation';

type ButtonProps = Parameters<typeof createButton>[0];

/** The commands a next action calls. */
export type NextActionCommands = Pick<ConversationCommands,
  'joinHost' | 'cancelDownload' | 'cancelQueuedSend' | 'reviewSharedModel' | 'reviewNetworkExecution' | 'downloadLocal' | 'retryConnection'>;

/**
 * The button for a next action. The composer offers it beside its status; after a failed turn whose Retry cannot
 * run, that turn offers it instead, so the action looks and behaves the same in both places.
 */
export function nextActionProps(
  action: NextAction,
  labels: ComposerView['nextLabels'],
  getCommands: () => NextActionCommands,
): ButtonProps {
  switch (action) {
    case 'join':
      return { variant: 'primary', label: labels.join, onPress: () => getCommands().joinHost(), data: { 'data-join-host': true } };
    case 'cancel-download':
      return { variant: 'quiet', label: t.cancelDownload, onPress: () => getCommands().cancelDownload(), data: { 'data-cancel-download': true } };
    case 'cancel-queued':
      return { variant: 'quiet', label: t.cancel, onPress: () => getCommands().cancelQueuedSend(), data: { 'data-cancel-queued-send': true } };
    case 'review-shared':
      return { variant: 'quiet', label: labels.reviewShared, onPress: () => getCommands().reviewSharedModel(), data: { 'data-review-shared-model': true } };
    case 'network-opt-in':
      return { variant: 'quiet', label: t.chooseWhere, hasPopup: 'dialog', onPress: () => getCommands().reviewNetworkExecution(), data: { 'data-review-network-execution': true } };
    case 'download-local':
      return { variant: 'quiet', label: labels.downloadLocal, hasPopup: 'dialog', onPress: () => getCommands().downloadLocal(), data: { 'data-download-local': true } };
    case 'retry':
      return { variant: 'quiet', label: labels.retry, onPress: labels.retryPending ? undefined : () => getCommands().retryConnection(), data: { 'data-retry-connection': true } };
  }
}
