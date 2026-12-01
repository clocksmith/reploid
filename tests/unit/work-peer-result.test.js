import { describe, expect, it } from 'vitest';
import { requirePeerAnswerText } from '../../apps/poolday/host/work-peer-result.js';

describe('requester acceptance of a completed peer answer', () => {
  it('does not accept a reasoning-only completion with no visible text at its token limit', () => {
    expect(() => requirePeerAnswerText({ content: '', completion: {
      stopReason: 'max-tokens', generatedTokenCount: 256,
    } }, 16000)).toThrow('The model reached its answer limit before producing visible text.');
  });

  it('distinguishes an empty, malformed, or oversized result', () => {
    expect(() => requirePeerAnswerText({ content: ' ', completion: { stopReason: 'eos' } }, 8)).toThrow('no visible answer');
    expect(() => requirePeerAnswerText({ content: null }, 8)).toThrow('invalid text result');
    expect(() => requirePeerAnswerText({ content: 'an answer too long' }, 8)).toThrow('text size limit');
  });

  it('preserves a bounded visible answer even if it reaches its token limit', () => {
    expect(requirePeerAnswerText({ content: 'text', completion: { stopReason: 'max-tokens' } }, 4)).toBe(true);
  });
});
