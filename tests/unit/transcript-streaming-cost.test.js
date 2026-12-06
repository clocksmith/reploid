import { describe, expect, it } from 'vitest';
import { createTranscript } from '../../apps/poolday/host/decisions/transcript.js';

function buildThreadWithSpies(totalMessages, onUnchangedContentRead) {
  const messages = [];
  const attempts = [];
  for (let i = 0; i < totalMessages - 1; i++) {
    const isUser = i % 2 === 0;
    const msg = {
      id: `msg-${i}`,
      role: isUser ? 'user' : 'assistant',
      ...(isUser ? {} : { attemptId: `att-${i}` }),
    };
    const raw = isUser ? `Question ${i}` : `Completed answer ${i}`;
    Object.defineProperty(msg, 'content', {
      enumerable: true,
      get() {
        onUnchangedContentRead(msg.id);
        return raw;
      },
    });
    messages.push(msg);
    if (!isUser) {
      attempts.push({
        id: `att-${i}`,
        responseId: msg.id,
        status: 'completed',
        createdAt: 100 + i,
        finishedAt: 110 + i,
      });
    }
  }
  const activeAttempt = {
    id: 'att-streaming',
    responseId: 'msg-streaming',
    status: 'executing',
    createdAt: 1000,
    finishedAt: null,
  };
  const streamingMsg = {
    id: 'msg-streaming',
    role: 'assistant',
    attemptId: activeAttempt.id,
    content: 'Initial delta',
  };
  messages.push(streamingMsg);
  attempts.push(activeAttempt);
  return {
    id: `thread-${totalMessages}`,
    closed: false,
    messages,
    attempts,
    grants: [],
  };
}

describe('transcript streaming projection fast path', () => {
  it.each([24, 256])('reads zero unchanged message.content properties and rebuilds only the active tail at %i messages', (count) => {
    let unchangedReads = 0;
    const projected = [];
    const transcript = createTranscript({ onProject: id => projected.push(id) });
    const thread = buildThreadWithSpies(count, () => { unchangedReads += 1; });
    const state = { participantId: 'local', threads: [thread], activeThread: thread };

    transcript.update(thread, { usable: true, busy: true, state });
    projected.length = 0;
    unchangedReads = 0;

    // Immutable array copy sharing unchanged prefix message/attempt objects (durable workspace snapshot style).
    const nextTailMsg = { ...thread.messages.at(-1), content: 'Initial delta + chunk 1' };
    const nextThread = {
      ...thread,
      messages: [...thread.messages.slice(0, -1), nextTailMsg],
      attempts: [...thread.attempts.slice(0, -1), { ...thread.attempts.at(-1) }],
    };
    const rowsImmutable = transcript.update(nextThread, { usable: true, busy: true, state });
    expect(projected).toEqual(['msg-streaming']);
    expect(unchangedReads).toBe(0);

    // In-place tail delta update.
    nextTailMsg.content = 'Initial delta + chunk 1 + chunk 2';
    projected.length = 0;
    unchangedReads = 0;
    const rowsInPlace = transcript.update(nextThread, { usable: true, busy: true, state });
    expect(projected).toEqual(['msg-streaming']);
    expect(unchangedReads).toBe(0);

    const freshRows = createTranscript().update(nextThread, { usable: true, busy: true, state });
    expect(rowsInPlace).toEqual(freshRows);
    expect(rowsImmutable.at(-1)?.content).toBe('Initial delta + chunk 1');
  });
});
