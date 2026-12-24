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
import { createToolActivityProjection } from '../agent/tool-activity.js';
import { createToolRegistry, exchangeTool, runToolTurns, toolResultMessage } from '../agent/tool-exchange.js';
import { WEB_SEARCH_TOOL, createWebSearchTool, renderSearchResult, webSearchQuery } from '../retrieval/search-tool.js';
import { endUnsearchedRecord, retrievalFailureMessage } from '../retrieval/sources.js';

/** The attempt's record of its tool call: who named it (`origin`), over which transport, the query consent pinned and how it ended. */
export const TOOL_CALL_SCHEMA = 'reploid.chat-tool-call/v1';
const assert = (ok, message) => { if (!ok) throw new Error(message); };

/** Whether a model asks for an automatic search with the word SEARCH instead of a tool call. */
export const searchesByWord = model => model.id.startsWith('inkling-2-');

/** The pending record of the one call a retrieval request makes. Until the model names it, the request itself is the call. */
export const pendingToolCall = (query, transport, mode = 'required') => ({ schema: TOOL_CALL_SCHEMA, name: WEB_SEARCH_TOOL, choice: mode, origin: 'request',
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
 * - `reuseSources`: when true, validates the already-retrieved source record's digest and runs synthesis through
 *   the same shared tool exchange without executing a second search.
 */
export async function answerWithSearch({ attempt, input, sourced, transport, signal, dispatch, authorize, search, save, refusalOf, provider, now, reuseSources = false, sourceCallId = null }) {
  const call = attempt.toolCall, pinned = attempt.retrieval.query, callId = sourceCallId ?? `${attempt.id}.search`;
  const automatic = call.choice === 'auto';
  let refusal = null, answer = null, triedToCall = false;
  const searchTool = createWebSearchTool({
    authorize: reuseSources ? () => false : async query => {
      signal.throwIfAborted();
      // Consent pins one exact query. Any changed model query is refused before reaching the search service.
      const decision = query === pinned ? await authorize(query, call.origin) : 'the query differs from the one allowed for this answer';
      signal.throwIfAborted();
      if (decision === true) return true;
      refusal = typeof decision === 'string' ? decision : 'this computer did not allow it';
      return false;
    },
    search: reuseSources ? () => { throw new Error('Synthesis recovery cannot execute a second search'); } : search
  });
  const description = attempt.searchPermission?.searchProvider === 'device-browser-tab'
    ? 'Search Wikipedia for encyclopedia articles. Returns numbered sources; cite them as [1], [2] in the answer.'
    : searchTool.description;
  const registry = createToolRegistry([{ ...searchTool, description: automatic
    ? `${description} Call only if useful for the latest message. Copy that message exactly into query. Otherwise answer normally.`
    : description }]);
  // A model does not notice that what it knows is old: left to choose, Qwen 3.6 35B named a former chief executive and an
  // old champion without searching. It searches once its instructions give the date and the kinds of facts that change;
  // the same words in the tool's description were not enough. What the list leaves out, it may make up: with a search for
  // Boston's weather before it, a question about Chicago's got an invented report. The browser tab and extension search
  // only Wikipedia, which has no news, so they leave the choice as it was. Inkling 2 is asked for one word instead of a
  // call (apps/poolday/host/tool-transport.js), so its instructions say when to write that word.
  const encyclopedia = ['device-browser-tab', 'device-browser-extension'].includes(attempt.searchPermission?.searchProvider);
  const word = searchesByWord(input.model);
  const dated = (messages, asking) => {
    if (!automatic || encyclopedia && !(word && asking)) return messages;
    const today = `Today is ${new Date(now()).toLocaleDateString('en-US', { dateStyle: 'long' })}`;
    // The turn that answers has no tools, and would show a call to one as its answer, so it reads only the date.
    const line = word && asking ? encyclopedia
      ? 'Before you answer, decide whether the latest message needs a look in Wikipedia. It does if it asks for a fact about a person, place, '
        + 'event or thing that you are not sure of. It does not for greetings, writing, translation, code, math, news, weather, and facts that '
        + 'you know. If it does, reply with one word: SEARCH. If it does not, answer it.'
      : `${today}, and your own knowledge is at least a year old. If the latest message asks for news, weather, prices, scores, schedules, `
        + 'who holds an office or title, what is newest, or anything else that may have changed, or a fact that you are not sure of, '
        + 'reply with only the word SEARCH: a web search then runs and you answer from its results. Otherwise answer normally. '
        + 'Writing, translation, summaries, jokes, code and math never need a search.'
      : `${today}.${asking ? ` Your own knowledge is at least a year old and holds nothing live. Use ${WEB_SEARCH_TOOL} whenever the latest message asks for `
      + 'weather, prices, scores, news, who holds an office or title, who won or what is newest, even right after another search: '
      + 'earlier sources cover only the message they were found for. Never make up such facts.' : ''}`;
    // Some answers into a conversation, a model follows those instead of its instructions: asked about New York after Boston,
    // both Qwen 3.6 35B and Inkling 2 made up a report. A reminder with the question holds. Every question but the first has
    // it, so that a request still begins with all of the one before, which the computer that answers has already read.
    const first = messages.findIndex(message => message.role === 'user');
    const asked = asking && !encyclopedia ? messages.map((message, index) => message.role !== 'user' || index === first ? message
      : { ...message, content: `${message.content}\n\n(If this asks for current facts that no earlier answer gives, ${word ? 'reply only SEARCH' : `call ${WEB_SEARCH_TOOL} first`}. `
        + 'Writing, translating and summarizing never need that.)' }) : messages;
    return asked[0]?.role === 'system' ? [{ ...asked[0], content: `${asked[0].content}\n${line}` }, ...asked.slice(1)]
      : [{ role: 'system', content: line }, ...asked];
  };
  const verifyStoredSources = async () => {
    signal.throwIfAborted();
    assert(attempt.retrieval?.outcome === 'retrieved', retrievalFailureMessage(attempt.retrieval));
    // Verify the rendered source context matches its persisted SHA-256 digest before disclosing it to synthesis.
    const request = await sourced(attempt.retrieval);
    signal.throwIfAborted();
    return request;
  };
  // The result reaches the model only when the search was authorized, retrieved sources, and matched its saved digest.
  const settle = async exchange => {
    call.status = exchange.status;
    if (exchange.status === 'denied') {
      attempt.retrieval = endUnsearchedRecord(attempt.retrieval, 'not-authorized', now(), provider);
      await save();
      throw new Error(`Search was not authorized: ${refusal ?? 'the host denied it'}. Nothing was sent to the search service.`);
    }
    if (exchange.status !== 'completed') throw new Error(exchange.error);
    await verifyStoredSources();
  };
  const activity = createToolActivityProjection();
  const engine = createExecutionEngine({ onEvent: event => { call.events.push(event.type); },
    onToolActivity(event) {
      // Sources and proposed queries already have a receipt and disclosure path.
      activity.accept({ ...event, args: null, output: null });
      call.activity = activity.snapshot()[0];
    }
  });
  const direct = async () => {
    if (!reuseSources) await settle(await exchangeTool(engine, registry, { id: callId, name: WEB_SEARCH_TOOL, args: { query: pinned } }));
    const request = await verifyStoredSources();
    return engine.provider(() => dispatch(request));
  };
  const generate = async ({ messages, tools, choice }) => {
    const asking = choice !== 'none';
    // The tool turn runs under its own identity; the answer turn is the attempt's and must stay on the same participant.
    const result = await dispatch({ ...input, messages: dated(messages, asking), tools, toolChoice: choice },
      asking ? { execution: `${attempt.id}.tool`, tool: true } : { later: !reuseSources });
    const refused = refusalOf(result.execution ?? attempt.execution);
    assert(!refused, refused);
    if (asking) {
      triedToCall = result.unusableToolCall === true;
      call.execution = { placement: result.execution?.placement ?? null, peerId: result.execution?.peerId ?? null };
    } else {
      const nextPlacement = result.execution?.placement ?? null, nextPeerId = result.execution?.peerId ?? null;
      if (!reuseSources && call.execution) {
        assert(nextPlacement === call.execution.placement && nextPeerId === call.execution.peerId,
          'Execution recipients changed. Retry starts a new authorized attempt.');
      }
      answer = result;
    }
    return result;
  };
  const resolveCalls = ({ calls }) => {
    const asked = calls.find(item => item.name === WEB_SEARCH_TOOL);
    let proposed = null;
    try { proposed = asked ? webSearchQuery(asked.args) : null; } catch { /* An unusable call is no call. */ }
    if (proposed === null) {
      // An automatic search always sends the query allowed for the person's message, so a model that asked for it in a malformed call has
      // still asked. Without this its turn has no text either, and the answer would be blank.
      if (automatic && !triedToCall && !asked) return [];
      // The person's own request stands when the model's turn carries no usable call; record actual origin.
      call.origin = 'request';
      call.proposedQuery = null;
      return [{ id: callId, name: WEB_SEARCH_TOOL, args: { query: pinned } }];
    }
    call.origin = 'model';
    // A model that only asks with a word proposes no query of its own.
    call.proposedQuery = word || proposed === pinned ? null : proposed;
    // An automatic search sends the person's message (without an opening "search for"), as the composer said a search
    // would, even when the model worded its call differently. The model's wording is recorded and never reaches the search
    // service. A search the person asked for by name keeps the model's exact query, so authorization refuses a
    // changed one instead of rewriting it.
    return [{ id: callId, name: WEB_SEARCH_TOOL, args: { query: automatic ? pinned : proposed } }];
  };
  const turns = async () => {
    if (reuseSources) {
      await verifyStoredSources();
      const messages = [
        ...input.messages,
        { role: 'assistant', content: '', toolCalls: [{ id: callId, name: WEB_SEARCH_TOOL, args: { query: pinned } }] },
        toolResultMessage({ id: callId, name: WEB_SEARCH_TOOL, content: renderSearchResult(attempt.retrieval) })
      ];
      return runToolTurns(engine, { registry, messages, choice: { name: WEB_SEARCH_TOOL }, maxToolTurns: 0,
        callId: () => callId, generate });
    }
    return runToolTurns(engine, { registry, messages: input.messages, choice: automatic ? 'auto' : { name: WEB_SEARCH_TOOL }, maxToolTurns: 1,
      callId: () => callId, onExchange: settle, generate, resolveCalls });
  };
  const stop = () => engine.cancel(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const result = await engine.start(() => transport ? turns() : direct());
    if (automatic && !reuseSources && result.exchanges.length === 0) {
      // This was a regular answer. The model's text was buffered while the host checked for tool syntax.
      delete attempt.retrieval;
      delete attempt.toolCall;
      return { ...result.response, content: result.content };
    }
    return transport ? answer : result;
  } finally {
    signal.removeEventListener('abort', stop);
    // Borrowed work (a search or a model turn that outlives Stop) settles before the attempt does.
    await engine.close();
  }
}
