# Node server text HTTP APIs

These are opt-in adapters over a running [Node server](native-participant.md). Nothing here is mounted by default.

The installed native entry exports `createChatCompletions`, `createResponses` and `createMessages`. Each borrows an ordinary
participant's existing requester; it neither loads a fallback model nor grants
permission. No HTTP endpoint is mounted by the CLI or standalone signaling server
by default. A host application can mount the adapter explicitly:

```js
import http from 'node:http';
import { createNativeParticipant, createChatCompletions, createResponses, createMessages } from './server/native-participant.js';
import { nativeOptions, authenticate, authorize } from './api-host.js';

const participant = await createNativeParticipant(nativeOptions);
const api = createChatCompletions({ participant, authenticate, authorize });
const responses = createResponses({ participant, authenticate, authorize });
const messages = createMessages({ participant, authenticate, authorize });
const server = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  return (path === '/v1/messages' ? messages : path === '/v1/responses' ? responses : api).handle(req, res);
});
server.listen(8788, '127.0.0.1');
// On host shutdown: await Promise.all([api.close(), responses.close(), messages.close()]), close the HTTP server,
// then await participant.close(). Failed settlement must remain retryable.
```

`api-host.js` is the application's credential and consent owner. It must provide
`authenticate(request, {signal})`, returning a verified `{subject}` or rejecting,
and `authorize({action, principal, request, preview?, signal})`, returning `true`
only for approved actions. `chat.execute` covers the immutable request;
`chat.disclose` separately presents the actual route, recipients and input chosen
by the existing requester. Approval of execution does not approve disclosure.
Use a separately qualified prepared route; connection alone is not readiness.

An ordinary Node server requester now projects ready whole-model peers as well as its
partition routes. It prefers a ready whole-model route for the exact base model;
adapter variants use their catalog `selectionId`. Artifact and adapter identities
remain bound through disclosure and completion. A whole-model contributor and an
ordinary requester remain separate roles: the requester does not load weights.
A whole-model route accepts a caller output limit only as a generation setting
(`reploid.generation-settings/v1`), and only when at least one ready provider of the model
advertises that it enforces it; Chat Completions sends its limit this way. The
Responses `max_output_tokens` and Messages `max_tokens` paths still use the earlier
generation request, which a whole-model route refuses below its prepared ceiling.
Tools are a generation setting too. A native whole-model provider advertises them
only for a catalog model declaring `toolCallFormat`. Hermes uses
`reploid.tool-call/hermes-v1` for JSON inside a tool wrapper. Qwen uses
`reploid.tool-call/qwen-xml-v1` for a tagged function with named parameters.
An unknown format is refused when the model is configured. For such a request the
provider renders tools, earlier calls and tool results into plain chat text, masks
tokens so a call names a declared tool with arguments valid for its schema, and
reports the identity of that constraint, which is signed into the receipt. The
requester computes the same identity from the settings and the model’s declared format and refuses a receipt that
names another or none. The end-of-sequence tokens the mask allows come from the
loaded session (`advanced.getStopTokenIds()` and the tokenizer's `eos`).
Completion metadata is provider-reported, not validated billing evidence.

Before enabling a catalog model, qualify the exact model and installed package
with [the opt-in physical fixture](../tests/fixtures/tool-call-physical.js):

```sh
REPLOID_FLEET_PHYSICAL=1 node tests/fixtures/tool-call-physical.js /absolute/operator/tool-call.json
```

Use an isolated coordinator and a private model descriptor declaring the format.
Qualify each checkpoint separately. In auto mode the opening tool tag must
precede any prose for execution, and a truncated function is never executable. The streamed and non-streamed rounds require
the requested arguments and an exact caller-generated receipt that was not in
the prompt. A valid tool-call shape or a correct arithmetic answer alone is not
evidence that the model used the tool result. This check does not deploy or
qualify the public chat UI.

The application server can mount `/v1/models`, `/v1/chat/completions`,
`/v1/responses` and `/v1/messages` before the earning router by setting
`REPLOID_TEXT_API_COMPOSITION` to an absolute module outside this repository.
That module exports `createTextApiComposition({env, production})`, returning
`participant`, `authenticate`, `authorize`, an `accounting.run(request, controls,
execute)` port, and optional `close()`. Production also requires an
`executionPolicyFor(request, controls)` port that issues a current
`reploid.execution-policy/v2` from operator authorization. Create the policy
with the [execution policy contract](execution-privacy.md). `controls.principal` is the authenticated
caller. Model listing additionally requires authorization for `models.list`.
Production refuses a `testOnly` composition and requires accounted execution.
Controlled tests may explicitly opt into `allowUnbilledTest` outside production.
Without the environment setting, these routes remain unmounted. Hosting rewrites
and deployment of the configured server remain separate release actions.

`server/trial-admission.js` supplies an exposure gate over the existing
transactional backend interface, using `TRIAL_COLLECTIONS`. It creates no
credits or prices. The accounting owner supplies an accepted reservation reader
returning `{reservationId, accountId, quoteIdentity, accepted, currency,
maxSubsidyMinor, expiresAt}` and a settlement reader returning
`{reservationId, accountId, settlementId, currency, subsidyMinor,
executionSettled}`. Amounts must come from the bound, approved ledger conversion
and settlement; they must not come from client-supplied prices or text estimates.
The gate reserves global and lifetime-account exposure atomically, admits a
reservation once, and retains the slot across restarts until both execution and
ledger settlement are confirmed. Cancellation or an expired quote does not
release uncertain execution. Production requires shared Firestore storage.

Evidence: [HTTP composition tests](../tests/integration/text-api.test.js),
[whole-model requester tests](../tests/unit/whole-model-requester.test.js) and
[trial admission tests](../tests/unit/trial-admission.test.js). These use controlled
execution and ledger fixtures; they do not qualify live inference, contributor
rewards, cash accounting, or a production earn-and-redeem loop. A production
composition must still supply approved terms and those ledger/execution projections.

| Surface | Implemented contract |
| --- | --- |
| `POST /v1/chat/completions` | `model`, `messages`, optional boolean `stream`, optional positive integer `max_completion_tokens` (or its older name `max_tokens`), optional `tools`, `tool_choice` and `parallel_tool_calls`; one choice |
| Output limit | Carried as generation settings and bound, with the messages and model identity, into the credit reservation, provider admission and signed receipt; the provider applies it. Refused with 400 before any disclosure when the route does not advertise it |
| Messages | `system`, `user`, `assistant` with string `content`; with `tools` declared, also assistant `tool_calls` (`content` may be null, `function.arguments` must be a JSON object as a string) and `tool` messages with `tool_call_id` and string `content`. Each call needs exactly one result directly after its assistant message; caller ids are kept |
| Tools | Up to 16 `type:"function"` tools; `tool_choice` `auto`, `none`, `required` or one named function; `parallel_tool_calls` is accepted and a forced call is still exactly one call. Parameters use the JSON Schema subset in `shared/infrastructure/output-constraint.js`: `$schema`, `$id`, `$comment`, `default` and `examples` are dropped, any other unsupported keyword is a 400 naming the keyword and the tool. Refused with 400 before any reservation or disclosure when the route does not advertise tools |
| Tool calls | `message.tool_calls` with a deterministic `id` per attempt, `content:null` and `finish_reason:"tool_calls"`. A call is returned only whole and valid for its schema. A call cut off by the output limit ends with `length` and no call. Under `auto`, only output that begins with the call wrapper is a call. A provider result that is not the one call the constraint admits is a 502 and never a call. A Node server requester reads it before countersigning the receipt, so it is not settled or charged; the credit hold then stays until the provider signs cleanup or the policy's claim window passes. `/v1/reploid/recover` returns the generated text as it was written and does not read calls out of it |
| Streaming | SSE deltas, stable completion identity, actual terminal reason and `[DONE]` only on success. While a call may still come, text is held back: it is released as text deltas once it cannot be a call, and a call is sent only after it has validated, as one `tool_calls` delta with `id` and `name` followed by `arguments` fragments. With `stream_options.include_usage: true`, choice chunks carry `usage: null` and measured totals arrive in a final `choices: []` chunk before `[DONE]`. Explicit false suppresses usage. Omitting the options preserves measured totals on the finish chunk |
| Termination | Stop token/sequence/EOS maps to `stop`; token/context limit maps to `length`; unknown reason fails |
| Cancellation | HTTP disconnect aborts the existing requester; unresolved HTTP calls remain charged until their promises settle |
| Unsupported parameters | Explicit 400 for sampling overrides including `temperature`, `top_p`, `seed`, `n`, structured outputs (`response_format`), thinking controls, `logprobs` and other unrecognized fields |
| `POST /v1/responses` | `model`, optional `store` (omitted or false; nothing is stored), string `input` or an array of the text messages above; optional string `instructions`, boolean `stream`, caller `max_output_tokens`, `text.format.type=json_object`, and function `tools` with `tool_choice` and `parallel_tool_calls` |
| Responses tools | Flat `type:"function"` tools (`name`, `description`, `parameters`, `strict`) under the same schema rules as Chat Completions; `tool_choice` `auto`, `none`, `required` or `{type:"function",name}`. With tools declared, `input` may hold `function_call` items (joined to the assistant turn they follow) and `function_call_output` items with string `output`. A call is a `function_call` output item with the deterministic `call_id`; nothing is stored, so the caller sends the call and its output back. Not combinable with `json_object` |
| Responses streaming | Typed SSE events with contiguous sequence numbers, stable response/item identities, and one completed or incomplete response. A validated call is sent as `response.output_item.added`, `response.function_call_arguments.delta`/`.done` and `response.output_item.done` |
| Responses termination | Stop/EOS completes; output-token limit is `incomplete/max_output_tokens` with `completed_at:null`; context-limit and unknown termination fail explicitly |
| Responses unsupported state | Rejects `store:true`, previous response IDs, conversations, background, hosted tools, `json_schema`, sampling and unknown fields; no lookup or response persistence |
| `POST /v1/messages` | Messages wire adapter, mounted beside the other routes: `model`, alternating user/assistant `messages` ending in user, optional string `system`, positive `max_tokens`, optional `stream`, client `tools` and `tool_choice` |
| Messages tools | Client tools (`name`, `description`, `input_schema`) under the same schema rules as Chat Completions; `tool_choice` `{type: auto \| any \| none}` or `{type:"tool",name}`. Only in a request that declares tools, content may be a block list: assistant `text` and `tool_use`, user `tool_result` (string or text-block content, before any `text`). A call is a `tool_use` block with `stop_reason:"tool_use"`. `is_error` results and server tools are rejected |
| Messages limits | Requires a route advertising caller-limit and raw-token usage support; the requested ceiling must fit its prepared allocation, and a whole-model route refuses one below its prepared ceiling. Zero/cache-only, prefill, content blocks without tools, thinking, structured output, sampling and custom stop sequences are rejected |
| Messages streaming | On a partition route the tokenization observation produces `message_start` before numerical dispatch. A whole-model provider reports the token count of the prompt it tokenized before its first output token (one `reploid:generation-update` carrying `usage.inputTokens` and no `chunk`, ahead of any text), so `message_start` opens with that count and text streams as it arrives; the requester then refuses, before countersigning, a completion or receipt whose input count differs. A provider that predates the report sends text first: its text is kept and the whole stream is sent at completion, opening with the actual count. No count is invented. While output could still be a tool call its text stays held, and a call is published only whole and valid. Typed content deltas (a validated call as `input_json_delta`) and the final cumulative sampled count end with `message_stop` |
| Messages termination | EOS/stop token → `end_turn`; a validated call → `tool_use`; output ceiling → `max_tokens`; context-limit or unmatched stop-sequence metadata fails explicitly |
| Other paths | Unimplemented routes return 404 |
| Usage | Chat Completions returns `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`, and `prompt_tokens_details.cached_tokens` when a prefix was reused) when the route measured them, on the response or according to the requested stream options. Responses with a caller ceiling and Messages use actual `raw-model-tokens/v1` local accounting described below; missing counts remain absent |

The adapter uses existing input/output/admission limits from
`shared/config/partition-policy.json`. Adapters borrowing the same participant share
the HTTP admission limit; closing one adapter aborts only its own requests.
`getState().active` counts that adapter's HTTP requests,
not GPU ownership; remote cleanup debt remains with participant/resident owners.
This ordinary streamed execution path does not claim canonical durable publication.

The [installed consumer evidence](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/text-chat-completions-20261013/README.md)
uses the official OpenAI JavaScript SDK against loopback, with injected numerical
text and no cloud or GPU calls. Separate source controls reach the real automatic
requester, signed grants and ordered peer owners through a mounted HTTP handler.
Neither establishes physical model correctness or coding quality. Wire fields
follow the official [Chat Completions reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).

Stateless Responses requires the caller to resend its intended text history.
Instructions are included in the exact messages presented for authorization and
disclosure. There is no prior-response lookup or hidden continuation state, and
no token counts are invented. Generation
uses the prepared route's declared policy. Responses `max_output_tokens` and
Messages `max_tokens` enter the existing signed generation request and must fit
the prepared allocation and policy ceiling. A route without caller-limit/usage
capability rejects the request. General sampling overrides remain unsupported.

Responses JSON-object mode adds an explicit JSON instruction to the authorized
messages and validates that final text parses as an object. It does not supply
constrained decoding or JSON-schema guarantees. Invalid output cannot publish a
successful terminal event; streamed text remains provisional.

All three routes are adapters over `@reploid/core/inference`. The optional `reploid`
extension, the requirements it carries, the refused protections and routes, error
codes and the returned `reploid` record are specified once, in
[HTTP adapters](confidential-execution.md#http-adapters). What the Node server adds:

- It exposes its authoritative `roomId` and `executionClass`. A given `poolId`
  that differs, or a public or unknown class, fails closed, and so do model,
  adapter and plan mismatches and any participant outside `participants`.
- Checks span execution authorization, the plan's route admission, disclosure
  authorization and completion. Expected adapters must be active on the selected
  route, not merely available.
- Headers retain request/attempt/model identity and the raw-token usage schema
  when admitted. The executor report is provider-reported; HTTP compatibility
  does not independently attest remote hardware or model quality. The extension
  grants neither admission nor disclosure rights.

Source integration tests cover these bindings with injected computation; no
physical inference is implied by those tests. Mounting remains an explicit host
operation.

The [Responses installed consumer evidence](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/stateless-responses-20261013/README.md)
uses OpenAI SDK 7.32.0 for nonstreaming, streaming, terminal errors and cancellation
against an installed native adapter with injected computation. Source HTTP tests
add the actual automatic requester, grants and ordered peers. This proves protocol
composition, not physical inference. Event shapes follow the official
[Responses streaming guide](https://developers.openai.com/api/docs/guides/streaming-responses)
and [conversation state guide](https://developers.openai.com/api/docs/guides/conversation-state).

The text Messages adapter reports `x-reploid-token-usage: raw-model-tokens/v1`.
`usage.input_tokens` is the selected model's actual templated prompt token count;
`usage.output_tokens` counts actual sampled tokens, including a terminal token
that decodes to no visible text. These are local execution counts, not Claude
tokenizer equivalence, Anthropic billing, cache usage or visible-text estimates.
No cache/billing fields are fabricated. A caller limit enters the existing signed
generation digest, and cannot change mid-attempt. Input-usage or text publication
prevents automatic retry from splicing a fresh attempt into the same response.
The host must authenticate `x-api-key` or other credentials through its existing
authentication port; the adapter itself grants no identity or disclosure rights.

The [Messages compatibility evidence](https://github.com/clocksmith/reploid/blob/e543183bed54dfdf2b6e6139dd4c31c8686f47bd/artifacts/text-messages-20261013/README.md)
uses the official Anthropic SDK against an installed, explicit loopback mount with
injected numerical output. Source tests exercise real request/grant/entry/peer
owners, smaller caller caps, cancellation and actual token arrays. Neither proves
physical model quality. The supported wire subset follows the official
[Messages reference](https://platform.claude.com/docs/en/api/messages/create) and
[streaming events](https://platform.claude.com/docs/en/build-with-claude/streaming);
unsupported features fail explicitly.
