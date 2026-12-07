/** Client-side complete-call tool execution layered cleanly over pre-authorized failover. */
import { executeWithPreauthorizedFailover } from '../chat/preauthorized-failover.js';

const assert = (ok, message) => {
  if (!ok) throw new Error(`Complete tool loop: ${message}`);
};

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const stableJson = value => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isPlainObject(value)) {
    const entries = Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
};

function extractCandidatePayload(raw) {
  if (raw.includes('<tool_call>')) {
    const match = raw.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/);
    return match ? match[1].trim() : null;
  }
  if (raw.includes('```')) {
    const match = raw.match(/```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```/);
    return match ? match[1].trim() : null;
  }
  if (raw.startsWith('{') && raw.endsWith('}')) return raw;
  return null;
}

/**
 * Parse a complete tool call `{ name, arguments }` only when framing and JSON are complete.
 * Rejects truncated/partial streams, non-object arguments, and unlisted tools.
 */
export function extractCompleteToolCall(text, allowedTools = null) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return null;
  const payload = extractCandidatePayload(raw);
  if (!payload) return null;

  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
  if (!name || !isPlainObject(parsed.arguments)) return null;

  if (allowedTools !== null) {
    const allowed = allowedTools instanceof Set ? allowedTools : new Set(allowedTools);
    if (!allowed.has(name)) return null;
  }

  return Object.freeze({ name, arguments: parsed.arguments });
}

export async function runToolAssistedTurn({
  plan,
  messages,
  tools,
  executeOnPeer,
  onDelta = () => {},
  onFailover = () => {},
  onToolExecution = () => {},
  maxToolRounds = 2,
  now,
  signal,
} = {}) {
  assert(Array.isArray(messages), 'messages array is required');
  assert(isPlainObject(tools), 'tools map is required');
  assert(Number.isSafeInteger(maxToolRounds) && maxToolRounds >= 0 && maxToolRounds <= 8,
    'maxToolRounds must be an integer between 0 and 8');

  const allowedTools = Object.keys(tools);
  const history = messages.map(item => ({ ...item }));
  const turns = [];
  const toolCalls = [];
  const executed = new Map();
  const failovers = [];
  let totalCharge = 0;
  let chargeCount = 0;

  for (let round = 0; round <= maxToolRounds; round++) {
    signal?.throwIfAborted?.();
    const turn = await executeWithPreauthorizedFailover({
      plan,
      messages: history,
      executeOnPeer,
      onDelta,
      onFailover,
      ...(now ? { now } : {}),
      signal,
    });
    turns.push(turn);
    totalCharge += turn.totalCharge;
    chargeCount += turn.chargeCount;
    failovers.push(...turn.failovers);

    const call = extractCompleteToolCall(turn.text, allowedTools);
    if (!call) {
      return Object.freeze({
        finalText: turn.text,
        toolCalls: Object.freeze(toolCalls),
        turns: Object.freeze(turns),
        totalCharge,
        chargeCount,
        failovers: Object.freeze(failovers),
      });
    }
    if (round === maxToolRounds) {
      throw new Error(`Complete tool loop: exceeded maxToolRounds (${maxToolRounds})`);
    }

    const handler = tools[call.name];
    assert(typeof handler === 'function', `tool handler for ${call.name} is missing`);
    const idempotencyKey = `${round}:${call.name}:${stableJson(call.arguments)}`;
    let execution = executed.get(idempotencyKey);
    if (!execution) {
      const value = await handler(call.arguments, { round, signal });
      execution = Object.freeze({
        round,
        name: call.name,
        arguments: call.arguments,
        result: value,
        executionCount: 1,
      });
      executed.set(idempotencyKey, execution);
      onToolExecution(execution);
    }
    toolCalls.push(execution);

    history.push(
      { role: 'assistant', content: turn.text },
      { role: 'tool', name: call.name, content: typeof execution.result === 'string' ? execution.result : JSON.stringify(execution.result) }
    );
  }

  throw new Error('Complete tool loop: unreachable terminal state');
}
