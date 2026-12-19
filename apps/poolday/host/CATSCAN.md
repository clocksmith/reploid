# CATSCAN: Product Host

Parent: [Poolday Product](../CATSCAN.md)

## Target

Compose conversations, network participation and contribution from host ports.

## Authority
- Owns threads and optional [earning client](earning/CATSCAN.md).
- Disclosure requires revocable contributor/thread/search grants.
- Network answers default on. Initial Send binds host grants; returning cryptographic recipients reconnect directly, while new recipients require consent. Persist opt-outs; preserve local/search boundaries.
- Separates helpers/swarms/isolation/evaluation/activation from Packs; authorizes isolated training without auto-activation.
- Tasks validate; repositories version; providers execute; views stay immutable.

## Scope

Subtree.

## Contracts

Inputs: [catalog](../../../shared/config/chat-models.json), [runtime](../pool/CATSCAN.md).

Outputs: [product session](product-session.js), [conversations](chat-session.js), screen decisions ([decisions/](decisions/conversation-controller.js)). One read-only [WebMCP tool](webmcp-tools.js), `list_ready_models`.

## Invariants
- Disconnect prevents rejoin. Discovery grants no authority; operator config assigns stages/`auto`.
- Partition network owners expose open/close; closure awaits settled channels.
- Files grant no permissions/correctness. Viewing/stopping preserves others' objectives/grants/execution.
- Peers require authorization/exact identities/evidence. Uncovered requests wait; revocation spares admitted answers without rerouting. `metadataDigest` catalogs single-tab transactional history.
- Paired Node server requesters delegate private service under enrolled identities/credit policy without public/local fallback.
- Browser contributors retain profile signing slots via Web Locks; copied tabs get distinct slots and fresh session IDs without migrating keys or claiming hardware uniqueness.
- Discovery and cached contribution default on. Share cached files only. Automatic download defaults on with a Settings opt-out: one transfer per browser profile, within the storage limit, only when no computer can answer; it starts without a per-download prompt.
- Contributor web search defaults on; a saved off stays off and an added search server starts off. The composer names the contributor and search service before Send.
- Doppler storage verifies files; resident leases settle adapter application/evidence/removal/cancellation.
- Featured first choices (owner, 2026-12-11): Inkling 2 Mini and Qwen 4 35B-A3B, named once as id-prefix families in [work profile](../../../shared/config/work-profile.json) `featuredChatModelFamilies`, so every precision build counts. A request with no model picked goes to a ready featured whole base model (earliest family first), else to the preference order as before. The picker lists both first even when not ready; an explicit pick always wins.
- A browser agent is offered `list_ready_models` only: whole models ready on the public network or stored here, without computers, private pools, routes or conversations. No tool sends a prompt.
- Extension search needs attachment, the extension's allowance and the Settings switch; a lost attachment fails that search and no route takes over.
- Candidates cannot read protected tests or self-activate; attempts pin rollback sources; objective edits require reevaluation.

## Acceptance
- Evidence: [chat](../../../tests/e2e/cuj-02-ask-and-models.spec.js), [races](../../../tests/unit/work-swarm-lifecycle.test.js),
  [history](../../../tests/unit/ordered-requester-history.test.js), [search](../../../tests/unit/search-answer-permission.test.js), [extension search](../../../tests/unit/browser-search.test.js), [storage](../../../tests/unit/model-storage.test.js), [featured](../../../tests/unit/featured-models.test.js).

## Non-goals
- Scientific question/model policy/promotion.

## Freedom
Preserve.
