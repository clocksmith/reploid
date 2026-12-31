# @reploid/engine-doppler

Runs `@reploid/core` requests on a Doppler session: the generation and operation
providers, choice scoring, and the reading and checking of a session's results.
Doppler owns model computation; the library owns requests, receipts and
permissions.

| Import | Use |
| --- | --- |
| @reploid/engine-doppler | Providers over an open Doppler session, and choice scoring |
| @reploid/engine-doppler/session | Session calls, identity checks and evidence only |

It imports published entries of `@reploid/core` and nothing else of Reploid. It
loads `dopplerx` only when a host passes no runtime. See
[typed decisions and scoring](../../docs/doppler-choice-scoring.json).

## Doppler generation and streaming

`createDopplerProvider` borrows or owns an already verified public Capsule
session. `openDopplerProvider` opens that same engine through `openCapsule()`;
the host still supplies its descriptor, trusted signers and runtime ports.
The immutable `models.contract` pins `modelId`, `capsuleId`, `semanticRoot`
and `selectedTargetPlanDigest`; `runtimeVersion` can additionally pin the
adopted runtime. Importing the adapter does not import or initialize Doppler.

For operation streaming, supply `toOperationRequest(messages, contract)`.
Return the complete public Doppler request: explicit stream `schema`,
`operation: { name: 'generate', version: 1 }`, input, generation options,
assignment (or null) and input/output/deadline limits. Generation settings and
tokenizer rules stay owned by Doppler. No sampling defaults are added here.
`generate(messages, onUpdate, { signal, adapterArtifactStore })` forwards the
request's `adapterSet` and its host artifact store through `executeOperation()`.
The peer dependency is `dopplerx` (`^0.1.5 || ^0.2.0`);
the repository's pinned version accepts both request schemas below.

| Request format | Display callback | Completion |
| --- | --- | --- |
| `doppler.capsule-operation-request/v1` | Verified final text once; cumulative partial decoding can revise Unicode | Event chain, request, output and receipt verified |
| `doppler.capsule-operation-request/v2` | Stable additions as they arrive, using Doppler's public accumulator | Reconstructed output and complete final receipt verified |

Append additions to a text node (`textNode.appendData(addition)`). A callback
may return a promise: the provider awaits it before requesting another event.
It does not refresh the page, rebuild the output after every token or request
cumulative snapshots. Empty text updates may accompany raw tokens internally.
Text displayed before completion is provisional. Only a resolved generation
result is accepted; `result.evidence` retains the complete operation completion,
including token IDs, resolved settings, stopping reason and execution identity.
Omit the callback to collect the result through the identical operation path.

Cancellation closes the iterator and suppresses late results. A stalled host
formatter or display callback cannot prevent cancellation. Already submitted
GPU work still follows Doppler's cooperative cleanup. Closing a provider aborts
its requests and closes its session only when ownership is `owned`.

The original `toGenerationRequest` formatter remains a completion-only
compatibility path with its original `generateText()` evidence shape. Adopt
`toOperationRequest` explicitly to obtain verified operation receipts; supplying
both formatters fails. An older installed runtime rejects v2 before execution.
The peer dependency range alone does not establish stream support.
