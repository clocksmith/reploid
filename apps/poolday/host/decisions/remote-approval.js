/**
 * The permission prompt for sending a thread's request to another computer: which attempt is waiting for it, how the
 * prompt reads, and the two answers. Moved here from the conversation controller (conversation-controller.js), which
 * looked the waiting attempt up in three places. The session grants or declines; this only finds and words it.
 */
import { remotePermissionText } from '../../ui/pool-home/remote-permission.js';
import { creditCapText } from '../../ui/pool-home/service-credit-text.js';

/** The thread's attempt waiting for permission to send to another computer, if any. */
export const pendingApproval = thread => thread?.attempts?.find(item => item.status === 'approval' && item.approval?.permissionNeed) ?? null;

/** The prompt the snapshot shows for that attempt, or null. */
export function remotePermissionView(thread) {
  const pending = pendingApproval(thread);
  if (!pending) return null;
  const recipient = [...new Set(pending.approval.privacyBinding?.route.hops.map(hop => hop.recipient))].join(', ') || pending.approval.recipientIdentity || 'another computer';
  const computerNames = pending.approval.privateDelegation?.computers || {};
  const executorName = computerNames[pending.approval.recipientIdentity] || computerNames[recipient] || recipient;
  const previous = thread.attempts[thread.attempts.indexOf(pending) - 1];
  const hadDisconnect = /disconnect|interrupted|went away|lost/i.test(String(previous?.error || ''));
  const costCap = creditCapText({ creditCap: pending.approval.creditCap }) || null;
  return {
    key: JSON.stringify([thread.id, pending.id, pending.approval.id]),
    title: hadDisconnect ? 'Approve replacement computer?' : 'Send to another computer?',
    what: remotePermissionText(pending.approval.permissionNeed).what,
    recipient,
    executorName,
    ...(costCap ? { costCap } : {}),
    disconnectNote: 'If that computer disconnects mid-answer, execution stops with no double charge and switching requires your approval.',
    ...(hadDisconnect ? { failoverNote: 'The previous contributor disconnected before finishing (no double charge). Approve this fallback computer to send a fresh attempt.' } : {})
  };
}

/** Bind the displayed recipient and wording to the exact preview the person reviewed. */
export function createRemoteApproval({ session, thread, act }) {
  return {
    allow(key) {
      const current = thread(), pending = pendingApproval(current);
      const shown = remotePermissionView(current);
      if (!pending || key !== shown.key) return;
      const wording = { id: 'reploid.remote-answer-once', version: '1', text: [shown.title, shown.what, shown.recipient, 'Allow once'].join('\n') };
      void act(() => session.approveRemoteOnce(current.id, pending.id, pending.approval.id, wording));
    },
    decline(key) {
      const current = thread(), pending = pendingApproval(current);
      if (pending && key === remotePermissionView(current).key) void act(() => session.approve(current.id, pending.id, pending.approval.id, false));
    }
  };
}
