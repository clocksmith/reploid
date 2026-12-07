import { describe, expect, it, vi } from 'vitest';
import {
  PREAUTHORIZED_FALLBACK_SCHEMA,
  createPreauthorizedFallbackPlan,
  executeWithPreauthorizedFailover,
} from '../../packages/reploid/src/chat/preauthorized-failover.js';
import {
  extractCompleteToolCall,
  runToolAssistedTurn,
} from '../../packages/reploid/src/agent/complete-tool-loop.js';

const MODEL_IDENTITY = 'sha256:' + 'a'.repeat(64);

describe('Pre-authorized failover and complete-call tool execution', () => {
  it('validates explicit pre-authorized fallback plans', () => {
    const plan = createPreauthorizedFallbackPlan({
      peers: ['peer-suby', 'peer-miles'],
      maxCredits: 32,
      modelIdentity: MODEL_IDENTITY,
    });
    expect(plan.schema).toBe(PREAUTHORIZED_FALLBACK_SCHEMA);
    expect(plan.peers).toEqual(['peer-suby', 'peer-miles']);
    expect(plan.scope).toBe('owned-fleet');
    expect(() => createPreauthorizedFallbackPlan({ peers: [], maxCredits: 32, modelIdentity: MODEL_IDENTITY })).toThrow();
    expect(() => createPreauthorizedFallbackPlan({ peers: ['a', 'a'], maxCredits: 32, modelIdentity: MODEL_IDENTITY })).toThrow();
  });

  it('fails over silently within the approved peer list without duplicating prefix text or double charging', async () => {
    const plan = createPreauthorizedFallbackPlan({
      peers: ['peer-suby', 'peer-miles'],
      maxCredits: 32,
      modelIdentity: MODEL_IDENTITY,
    });
    let tick = 100;
    const now = () => {
      tick += 25;
      return tick;
    };
    const deltas = [];
    const failovers = [];
    const seenPeers = [];

    const result = await executeWithPreauthorizedFailover({
      plan,
      messages: [{ role: 'user', content: 'What is the capital of Japan?' }],
      now,
      onDelta: chunk => deltas.push(chunk),
      onFailover: event => failovers.push(event),
      executeOnPeer: async ({ peerId, prefix, continuation, onDelta }) => {
        seenPeers.push({ peerId, prefix, continuation });
        if (peerId === 'peer-suby') {
          onDelta('Tokyo is ');
          throw new Error('Peer 1 disconnected mid-stream');
        }
        // Fallback peer echoes the prefix in chunks before emitting novel suffix text.
        expect(continuation).toBe(true);
        expect(prefix).toBe('Tokyo is ');
        onDelta('Tokyo');
        onDelta(' is ');
        onDelta('the capital of Japan.');
        return { text: 'Tokyo is the capital of Japan.', charge: 9 };
      },
    });

    expect(seenPeers).toEqual([
      { peerId: 'peer-suby', prefix: '', continuation: false },
      { peerId: 'peer-miles', prefix: 'Tokyo is ', continuation: true },
    ]);
    expect(deltas.join('')).toBe('Tokyo is the capital of Japan.');
    expect(result.text).toBe('Tokyo is the capital of Japan.');
    expect(result.completedByPeerId).toBe('peer-miles');
    expect(result.totalCharge).toBe(9);
    expect(result.chargeCount).toBe(1);
    expect(result.replacementPrefillMs).toBe(25);
    expect(failovers).toHaveLength(1);
    expect(failovers[0]).toMatchObject({ fromPeerId: 'peer-suby', toPeerId: 'peer-miles', prefixLength: 9 });
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[0]).toMatchObject({ peerId: 'peer-suby', status: 'failed', charge: 0 });
    expect(result.attempts[1]).toMatchObject({ peerId: 'peer-miles', status: 'completed', charge: 9 });
  });

  it('appends direct suffix continuation without stripping mismatched prefix tokens and fails closed when list is exhausted', async () => {
    const plan = createPreauthorizedFallbackPlan({
      peers: ['peer-1', 'peer-2'],
      maxCredits: 16,
      modelIdentity: MODEL_IDENTITY,
    });
    const deltas = [];
    const ok = await executeWithPreauthorizedFailover({
      plan,
      messages: [{ role: 'user', content: 'Hi' }],
      onDelta: chunk => deltas.push(chunk),
      executeOnPeer: async ({ peerId, onDelta }) => {
        if (peerId === 'peer-1') {
          onDelta('Answer: ');
          throw new Error('reset');
        }
        onDelta('42.');
        return { text: '42.', charge: 2 };
      },
    });
    expect(ok.text).toBe('Answer: 42.');
    expect(deltas.join('')).toBe('Answer: 42.');

    await expect(executeWithPreauthorizedFailover({
      plan,
      messages: [{ role: 'user', content: 'Hi' }],
      executeOnPeer: async () => {
        throw new Error('offline');
      },
    })).rejects.toMatchObject({
      message: expect.stringContaining('All pre-authorized peers failed'),
      chargeCount: 0,
      totalCharge: 0,
    });
  });

  it('rejects partial/unclosed tool calls and accepts only complete valid JSON calls', () => {
    expect(extractCompleteToolCall('{"name":"lookup","arguments":{"id":', ['lookup'])).toBeNull();
    expect(extractCompleteToolCall('<tool_call>{"name":"lookup","arguments":{"id":"a"}}', ['lookup'])).toBeNull();
    expect(extractCompleteToolCall('```json\n{"name":"lookup","arguments":{"id":"a"}}', ['lookup'])).toBeNull();
    expect(extractCompleteToolCall('{"name":"lookup","arguments":"bad"}', ['lookup'])).toBeNull();
    expect(extractCompleteToolCall('{"name":"other","arguments":{"id":"a"}}', ['lookup'])).toBeNull();

    expect(extractCompleteToolCall('{"name":"lookup","arguments":{"id":"a"}}', ['lookup'])).toEqual({
      name: 'lookup',
      arguments: { id: 'a' },
    });
    expect(extractCompleteToolCall('<tool_call>\n{"name":"lookup","arguments":{"id":"b"}}\n</tool_call>', ['lookup'])).toEqual({
      name: 'lookup',
      arguments: { id: 'b' },
    });
    expect(extractCompleteToolCall('```json\n{"name":"lookup","arguments":{"id":"c"}}\n```', ['lookup'])).toEqual({
      name: 'lookup',
      arguments: { id: 'c' },
    });
  });

  it('executes client-side tools once only after a complete call and survives mid-stream Peer 1 kill', async () => {
    const plan = createPreauthorizedFallbackPlan({
      peers: ['peer-suby', 'peer-miles'],
      maxCredits: 32,
      modelIdentity: MODEL_IDENTITY,
    });
    const lookupTool = vi.fn(async ({ policyId }) => {
      // At the moment the tool executes, the complete valid JSON call must already have finished streaming.
      expect(streamed.join('')).toBe('{"name":"lookup_policy_clause","arguments":{"policyId":"POL-9"}}');
      return { deadline: '2026-12-31', policyId };
    });
    const streamed = [];
    let round1Complete = false;
    let toolCallsDuringRound0Stream = 0;
    let round1PrimaryFailed = false;

    const outcome = await runToolAssistedTurn({
      plan,
      messages: [{ role: 'user', content: 'Look up deadline for POL-9.' }],
      tools: { lookup_policy_clause: lookupTool },
      onDelta: chunk => {
        streamed.push(chunk);
        if (!round1Complete) toolCallsDuringRound0Stream += lookupTool.mock.calls.length;
      },
      onToolExecution: () => {
        round1Complete = true;
      },
      executeOnPeer: async ({ peerId, messages, continuation, onDelta }) => {
        const last = messages[messages.length - 1];
        if (last.role !== 'tool') {
          if (peerId === 'peer-suby' && !round1PrimaryFailed) {
            round1PrimaryFailed = true;
            onDelta('{"name":"lookup_policy_clause","arg');
            throw new Error('suby killed mid-tool-stream');
          }
          expect(peerId).toBe('peer-miles');
          expect(continuation).toBe(true);
          onDelta('uments":{"policyId":"POL-9"}}');
          return { text: '{"name":"lookup_policy_clause","arguments":{"policyId":"POL-9"}}', charge: 12 };
        }
        const parsedTool = JSON.parse(last.content);
        const answer = `Policy ${parsedTool.policyId} deadline is ${parsedTool.deadline}.`;
        onDelta(answer);
        return { text: answer, charge: 10 };
      },
    });

    expect(toolCallsDuringRound0Stream).toBe(0);
    expect(lookupTool).toHaveBeenCalledTimes(1);
    expect(lookupTool).toHaveBeenCalledWith({ policyId: 'POL-9' }, expect.objectContaining({ round: 0 }));
    expect(outcome.finalText).toBe('Policy POL-9 deadline is 2026-12-31.');
    expect(outcome.toolCalls).toHaveLength(1);
    expect(outcome.toolCalls[0]).toMatchObject({
      round: 0,
      name: 'lookup_policy_clause',
      executionCount: 1,
    });
    expect(outcome.failovers).toHaveLength(1);
    expect(outcome.totalCharge).toBe(22);
    expect(outcome.chargeCount).toBe(2);
    expect(outcome.turns).toHaveLength(2);
    expect(outcome.turns[0].completedByPeerId).toBe('peer-miles');
    expect(outcome.turns[0].totalCharge).toBe(12);
    expect(streamed.join('')).toContain('{"name":"lookup_policy_clause","arguments":{"policyId":"POL-9"}}');
  });
});
