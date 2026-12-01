// Native Qwen function calls use raw strings and JSON for every other argument.
// Framing newlines are outside the value; spaces, tabs and newlines inside it survive a round trip.
export const QWEN_TOOL_FORMAT = 'reploid.tool-call/qwen-xml-v1';
export const PARAMETER_END = '\n</parameter>';
export const validParameterName = name => typeof name === 'string' && name.length > 0 && !/[<>\r\n]/.test(name);
export const wireValue = value => typeof value === 'string' ? value : JSON.stringify(value);

export function qwenToolsBlock(lines) {
  return ['# Tools', '', 'You have access to the following functions:', '', '<tools>', ...lines, '</tools>', '',
    'If you choose to call a function ONLY reply in the following format with NO suffix:', '',
    '<tool_call>', '<function=example_function_name>', '<parameter=example_parameter_1>', 'value_1', '</parameter>',
    '<parameter=example_parameter_2>', 'This is the value for the second parameter', 'that can span', 'multiple lines',
    '</parameter>', '</function>', '</tool_call>', '', '<IMPORTANT>', 'Reminder:',
    '- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags',
    '- Required parameters MUST be specified',
    '- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after',
    '- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls',
    '</IMPORTANT>'].join('\n');
}

export function renderQwenCall(call, json) {
  const lines = ['<tool_call>', '<function=' + call.name + '>'];
  for (const [key, value] of Object.entries(call.arguments)) {
    const text = typeof value === 'string' ? value : json(value);
    if (!validParameterName(key) || text.includes(PARAMETER_END)) throw new Error('Argument cannot be represented in Qwen tool-call syntax');
    lines.push('<parameter=' + key + '>', text, '</parameter>');
  }
  return [...lines, '</function>', '</tool_call>'].join('\n');
}

function parseArgument(text, schema) {
  const choices = Object.hasOwn(schema, 'const') ? [schema.const] : schema.enum;
  if (choices) {
    const matching = choices.filter(value => wireValue(value) === text);
    if (matching.length !== 1) throw Error('Parameter does not uniquely identify an allowed value');
    return matching[0];
  }
  return schema.type === 'string' ? text : JSON.parse(text);
}

// Always check the actual emitted bytes. The provider mask is not evidence that a
// remote answer followed it. In particular, JSON.parse would erase duplicate keys.
export function parseQwenOutput(content, tools, choice, validate, compile) {
  const text = content.trim(), failed = error => ({ text: '', toolCalls: [], complete: true, error });
  if (choice === 'auto' && !text.startsWith('<tool_call>')) return { text, toolCalls: [], complete: true, error: null };
  const grammar = compile({ kind: 'tool-call', format: QWEN_TOOL_FORMAT, tools, toolChoice: choice });
  const state = grammar.advance(grammar.start(), content);
  if (!state) return failed('Invalid Qwen function or parameter syntax');
  if (!grammar.isAccepting(state)) return { text: '', toolCalls: [], complete: false, error: null };
  const head = /^<tool_call>\s*<function=([a-zA-Z0-9_-]+)>\n/.exec(text);
  const tool = tools.find(entry => entry.name === head[1]), args = Object.create(null);
  let at = head[0].length;
  while (text.startsWith('<parameter=', at)) {
    const start = at + '<parameter='.length, end = text.indexOf('>\n', start);
    const key = text.slice(start, end), close = text.indexOf(PARAMETER_END, end + 2);
    try { args[key] = parseArgument(text.slice(end + 2, close), tool.parameters.properties[key]); }
    catch { return failed('Invalid value for Qwen parameter ' + key); }
    at = close + PARAMETER_END.length + 1;
  }
  const check = validate(tool.parameters, args);
  if (!check.valid) return failed(check.error);
  return { text: '', toolCalls: [{ name: tool.name, arguments: { ...args } }], complete: true, error: null };
}
