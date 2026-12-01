// Qwen's outer parameter list is tag-delimited; structured parameter values use
// the same JSON schema acceptor as Hermes. Build only the states a request visits.
import { PARAMETER_END, wireValue, validParameterName } from './qwen-tool-format.js';

export function validateQwenParameters(properties) {
  for (const { name, node } of properties) {
    if (!validParameterName(name)) throw Error('Invalid Qwen parameter name');
    if (node.values) {
      const texts = node.values.map(wireValue);
      if (new Set(texts).size !== texts.length || texts.some(text => text.includes(PARAMETER_END))) {
        throw Error('Enum cannot be represented unambiguously in a Qwen parameter');
      }
    }
  }
}

export function qwenCallBody(tools, { afterTag, literal, alternatives, enterJson, enterRaw, end }) {
  const parameterEnd = '\n</parameter>\n';
  function parameters(node, from, next) {
    node.xmlWindows ??= [];
    if (!node.xmlWindows[from]) {
      const names = [], options = [];
      for (let i = from; i < node.props.length; i++) {
        const property = node.props[i];
        names.push('<parameter=' + property.name + '>\n');
        options.push(i);
        if (property.required) break;
      }
      if (!node.props.slice(from).some(property => property.required)) names.push('</function>\n');
      node.xmlWindows[from] = alternatives(names, (choice, tail) => {
        if (choice === options.length) return tail;
        const i = options[choice], field = node.props[i].node, rest = parameters(node, i + 1, tail);
        if (field.values) {
          field.xmlEnum ??= alternatives(field.values.map(value => wireValue(value) + parameterEnd), (_, after) => after);
          return field.xmlEnum(rest);
        }
        if (field.type === 'string') return enterRaw(field, literal('\n', rest));
        return enterJson(field, literal(parameterEnd, rest));
      });
    }
    return node.xmlWindows[from](next);
  }
  const names = alternatives(tools.map(tool => '<function=' + tool.name + '>\n'),
    (index, tail) => parameters(tools[index].node, 0, tail));
  return afterTag(names(end));
}

// A partial terminator is held back until it either completes or becomes part
// of the string. This preserves embedded newlines and counts astral characters once.
export function qwenStringStep(state, code, make) {
  const { n, a, b, next } = state;
  const prefix = b % 32, high = b >= 32;
  if (code === PARAMETER_END.charCodeAt(prefix)) {
    if (prefix + 1 === PARAMETER_END.length) return next;
    return make(n, a, (high ? 32 : 0) + prefix + 1, next);
  }
  const pendingNewline = code === 10 ? 1 : 0;
  const isHigh = code >= 0xd800 && code <= 0xdbff;
  const isLow = code >= 0xdc00 && code <= 0xdfff;
  let count = a;
  if (n.maxLength !== null) {
    count += prefix + 1 - pendingNewline;
    if (prefix === 0 && high && isLow) count--;
    if (count > n.maxLength) return null;
  }
  return make(n, count, pendingNewline + (n.maxLength !== null && isHigh ? 32 : 0), next);
}
