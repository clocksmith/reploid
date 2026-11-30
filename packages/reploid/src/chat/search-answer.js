/**
 * A search-backed answer as one `web_search` exchange on the shared agent engine (agent/tool-exchange.js):
 *
 *   model calls web_search → the host authorizes the exact query → the route's search runs it → the numbered
 *   sources return to the same authorized model participant → the model answers with citations
 *
 * Where the request's route carries a tool turn (`transport`), the model is asked first and names the tool.
 * If the model proposes a query different from the consented one, authorization refuses it rather than silently
 * rewriting it. If the model returns no usable tool call, the person's explicit Search request stands with
 * `origin: 'request'`. Elsewhere (routes without a tool turn) the person's request is the call directly.
 * Either way the same exchange authorizes the query, binds the source digest, and runs the search.
 */
import { createExecutionEngine } from '../agent/engine.js';
import { createToolRegistry, exchangeTool, runToolTurns } from '../agent/tool-exchange.js';
import { WEB_SEARCH_TOOL, createWebSearchTool, webSearchQuery } from '../retrieval/search-tool.js';
import { endUnsearchedRecord, retrievalFailureMessage } from '../retrieval/sources.js';

/** The attempt's record of its tool call: who named it (`origin`), over which transport, the query consent pinned and how it ended. */
export const TOOL_CALL_SCHEMA = 'reploid.chat-tool-call/v1';
const assert = (ok, message) => { if (!ok) throw new Error(message); };

/** The pending record of the one call a retrieval request makes. Until the model names it, the request itself is the call. */
export const pendingToolCall = (query, transport) => ({ schema: TOOL_CALL_SCHEMA, name: WEB_SEARCH_TOOL, choice: 'required', origin: 'request',
  transport, proposedQuery: null, query, status: 'pending', events: [] });

/**
 * Runs the exchange for `attempt` and resolves to the answer turn's result.
 *
 * - `input`: the request as it will be disclosed, without the retrieval opt-in. `sourced(record)` validates
 *   the record's source-context digest and returns the request with sources embedded for direct routes.
 * - `dispatch(request, { execution?, tool?, later? })`: one model execution under the workspace's controls.
 * - `authorize(query, origin)`: every check consent requires; a string is the refusal's reason, `true` allows.
 * - `search()`: runs the route's retrieval into `attempt.retrieval` and saves it.
 * - `refusalOf(execution)`: the workspace's supply refusal for a model turn's executor, or null.
 */
export async function answerWithSearch({ attempt, input, sourced, transport, signal, dispatch, authorize, search, save, refusalOf, provider, now }) {
  const call = attempt.toolCall, pinned = attempt.retrieval.query, callId = `${attempt.id}.search`;
  let refusal = null, answer = null;
  const registry = createToolRegistry([createWebSearchTool({
    async authorize(query) {
      signal.throwIfAborted();
      // Consent pins one exact query. Any changed model query is refused before reaching the search service.
      const decision = query === pinned ? await authorize(query, call.origin) : 'the query differs from the one allowed for this answer';
      signal.throwIfAborted();
      if (decision === true) return true;
      refusal = typeof decision === 'string' ? decision : 'this device did not allow it';
      return false;
    },
    search
  })]);
  // The result reaches the model only when the search was authorized, retrieved sources, and matched its saved digest.
  const settle = async exchange => {
    call.status = exchange.status;
    if (exchange.status === 'denied') {
      attempt.retrieval = endUnsearchedRecord(attempt.retrieval, 'not-authorized', now(), provider);
      await save();
      throw new Error(`Search was not authorized: ${refusal ?? 'the host denied it'}. Nothing was sent to the search service.`);
    }
    if (exchange.status !== 'completed') throw new Error(exchange.error);
    signal.throwIfAborted();
    assert(attempt.retrieval.outcome === 'retrieved', retrievalFailureMessage(attempt.retrieval));
    // Verify the rendered source context matches its persisted SHA-256 digest before disclosing it to synthesis.
    await sourced(attempt.retrieval);
  };
  const engine = createExecutionEngine({ onEvent: event => { call.events.push(event.type); } });
  const direct = async () => {
    await settle(await exchangeTool(engine, registry, { id: callId, name: WEB_SEARCH_TOOL, args: { query: pinned } }));
    const request = await sourced(attempt.retrieval);
    return engine.provider(() => dispatch(request));
  };
  const turns = () => runToolTurns(engine, { registry, messages: input.messages, choice: { name: WEB_SEARCH_TOOL }, maxToolTurns: 1,
    callId: () => callId, onExchange: settle,
    async generate({ messages, tools, choice }) {
      const asking = choice !== 'none';
      // The tool turn runs under its own identity; the answer turn is the attempt's and must stay on the same participant.
      const result = await dispatch({ ...input, messages, tools, toolChoice: choice },
        asking ? { execution: `${attempt.id}.tool`, tool: true } : { later: true });
      if (asking) {
        const refused = refusalOf(result.execution ?? attempt.execution);
        assert(!refused, refused);
        call.execution = { placement: result.execution?.placement ?? null, peerId: result.execution?.peerId ?? null };
      } else {
        const nextPlacement = result.execution?.placement ?? null, nextPeerId = result.execution?.peerId ?? null;
        if (call.execution) {
          assert(nextPlacement === call.execution.placement && nextPeerId === call.execution.peerId,
            'Execution recipients changed. Retry starts a new authorized attempt.');
        }
        answer = result;
      }
      return result;
    },
    resolveCalls({ calls }) {
      const asked = calls.find(item => item.name === WEB_SEARCH_TOOL);
      let proposed = null;
      try { proposed = asked ? webSearchQuery(asked.args) : null; } catch { /* An unusable call is no call. */ }
      if (proposed === null) {
        // The person's explicit Search request stands when the model's turn carries no usable call; record actual origin.
        call.origin = 'request';
        call.proposedQuery = null;
        return [{ id: callId, name: WEB_SEARCH_TOOL, args: { query: pinned } }];
      }
      // Keep the model's exact proposed query so authorization enforces the consent boundary without silent rewriting.
      call.origin = 'model';
      call.proposedQuery = proposed !== pinned ? proposed : null;
      return [{ id: callId, name: WEB_SEARCH_TOOL, args: { query: proposed } }];
    } });
  const stop = () => engine.cancel(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const result = await engine.start(() => transport ? turns() : direct());
    return transport ? answer : result;
  } finally {
    signal.removeEventListener('abort', stop);
    // Borrowed work (a search or a model turn that outlives Stop) settles before the attempt does.
    await engine.close();
  }
}
