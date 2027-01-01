// The conversation's permission prompt for sending to another computer (host/decisions/remote-approval.js through
// the conversation controller): which attempt it is for, how it reads, and what Allow and Decline ask the session.
import { afterEach, expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { remotePermissionView } from '../../apps/poolday/host/decisions/remote-approval.js';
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
  expect(view.snapshot().remotePermission).toMatchObject({ key: JSON.stringify(['t', 'a2', 'p']), recipient: 'peer:x' });
  view.controller.allowRemote('old:preview');
  expect(approveRemoteOnce).not.toHaveBeenCalled();
  view.controller.allowRemote(view.snapshot().remotePermission.key);
  await vi.waitFor(() => expect(approveRemoteOnce).toHaveBeenCalledWith('t', 'a2', 'p', expect.objectContaining({ id: 'reploid.remote-answer-once', text: expect.stringContaining('peer:x') })));
  view.controller.declineRemote(JSON.stringify(['another thread', 'a2', 'p']));
  expect(approve).not.toHaveBeenCalled();
  view.controller.declineRemote(view.snapshot().remotePermission.key);
  await vi.waitFor(() => expect(approve).toHaveBeenCalledWith('t', 'a2', 'p', false));
});

it('speaks of a lost computer only when the attempt directly before was lost', () => {
  const lost = { id: 'lost', status: 'failed', error: 'Connection to stage 1 of 2 lost.' }, complete = { id: 'complete', status: 'completed' };
  const waiting = { id: 'waiting', status: 'approval', approval: { id: 'p', permissionNeed: { networkId: 'net', sharingScope: 'mesh', routeId: 'route-2' }, recipientIdentity: 'peer:y' } };
  const view = (...earlier) => remotePermissionView({ id: 't', attempts: [...earlier, waiting] });
  expect(view(complete, lost).failoverNote).toEqual(expect.any(String));
  for (const ordinary of [view(), view(complete), view(lost, complete)]) expect(ordinary).not.toHaveProperty('failoverNote');
  expect(view(lost, complete).title).toBe(view().title);
  expect(view(complete, lost).title).not.toBe(view().title);
});
