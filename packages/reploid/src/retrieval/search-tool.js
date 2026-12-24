/**
 * `web_search` as a registered tool (agent/tool-exchange.js): one declaration that any host may
 * register, with that host's own authorization and search backend behind it.
 *
 *   model calls web_search → host authorizes the query → host's search runs it → the numbered
 *   sources return to the model → the model answers with citations
 *
 * The declaration and the result text are shared. Consent, routing, recipients and Stop stay with
 * the host that registers it: a browser conversation and a Node agent share how search is called,
 * not which service answers it.
 */
import defaults from './policy.json' with { type: 'json' };
import { renderSourceContext, retrievalFailureMessage } from './sources.js';

export const WEB_SEARCH_TOOL = 'web_search';
const DESCRIPTION = 'Search the web for current or source-backed facts. Returns numbered sources; cite them as [1], [2] in the answer.';

/** The declaration offered to a model: data only, inside the schema subset native tool routes accept. */
export function webSearchToolSchema(policy = defaults) {
  return { name: WEB_SEARCH_TOOL, description: DESCRIPTION, parameters: { type: 'object', additionalProperties: false, required: ['query'],
    properties: { query: { type: 'string', maxLength: policy.maxQueryCharacters, description: 'The search query.' } } } };
}

/** The query a call carries, trimmed; throws when the arguments are not exactly one bounded query. */
export function webSearchQuery(args, policy = defaults) {
  const query = args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).join() === 'query' && typeof args.query === 'string'
    ? args.query.trim() : '';
  if (!query || query.length > policy.maxQueryCharacters) throw new Error('web_search needs one query within the retrieval limit');
  return query;
}

// Only wording that cannot mean something else: "check the web server config" and "look up web developer salaries" are
// ordinary questions, so apart from "search the web" the noun must be followed by punctuation or a linking word.
const LINKED = '(?=\\s*[:,;.]|\\s+(?:for|about|on|and|to)\\s)';
const ASKED_FOR_SEARCH = new RegExp('^(?:(?:please|can you|could you|will you|would you|hey|ok|okay)[,\\s]+)*'
  + `(?:(?:do|run)\\s+a\\s+(?:web|internet|online)\\s+search${LINKED}`
  + "|search(?:\\s+(?:on|through|up))?\\s+the\\s+(?:web|internet)(?![\\p{L}\\p{N}'’_-])"
  + `|(?:search|look|browse|check)(?:\\s+(?:on|through|up|it\\s+up))?\\s+(?:the\\s+)?(?:web|internet|online)${LINKED}`
  + '|(?:web|internet|online)\\s+search(?=\\s*:|\\s+(?:for|about|on)\\s))'
  + '[\\s:,;.-]*(?:(?:and|to)\\s+(?:find|tell me|see)\\s+)?(?:(?:for|about|on)\\s+)?', 'iu');

/** The topic of a message that opens by asking for a web search ("search the web for X" gives "X"), or null for any
 * other message. The topic is always an unchanged part of the message, so it discloses nothing the person did not type. */
export function askedWebSearch(message, policy = defaults) {
  const opening = typeof message === 'string' ? message.trim().match(ASKED_FOR_SEARCH)?.[0] : null;
  const topic = opening ? message.trim().slice(opening.length).trim() : '';
  return /[\p{L}\p{N}]/u.test(topic) && topic.length <= policy.maxQueryCharacters ? topic : null;
}

// "look up tables", "look up to" and "search for text in vim" are about looking things up, so those stay as typed.
const SEARCH_OPENING = /^(?:(?:please|can you|could you|will you|would you|hey|ok|okay)[,\s]+)*(?:search\s+(?:up|for)(?!\s+(?:an?\s+)?(?:text|strings?|words?|files?|values?)(?![\p{L}\p{N}]))|look\s+up(?!\s+(?:to|for|tables?|functions?)(?![\p{L}\p{N}])))[\s:]+/iu;
/** What a search for this message looks up when the model decides to search: the message without an opening "search for"
 * or "look up", which a search engine would take for part of the subject. Always an unchanged part of the message. */
export function webSearchTopic(message) {
  const topic = message.trim().replace(SEARCH_OPENING, '').trim();
  return /[\p{L}\p{N}]/u.test(topic) ? topic : message;
}

/** What the model reads for a finished search: the record's numbered sources and citation instructions,
 * the same text whose digest the record keeps, then the question they answer. */
export function renderSearchResult(record, question = null, policy = defaults) {
  if (record?.outcome !== 'retrieved' || !record.sources?.length) return retrievalFailureMessage(record);
  const sources = renderSourceContext(record.sources, policy, record.policy?.version);
  if (question === null) return sources;
  return `${sources}\n\n${record.query !== question ? `Search query: ${record.query}\n` : ''}${policy.context.questionLabel} ${question}`;
}

/**
 * The tool definition a host registers. `authorize(query, request)` is the host's decision for one
 * query and must return exactly `true`; `search(query, { signal })` runs the host's search and
 * returns its retrieval record (`reploid.retrieval-record/v1`); `question`, when the host answers
 * one question, is repeated after the sources.
 */
export function createWebSearchTool({ authorize, search, question = null, policy = defaults }) {
  if (typeof authorize !== 'function' || typeof search !== 'function') throw new TypeError('web_search needs host authorization and a search port');
  return Object.freeze({ ...webSearchToolSchema(policy),
    authorize: (args, request) => authorize(webSearchQuery(args, policy), request),
    execute: (args, control) => search(webSearchQuery(args, policy), control),
    render: record => renderSearchResult(record, question, policy) });
}
