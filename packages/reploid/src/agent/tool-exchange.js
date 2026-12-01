/**
 * Tool calls for any host strategy over the shared execution engine:
 *
 *   call → authorize → execute → return result
 *
 * A model turn names a registered tool. The engine (engine.js, tool-dispatch.js) applies the
 * configuration gate and the host's authorization, runs the host's implementation under the
 * attempt's cancellation, and records the events. The result, completed, denied or failed, is
 * returned to the same model as a `tool` message before it answers.
 *
 * Hosts own everything a tool means: what authorizes a call, which backend runs it and how its
 * result reads. Two hosts that register the same definition share the call contract, not a
 * backend. The transport is the host's too: `generate` may carry native schemas where its route
 * negotiated them, or render the conversation as text where it did not.
 */
import { TURN_RETURN } from './lifecycle.js';
import { snapshotJson } from '../config/index.js';

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_CALLS_PER_TURN = 16;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const message = error => error instanceof Error ? error.message : String(error);

/** What a completed tool returns to the model when its definition gives no `render`. */
const defaultRender = value => typeof value === 'string' ? value : JSON.stringify(snapshotJson(value ?? null));

/**
 * The tools one host registered. A definition is
 * `{ name, description?, parameters, authorize(args, request), execute(args, { signal }), render?(value) }`:
 * `parameters` is the JSON Schema of the arguments object, `authorize` must return exactly `true`
 * to allow one call, and `render` writes the completed value as the text the model reads.
 * @param {ReadonlyArray<import('./engine-contracts.js').ToolDefinition>} definitions
 * @returns {import('./engine-contracts.js').ToolRegistry}
 */
export function createToolRegistry(definitions) {
  if (!Array.isArray(definitions)) throw new TypeError('Tool definitions must be a list');
  const tools = new Map();
  for (const definition of definitions) {
    if (!object(definition) || typeof definition.name !== 'string' || !TOOL_NAME.test(definition.name)) throw new TypeError('Invalid tool name');
    if (tools.has(definition.name)) throw new TypeError(`Duplicate tool: ${definition.name}`);
    if (!object(definition.parameters) || typeof definition.authorize !== 'function' || typeof definition.execute !== 'function'
      || (definition.description !== undefined && typeof definition.description !== 'string')
      || (definition.render !== undefined && typeof definition.render !== 'function')) throw new TypeError(`Invalid tool definition: ${definition.name}`);
    tools.set(definition.name, Object.freeze({ name: definition.name, description: definition.description ?? '',
      parameters: snapshotJson(definition.parameters), authorize: definition.authorize, execute: definition.execute,
      render: definition.render ?? defaultRender }));
  }
  const names = Object.freeze([...tools.keys()]);
  // Only registered names pass the configuration gate; a host adds no tool by answering a call.
  const policy = Object.freeze({ tools: Object.freeze({ allowed: names, allowDynamic: false }) });
  return Object.freeze({
    names: () => [...names],
    has: name => tools.has(name),
    get: name => tools.get(name) ?? null,
    /** Declarations a transport offers the model: data only, in registration order. */
    schemas: () => [...tools.values()].map(tool => ({ name: tool.name, description: tool.description, parameters: snapshotJson(tool.parameters) })),
    policy
  });
}

/**
 * One canonical call `{ id, name, args }` from what a provider or a text parser returned
 * (`args`, `arguments` or an OpenAI-style `function`). Throws on anything else.
 * @param {unknown} value @param {string} fallbackId
 */
export function normalizeToolCall(value, fallbackId) {
  if (!object(value) || value.error) throw new TypeError('Invalid tool call');
  const name = value.name ?? value.function?.name;
  let args = value.args !== undefined ? value.args : value.arguments ?? value.function?.arguments ?? {};
  if (typeof args === 'string') args = JSON.parse(args);
  const id = value.id ?? fallbackId;
  if (typeof name !== 'string' || !TOOL_NAME.test(name) || typeof id !== 'string' || !id || !object(args)) throw new TypeError('Invalid tool call');
  return { id, name, args: snapshotJson(args) };
}

/**
 * call → authorize → execute → return result, once. The outcome is always a result for the
 * model: a refusal or a failure is returned as text, never raised, so the caller decides whether
 * the model may continue. Cancellation alone throws.
 * @param {ReturnType<typeof import('./engine.js').createExecutionEngine>} engine
 * @param {import('./engine-contracts.js').ToolRegistry} registry
 * @param {import('./engine-contracts.js').ToolCall} call
 * @param {{instanceId?: string, retry?: {maxRetries: number, delayMs: number}}} [options]
 * @returns {Promise<import('./engine-contracts.js').ToolExchange>}
 */
export async function exchangeTool(engine, registry, call, { instanceId, retry } = {}) {
  const tool = registry.get(call.name);
  const { outcome: _outcome, ...exchange } = await runToolExchange(engine, { call, policy: registry.policy, ...(instanceId ? { instanceId } : {}), ...(retry ? { retry } : {}),
    authorize: request => tool ? tool.authorize(request.args, request) : false,
    execute: (name, args, { signal }) => tool.execute(args, { signal }) }, tool?.render ?? defaultRender);
  return { ...exchange, content: exchange.content ?? '' };
}

/** Settle a host-managed tool request using the same call identity and outcome as registry-based tools.
 * Hosts with their own result format can consume the raw `outcome`.
 * @param {ReturnType<typeof import('./engine.js').createExecutionEngine>} engine
 * @param {import('./engine-contracts.js').ToolRequest} request
 * @param {(value: unknown) => string} [render]
 */
export async function runToolExchange(engine, request, render) {
  const { call } = request;
  const outcome = await engine.tool(request);
  return { outcome, activityId: outcome.activityId, id: call.id ?? null, name: call.name, args: snapshotJson(call.args || {}),
    ...exchangeResult(outcome, render) };
}

/** @param {Awaited<ReturnType<ReturnType<typeof import('./engine.js').createExecutionEngine>['tool']>>} outcome
 * @param {(value: unknown) => string} [render]
 */
function exchangeResult(outcome, render) {
  if (outcome.status === 'completed') return { status: outcome.status, value: outcome.value,
    duration: outcome.duration, ...(render ? { content: render(outcome.value) } : {}) };
  const error = message(outcome.error);
  return { status: outcome.status, duration: outcome.duration, error, content: `Error: ${error}` };
}

/** @param {import('./engine-contracts.js').ToolExchange} exchange */
export function toolResultMessage(exchange) {
  return { role: 'tool', name: exchange.name, tool_call_id: exchange.id, content: exchange.content };
}

/**
 * Model turns with tools until the model answers. Each turn asks the provider once, reads its
 * calls, runs every call through `exchangeTool` and appends the results for the next turn.
 *
 * - `generate({ messages, tools, choice, turn })` is the host's transport to one model. It returns
 *   `{ content, toolCalls? }`; `parse(text)` reads calls from text when it returns none.
 * - `choice` applies to the first turn: 'auto', 'required' or `{ name }`. Later tool turns are 'auto'.
 *   After `maxToolTurns` the model is asked with no tools and its text is the answer.
 * - `resolveCalls({ calls, content, choice, turn })`, when given, is host policy over what the
 *   model asked for: it may narrow, constrain or refuse (throw) before anything is authorized.
 *   Without it, a forced choice the model left unmet is an error.
 * - `onExchange(exchange)` sees each result before the model does; throwing ends the turns.
 *
 * Messages are the canonical conversation: an assistant message carries `toolCalls`
 * (`{ id, name, args }`) and each result is `{ role: 'tool', name, tool_call_id, content }`.
 * @param {ReturnType<typeof import('./engine.js').createExecutionEngine>} engine
 * @param {import('./engine-contracts.js').ToolTurnsRequest} request
 * @returns {Promise<import('./engine-contracts.js').ToolTurnsResult>}
 */
export async function runToolTurns(engine, { registry, messages, generate, parse = () => [], choice = 'auto', maxToolTurns = 1,
  resolveCalls = null, onExchange = null, instanceId, callId = (turn, index) => `call_${turn}_${index}` }) {
  if (typeof registry?.schemas !== 'function' || typeof generate !== 'function' || !Array.isArray(messages)) throw new TypeError('Tool turns require a registry, messages and a provider');
  if (!Number.isSafeInteger(maxToolTurns) || maxToolTurns < 0 || maxToolTurns > 64) throw new TypeError('Invalid tool turn budget');
  const named = object(choice) ? choice.name : null;
  if (!['auto', 'required'].includes(choice) && !(named !== null && registry.has(named))) throw new TypeError('Tool choice must be auto, required or one registered tool');
  const conversation = snapshotJson(messages), exchanges = [];
  let turn = 0, answer = null;
  await engine.turns({ canContinue: () => answer === null, turn: async () => {
    const offering = turn < maxToolTurns && registry.names().length > 0;
    const first = turn === 0 ? choice : 'auto';
    const offered = offering ? first : 'none';
    const response = await engine.provider(() => generate({ messages: snapshotJson(conversation),
      tools: offering ? registry.schemas() : [], choice: snapshotJson(offered), turn }));
    if (!object(response) || (response.content != null && typeof response.content !== 'string')) throw new TypeError('Invalid provider response');
    const read = engine.interpret({ content: response.content ?? '', toolCalls: offering ? response.toolCalls : [] }, offering ? parse : () => []);
    let calls = read.calls.map((call, index) => normalizeToolCall(call, callId(turn, index)));
    if (resolveCalls && offering) calls = (await engine.invoke(() => resolveCalls({ calls, content: read.content, choice: offered, turn })))
      .map((call, index) => normalizeToolCall(call, callId(turn, index)));
    else if (offered !== 'auto' && offering && !calls.some(call => named === null || call.name === named)) throw new Error('The model did not call the requested tool');
    if (calls.length > MAX_CALLS_PER_TURN || new Set(calls.map(call => call.id)).size !== calls.length) throw new TypeError('Invalid tool call batch');
    if (!calls.length) { answer = { content: read.content, response }; return TURN_RETURN; }
    conversation.push({ role: 'assistant', content: read.content, toolCalls: calls });
    for (const call of calls) {
      const exchange = await exchangeTool(engine, registry, call, { instanceId });
      exchanges.push(exchange);
      if (onExchange) await engine.invoke(() => onExchange(exchange));
      conversation.push(toolResultMessage(exchange));
    }
    turn += 1;
    return undefined;
  } });
  if (answer === null) throw new Error('Tool turns ended without an answer');
  return { content: answer.content, response: answer.response, messages: conversation, exchanges, turns: turn + 1 };
}
