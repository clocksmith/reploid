// @vitest-environment happy-dom
import { cleanup, render, screen } from '@reploid/poolday-dom/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranscript } from '../../../apps/poolday/host/decisions/transcript.js';
import { createMessage, type MessageActions } from '../../../apps/poolday-ui/src/features/chat/presentation/MessagesView';
import type { MessageView } from '../../../apps/poolday-ui/src/features/chat/domain/conversation';

afterEach(cleanup);

const actions: MessageActions = {
  retryAttempt: vi.fn(),
  copyMessage: vi.fn(async () => undefined),
  copyError: vi.fn(async () => undefined),
  inspect: vi.fn(),
  joinHost: vi.fn(),
  cancelDownload: vi.fn(),
  cancelQueuedSend: vi.fn(),
  reviewSharedModel: vi.fn(),
  reviewNetworkExecution: vi.fn(),
  downloadLocal: vi.fn(async () => undefined),
  retryConnection: vi.fn(),
};

type Recovery = NonNullable<MessageView['recovery']>;

function projectAssistant({
  status,
  phase = null,
  content = '',
  error = null,
  usable = true,
  recovery = null,
}: {
  status: string;
  phase?: 'preparing' | 'thinking' | 'writing' | null;
  content?: string;
  error?: string | null;
  usable?: boolean;
  recovery?: Recovery | null;
}): MessageView {
  const attempt = {
    id: 'attempt-1',
    status,
    error,
    responseId: 'msg-assistant',
    createdAt: 1000,
    finishedAt: ['completed', 'failed', 'cancelled', 'interrupted'].includes(status) ? 2000 : null,
    execution: {
      provider: 'peer',
      placement: 'peer-whole-request',
      peerId: 'peer:' + 'a'.repeat(24),
      ...(phase ? { generationPhase: phase } : {}),
    },
  };
  const thread = {
    id: 'thread-1',
    model: { id: 'qwen-flash', name: 'Qwen Flash', identity: 'sha256:' + 'a'.repeat(64) },
    messages: [
      { id: 'msg-user', role: 'user', content: 'Write code' },
      { id: 'msg-assistant', role: 'assistant', attemptId: 'attempt-1', content, status },
    ],
    attempts: [attempt],
  };
  const transcript = createTranscript();
  const rows = transcript.update(thread, {
    usable,
    recovery,
    busy: !['completed', 'failed', 'cancelled', 'interrupted'].includes(status),
    state: { participantId: 'local-user', models: [thread.model], network: { consumer: { peers: [] } } },
  });
  return rows[1] as MessageView;
}

describe('Poolday observed generation phase', () => {
  it('shows Preparing -> Thinking -> Writing only when observed', () => {
    const preparing = projectAssistant({ status: 'executing', phase: 'preparing' });
    let handle!: ReturnType<typeof createMessage>;
    const { container } = render((scope) => {
      handle = createMessage(scope, { message: preparing, actions });
      return handle.element;
    });
    expect(screen.getByRole('button', { name: /Preparing/ })).toBeTruthy();
    expect(container.querySelector('[data-generation-phase="preparing"]')).toBeTruthy();
    expect(container.querySelector('.pool-dot-phase-preparing')).toBeNull();

    const trigger = screen.getByRole('button', { name: /Preparing/ });
    const wrapper = trigger.parentElement;
    trigger.focus();
    const thinking = projectAssistant({ status: 'executing', phase: 'thinking' });
    handle.update({ message: thinking, actions });
    expect(screen.getByRole('button', { name: /Thinking/ })).toBe(trigger);
    expect(trigger.parentElement).toBe(wrapper);
    expect(document.activeElement).toBe(trigger);
    expect(container.querySelector('[data-generation-phase="thinking"]')).toBeTruthy();
    expect(container.querySelector('.pool-dot-phase-thinking')).toBeNull();

    const writing = projectAssistant({ status: 'executing', phase: 'writing', content: 'const x = 1;' });
    handle.update({ message: writing, actions });
    expect(screen.getByRole('button', { name: /Writing/ })).toBeTruthy();
    expect(container.querySelector('[data-generation-phase="writing"]')).toBeTruthy();
    expect(container.querySelector('.pool-dot-phase-writing')).toBeNull();
  });

  it('reports generic progress when a peer lacks phase support and never infers thinking from quiet stream or tags', () => {
    const quiet = projectAssistant({ status: 'executing', phase: null, content: '' });
    let handle!: ReturnType<typeof createMessage>;
    const { container } = render((scope) => {
      handle = createMessage(scope, { message: quiet, actions });
      return handle.element;
    });
    expect(screen.getByRole('button', { name: /Generating/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thinking/ })).toBeNull();
    expect(container.querySelector('[data-generation-phase]')).toBeNull();
    expect(container.querySelector('.pool-dot-phase-thinking')).toBeNull();

    const tagged = projectAssistant({ status: 'executing', phase: null, content: '<think>not parsed in UI</think>' });
    handle.update({ message: tagged, actions });
    expect(screen.getByRole('button', { name: /Generating/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thinking/ })).toBeNull();
    expect(container.querySelector('[data-generation-phase]')).toBeNull();
  });

  it.each([
    ['completion', { status: 'completed', phase: 'writing' as const, content: 'Done' }],
    ['timeout', { status: 'failed', phase: 'thinking' as const, error: 'Timed out waiting for remote host slot response' }],
    ['disconnect', { status: 'interrupted', phase: 'thinking' as const, error: 'Execution peer disconnected' }],
    ['cancel', { status: 'cancelled', phase: 'thinking' as const }],
    ['cancelling', { status: 'cancelling', phase: 'thinking' as const }],
  ])('stops phase animation on %s', (_label, input) => {
    const message = projectAssistant(input);
    const { container } = render((scope) => createMessage(scope, { message, actions }).element);
    expect(container.querySelector('[data-tool-status]')).toBeNull();
    expect(container.querySelector('[data-generation-phase]')).toBeNull();
    expect(container.querySelector('.pool-dot-pulse')).toBeNull();
  });
});

describe('Poolday failed turn recovery', () => {
  const lost = { status: 'failed', content: 'Half an answer', error: 'Contributor disconnected' };
  const stopped = 'System · Interrupted. The reply stopped before it finished, so any text above is unverified. Nothing was resent.';

  it('offers Retry, and says so, only while Retry can run', () => {
    const message = projectAssistant(lost);
    const { container } = render((scope) => createMessage(scope, { message, actions }).element);
    expect(container.querySelector('[data-system-status]')?.textContent).toBe(`${stopped} Retry to ask again.`);
    expect(container.querySelector('[data-retry-attempt]')).not.toBeNull();
    expect(container.querySelector('[data-recovery-note]')).toBeNull();
    expect(container.querySelector('[data-review-shared-model]')).toBeNull();
  });

  it('replaces a Retry that cannot run with the reason and the one way on', () => {
    const reviewSharedModel = vi.fn();
    const message = projectAssistant({ ...lost, usable: false, recovery: {
      note: 'No eligible computer found for Qwen Flash.',
      action: { kind: 'review-shared', label: 'Review Qwen Small instead', pending: false },
    } });
    const { container } = render((scope) => createMessage(scope, { message, actions: { ...actions, reviewSharedModel } }).element);
    // The note never tells the person to press a button that is not there.
    expect(container.querySelector('[data-system-status]')?.textContent).toBe(stopped);
    expect(container.querySelector('[data-recovery-note]')?.textContent).toBe('No eligible computer found for Qwen Flash.');
    expect(container.querySelector('[data-retry-attempt]')).toBeNull();
    const way = screen.getByRole('button', { name: 'Review Qwen Small instead' });
    way.click();
    expect(reviewSharedModel).toHaveBeenCalledTimes(1);
    expect(actions.retryAttempt).not.toHaveBeenCalled();
  });

  it('states the reason alone when nothing can be done yet', () => {
    const message = projectAssistant({ ...lost, usable: false, recovery: { note: 'Finding computers…', action: null } });
    const { container } = render((scope) => createMessage(scope, { message, actions }).element);
    expect(container.querySelector('[data-recovery-note]')?.textContent).toBe('Finding computers…');
    expect(container.querySelector('[data-retry-attempt]')).toBeNull();
    expect(container.querySelector('[data-review-shared-model], [data-retry-connection], [data-download-local], [data-review-network-execution]')).toBeNull();
  });
});
