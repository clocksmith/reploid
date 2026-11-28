/**
 * The permission prompt for sending a thread's request to another computer: which attempt is waiting for it, how the
 * prompt reads, and the two answers. Moved here from the conversation controller (conversation-controller.js), which
 * looked the waiting attempt up in three places. The session grants or declines; this only finds and words it.
 */
import { remotePermissionText } from '../../ui/pool-home/remote-permission.js';

/** The thread's attempt waiting for permission to send to another computer, if any. */
export const pendingApproval = thread => thread?.attempts?.find(item => item.status === 'approval' && item.approval?.permissionNeed) ?? null;

/** The prompt the snapshot shows for that attempt, or null. */
export function remotePermissionView(thread) {
  const pending = pendingApproval(thread);
  return pending ? {
    key: JSON.stringify([thread.id, pending.id, pending.approval.id]),
    title: 'Send to another computer?', what: remotePermissionText(pending.approval.permissionNeed).what,
    recipient: [...new Set(pending.approval.privacyBinding?.route.hops.map(hop => hop.recipient))].join(', ') || pending.approval.recipientIdentity || 'another computer'
  } : null;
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
