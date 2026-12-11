# CATSCAN: Poolday Conversation Workspace

Parent: [Reploid](../../CATSCAN.md)

## Target
Every replo.id screen ([routes](src/features/shell/domain/routes.ts)): the conversation workspace on `/`, `/network` and `/work`, and the specialist pages. `/operator` holds the operator tools (specialized model jobs, the offline statement check) that an asker does not need; nothing in Chat, Computers or Settings depends on it.

## Authority
- Owns the imperative DOM screens and navigation: Chat and Threads ([chat](src/features/chat)), the conversation details drawer, Computers and Settings pages, and first-visit, loading and failure states ([app](src/app)).
- Framework-free [host decisions](../poolday/host/decisions/conversation-controller.js) decide; the [host](../poolday/host/CATSCAN.md) and [conversation library](../../packages/reploid/src/chat/CATSCAN.md) own execution, admission and settlement.
- Components come only from `@reploid/poolday-ui` ([contract](../../docs/poolday-ui-architecture.md)).

## Scope
This directory; [Poolday](../poolday/CATSCAN.md) owns the HTML entries and serves the bundles.

## Contracts
Inputs: the opened product host ([adapter](src/features/shell/infrastructure/productHost.ts)) and its conversation controller.

Outputs: the [app entry](src/main-app.ts) (`initPoolHome`, `mountPoolday`) built to `ui/react/app.js`; the [design entry](src/main-design.ts) for `/design`.

## Invariants
- Layers follow [the architecture rules](../../scripts/poolday-ui-architecture.json); features never import each other.
- Threads open at the start side, details, Computers or Settings at the end; the address records both, so Back and Forward work. Both stay open only where they fit beside the reading column. Selection never cancels work.
- Chat opens without capacity; Send enforces readiness and disclosure. A download the person picks shows its size before approval.
- Independent threads retain history, permissions and attempts; failures, Stop and unsettled cleanup stay visible.
- Computers controls participation. Settings manages storage. Discovery and cached contribution default on and respect saved choices. A picked download needs approval; the automatic download, on by default ([GOALS](../../GOALS.md)), is approved through its Settings switch rather than per download.
- Labels never imply stronger evidence than the record.

## Acceptance
- Evidence: [shell](../../tests/e2e/cuj-01-first-visit-and-mesh.spec.js), [navigation](../../tests/e2e/cuj-01-first-visit-and-mesh.spec.js), [conversations](../../tests/e2e/cuj-02-ask-and-models.spec.js), [workspace](../../tests/unit/poolday-ui/chat-workspace.test.ts), [boundaries](../../scripts/check-poolday-ui-boundaries.mjs).

## Non-goals
Primitives ([@reploid/poolday-ui](../../packages/poolday-ui)), host decisions, [projections](../poolday/ui/pool-home/CATSCAN.md).

## Freedom
Preserve contracts and acceptance.
