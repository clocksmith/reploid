# CATSCAN: Conversation Workspace

Parent: [Reploid Browser Library](../../CATSCAN.md)

## Target
Concurrent authorized conversations; no global objective.

## Authority
Owns history/membership/permissions/attempts/streams/scheduling.
Hosts supply authenticated identity/persistence/admission/disclosure/retrieval and Doppler sessions.

## Scope
Directory.

## Contracts
Inputs: explicit policy, model identities and host ports.
Outputs: isolated conversations, bounded attempts, provenance-bound observations.
Compose custody/whole-request jobs/[retrieval](../retrieval/CATSCAN.md); file possession grants no execution.

## Invariants
- Selection/closure never cancels; cancellation affects one attempt and retains device slots until execution/cleanup settle.
- Streams bind thread/attempt; retries create distinct attempts/generations; unfinished attempts restore as interrupted without resending.
- Send and its context preview compose outbound messages with one function (`composeSendMessages`); a preview changes nothing and sends nothing. Same-recipient re-delivery reports `execution.delivery: 'reconnecting'` on the same attempt; only an explicit retry creates a new one.
- A retried search answer whose sources were retrieved and partly answered starts a new synthesis attempt on the digest-checked source record, pinned (`expectedRecipient`, mesh `requiredRecipient`) to the verified identity that received them on whatever connection it now uses; it never searches again or reaches another computer, and fails closed when that identity cannot execute. The answer turn after a model turn is pinned to the computer that took that turn in the same way.
- One requester-owned transactional writer commits canonical/ordered records; known rejections never fence.
- Permissions precede placement; model/adapter identity stays exact. Only marked automatic choices resolve before any message, attempt or grant; unmarked/explicit choices stay pinned.
- Disclosure (including passages) requires covering per-send or stored permission binding wording/recipients and distinguishing setting authorization from dialog consent.
- Search binds query/service/recipients once, excludes unrelated history, and renews grants on retry. An ordinary follow-up retains the latest digest-checked completed-turn passages under new Send authorization; a search the person asked for, and an Inkling 2 message that may search, retain none; retained evidence is not fresh retrieval.
- Reusable grants bind verified recipient/mesh/thread/model/adapters/scope before use; revocation cancels affected attempts/reuse; grants authorize no contribution/supply/evaluation/adoption.
- Share bounded residency; reset conversation/adapter state between runs; schedule fairly by authenticated participant.
- Bind queue/load/execution/failure/supply observations to attempts; unrecognized executors fail closed; files/adapters/whole-requests/Doppler-splits stay distinct.

## Acceptance
Evidence: [workspace](../../../../tests/unit/chat-workspace.test.js), [scheduler](../../../../tests/unit/chat-scheduler.test.js), [publication](../../../../tests/unit/ordered-publication.test.js), [retrieval](../../../../tests/unit/chat-retrieval.test.js), [search](../../../../tests/unit/search-answer-permission.test.js), [provenance](../../../../tests/unit/supply-provenance.test.js). Physical qualification separate.

## Non-goals
Agent loops, model mathematics, transport reimplementation, UI admission/qualification.

## Freedom
Preserve boundaries and acceptance.
