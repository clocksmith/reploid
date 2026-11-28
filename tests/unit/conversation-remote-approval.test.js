// The conversation's permission prompt for sending to another computer (host/decisions/remote-approval.js through
// the conversation controller): which attempt it is for, how it reads, and what Allow and Decline ask the session.
import { afterEach, expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { openConversation } from '../fixtures/conversation-view.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it('asks once for the attempt waiting on permission, and Allow grants that need while Decline answers that attempt', async () => {
  const host = createChatSession({ storage: null, models: [CANONICAL_CHAT_MODELS[0]] });
  cleanups.push(() => host.close());
  const need = { networkId: 'net', sharingScope: 'mesh', routeId: 'route-1', disclosure: 'public' };
  const thread = { id: 't', model: CANONICAL_CHAT_MODELS[0], messages: [], grants: [], permissions: { sharingScope: 'mesh', executionLocation: 'network' },
    attempts: [{ id: 'a1', status: 'completed' }, { id: 'a2', status: 'approval', approval: { id: 'p', permissionNeed: need, recipientIdentity: 'peer:x' } }] };
  const state = { ...host.getState(), threads: [thread], selectedId: 't', activeThread: thread, discoveryPhase: 'observed', localDownloadIssue: null };
  const approveRemoteOnce = vi.fn(async () => undefined), approve = vi.fn(async () => undefined);
  const view = openConversation({ ...host, getState: () => state, subscribe: () => () => undefined, approveRemoteOnce, approve });
  cleanups.push(() => view.dispose());
  expect(view.snapshot().remotePermission).toMatchObject({ key: JSON.stringify(['t', 'a2', 'p']), title: 'Send to another computer?', recipient: 'peer:x' });
  view.controller.allowRemote('old:preview');
  expect(approveRemoteOnce).not.toHaveBeenCalled();
  view.controller.allowRemote(view.snapshot().remotePermission.key);
  await vi.waitFor(() => expect(approveRemoteOnce).toHaveBeenCalledWith('t', 'a2', 'p', expect.objectContaining({ id: 'reploid.remote-answer-once', text: expect.stringContaining('peer:x') })));
  view.controller.declineRemote(JSON.stringify(['another thread', 'a2', 'p']));
  expect(approve).not.toHaveBeenCalled();
  view.controller.declineRemote(view.snapshot().remotePermission.key);
  await vi.waitFor(() => expect(approve).toHaveBeenCalledWith('t', 'a2', 'p', false));
});
