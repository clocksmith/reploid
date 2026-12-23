/**
 * How a Poolday conversation carries a tool turn to its model.
 *
 * The workspace asks the model first when a request's route can carry a tool turn, and this module says which
 * routes can and how. Native tool schemas (generation settings with `tools`, enforced by a token mask) exist only
 * where a provider advertises them for a model whose catalog entry declares `toolCallFormat`; no conversation
 * model declares it and the browser requester sends no settings, so they are not assumed. Conversations use the
 * text transport instead: the same Qwen/Hermes rendering the native provider path applies
 * (shared/infrastructure/tool-call-format.js), written into ordinary messages, so it travels on every route that
 * accepts plain text. Without the mask a model may answer without calling; the workspace then lets the person's
 * own Search request stand as the call.
 */
import { parseToolCallOutput, renderToolConversation } from '../../../shared/infrastructure/tool-call-format.js';

export const TEXT_TOOL_TRANSPORT = 'text';

/** The transport this request's route carries, or null. Split and private-computer answers bind one generation to
 * each attempt identity (signed route attempts, quotes and reservations), so they carry no separate tool turn. */
export function toolTransportFor(request) {
  return request?.model?.partition || request?.model?.fleet ? null : TEXT_TOOL_TRANSPORT;
}

const forced = choice => choice === 'required' || (choice !== null && typeof choice === 'object');
const instruction = choice => `${typeof choice === 'object' ? `Call ${choice.name}` : 'Call a function'} now for the latest message. Reply with the tool call only.`;

/**
 * A request that offers tools or carries tool messages, rendered for a text-only route, or null for an ordinary
 * request. `request` is what the execution port receives: plain `{ role, content }` messages and no tool fields.
 * `read(content)` returns what the workspace reads from that turn's output: the calls of a turn that offered tools,
 * and nothing for an answer turn, whose text stays exactly as streamed. `unusableToolCall` says the turn tried to
 * call a tool but wrote the call in a form that cannot be read.
 */
export function renderToolTurn(request) {
  const tools = request.tools ?? [], choice = request.toolChoice ?? 'none';
  const offered = tools.length > 0 && choice !== 'none';
  if (!offered && !request.messages.some(message => message.role === 'tool' || message.toolCalls !== undefined)) return null;
  const settings = { tools, toolChoice: choice };
  const messages = renderToolConversation(request.messages.map(({ role, content, toolCalls }) => ({ role, content,
    ...(toolCalls ? { toolCalls: toolCalls.map(call => ({ name: call.name, arguments: call.args })) } : {}) })), settings);
  if (offered && forced(choice)) messages[0] = { role: 'system', content: `${messages[0].content}\n\n${instruction(choice)}` };
  const { tools: _tools, toolChoice: _choice, ...plain } = request;
  return { request: { ...plain, messages },
    read(content) {
      if (!offered) return {};
      const parsed = parseToolCallOutput(content, settings);
      return { content: parsed.text, toolCalls: parsed.toolCalls.map(call => ({ name: call.name, args: call.arguments })),
        ...(!parsed.toolCalls.length && (parsed.error !== null || !parsed.complete) ? { unusableToolCall: true } : {}) };
    } };
}
