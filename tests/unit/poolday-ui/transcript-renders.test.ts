// @vitest-environment happy-dom
// A streaming answer updates only its own message row: unchanged messages are neither rebuilt nor updated,
// so the cost of a streaming delta stays constant regardless of how many threads exist.
import { act, cleanup, render, screen, waitFor, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const renders = vi.hoisted(() => ({
  created: new Map<string, number>(),
  updated: new Map<string, number>(),
}));

vi.mock('@reploid/poolday-ui', async (load) => {
  const actual = await load<typeof import('@reploid/poolday-ui')>();
  return {
    ...actual,
    createMessageRow: (initialProps: Parameters<typeof actual.createMessageRow>[0]) => {
      const id = String(initialProps.data?.['data-message-id'] ?? '');
      renders.created.set(id, (renders.created.get(id) ?? 0) + 1);
      const handle = actual.createMessageRow(initialProps);
      return {
        element: handle.element,
        update(next: Parameters<typeof handle.update>[0]) {
          const nextId = String(next.data?.['data-message-id'] ?? '');
          renders.updated.set(nextId, (renders.updated.get(nextId) ?? 0) + 1);
          handle.update(next);
        },
      };
    },
  };
});

const { createDemoChat } = await import('../../fixtures/poolday-design/demoChat');
const { createConversation } = await import('../../../apps/poolday-ui/src/features/chat/infrastructure/conversation');
const { ChatWorkspace } = await import('../../../apps/poolday-ui/src/features/chat/presentation/ChatWorkspace');
const { openConversation } = await import('../../../apps/poolday-ui/src/features/chat/presentation/conversationContext');

beforeEach(() => localStorage.clear());
afterEach(cleanup);

async function streamingRenders(threads: number) {
  // The answer stays running for the whole test, and grows by five deltas.
  const demo = createDemoChat({ answerDelayMs: 600000, threads });
  render((scope) => {
    const port = openConversation(scope, () => createConversation({ host: { chat: demo.chat } }));
    return ChatWorkspace({ port }, scope);
  });
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Tell me about tides{Enter}');
  const log = screen.getByRole('log', { name: 'Messages' });
  await waitFor(() => expect(log.querySelectorAll('article')).toHaveLength(2));
  const threadId = demo.chat.getState().selectedId as string;
  const [questionEl, answerEl] = [...log.querySelectorAll('article')];
  const question = questionEl!.getAttribute('data-message-id') as string;
  const answer = answerEl!.getAttribute('data-message-id') as string;
  renders.created.clear();
  renders.updated.clear();
  for (let step = 0; step < 5; step++) await act(() => demo.chat.stream(threadId, ` part ${step}`));
  await waitFor(() => expect(within(log).getByText(/part 4/)).toBeTruthy());
  const articlesAfter = [...log.querySelectorAll('article')];
  expect(articlesAfter[0]).toBe(questionEl);
  expect(articlesAfter[1]).toBe(answerEl);
  const result = {
    questionCreated: renders.created.get(question) ?? 0,
    questionUpdated: renders.updated.get(question) ?? 0,
    answerCreated: renders.created.get(answer) ?? 0,
    answerUpdated: renders.updated.get(answer) ?? 0,
  };
  cleanup();
  return result;
}

describe('transcript rendering', () => {
  it('updates only the streaming answer without rebuilding unchanged messages, the same with 2 or 30 threads', async () => {
    const few = await streamingRenders(2);
    const many = await streamingRenders(30);
    expect(few.questionCreated).toBe(0);
    expect(few.questionUpdated).toBe(0);
    expect(few.answerCreated).toBe(0);
    expect(few.answerUpdated).toBeGreaterThan(0);
    expect(few.answerUpdated).toBeLessThanOrEqual(5);
    expect(many).toEqual(few);
  });
});
