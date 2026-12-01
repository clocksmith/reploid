import { expect, it } from 'vitest';
import { compileConstraint } from '../../shared/infrastructure/output-constraint.js';
import { QWEN_TOOL_FORMAT as format } from '../../shared/infrastructure/qwen-tool-format.js';
import { parseToolCallOutput, renderToolConversation } from '../../shared/infrastructure/tool-call-format.js';
import { acceptToolResult, toolConstraintSpec } from '../../shared/infrastructure/tool-call-constraint.js';
import { readToolOutput } from '../../server/text-requester.js';

const properties = { path: { type: 'string' }, overwrite: { type: 'boolean' }, content: { type: 'string', maxLength: 16 },
  meta: { type: 'array', items: { type: 'integer' } } };
const tool = { name: 'write', parameters: { type: 'object', properties, required: ['path', 'content'] } };
const args = { path: 'a.txt', content: ' \u{1F98A}\n<partial\n ' };
const settings = { toolChoice: 'auto', tools: [tool] };
const render = values => renderToolConversation([{ role: 'assistant', content: '', toolCalls: [{ name: 'write', arguments: values }] }],
  settings, format)[1].content;
const raw = (key, value) => '<parameter=' + key + '>\n' + value + '\n</parameter>\n';
const call = params => '<tool_call>\n<function=write>\n' + params + '</function>\n</tool_call>';
const accept = (grammar, text) => {
  const state = grammar.advance(grammar.start(), text);
  return state !== null && grammar.isAccepting(state);
};
const grammar = compileConstraint(toolConstraintSpec(settings, format));

it('preserves raw string contents and typed arguments in native Qwen syntax', () => {
  for (const values of [args, { ...args, meta: [1, 2] }, { path: 'x', overwrite: false, content: ' "true" \n' },
    { path: '', content: '\u{1F98A}'.repeat(16) }, { path: 'x', content: 'ends\n' }]) {
    const wire = render(values);
    expect(accept(grammar, wire)).toBe(true);
    expect(parseToolCallOutput(wire, settings, format)).toEqual({ text: '', complete: true, error: null,
      toolCalls: [{ name: 'write', arguments: values }] });
  }
  expect(render(args)).toBe(call(raw('path', args.path) + raw('content', args.content)));
  expect(() => render({ path: 'x', content: 'raw\n</parameter>\nmarkup' })).toThrow();
  expect(accept(grammar, render({ path: '', content: '\u{1F98A}'.repeat(17) }))).toBe(false);
});

it('checks required, duplicate and out-of-order arguments before execution or settlement', () => {
  const malformed = [call(raw('content', 'ok')), call(raw('content', 'ok') + raw('path', 'x')),
    call(raw('path', 'x') + raw('path', 'x') + raw('content', 'ok')), call(raw('unknown', 'z')),
    call(raw('path', 'x') + raw('content', 'ok') + raw('meta', '["3"]')), render(args) + render(args), render(args) + ' suffix'];
  for (const text of malformed) {
    expect(accept(grammar, text)).toBe(false);
    const parsed = parseToolCallOutput(text, settings, format);
    expect(parsed.toolCalls).toEqual([]);
    expect(parsed.error).toBeTruthy();
    expect(acceptToolResult({ content: text, completion: { stopReason: 'max_tokens' } }, settings, format)).toBe(false);
  }
});
it('never executes a partial call, or a call following commentary in auto mode', () => {
  const wire = render(args);
  for (let n = 0; n < wire.length; n++) {
    const part = wire.slice(0, n);
    expect(parseToolCallOutput(part, settings, format).toolCalls).toEqual([]);
    expect(readToolOutput(part, settings, 'length', 'fixture', format).toolCalls).toEqual([]);
  }
  for (const prefix of ['I will write it.\n', '<think>analysis</think>\n']) {
    expect(readToolOutput(prefix + wire, settings, 'stop', 'fixture', format)).toEqual({
      text: prefix + wire, finishReason: 'stop', toolCalls: [] });
  }
});
it('refuses a schema with ambiguous Qwen wire values', () => {
  const bad = { name: 'choose', parameters: { type: 'object', properties: { choice: { enum: ['true', true] } } } };
  expect(() => compileConstraint(toolConstraintSpec({ tools: [bad] }, format))).toThrow(/unambiguously/);
});
