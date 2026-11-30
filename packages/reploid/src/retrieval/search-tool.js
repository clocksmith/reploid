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

/** What the model reads for a finished search: the record's numbered sources and citation instructions,
 * the same text whose digest the record keeps, then the question they answer. */
export function renderSearchResult(record, question = null, policy = defaults) {
  if (record?.outcome !== 'retrieved' || !record.sources?.length) return retrievalFailureMessage(record);
  const sources = renderSourceContext(record.sources, policy);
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
