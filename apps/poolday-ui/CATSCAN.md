# CATSCAN: Poolday Conversation Workspace

Parent: [Reploid](../../CATSCAN.md)

## Target
Every replo.id screen ([routes](src/features/shell/domain/routes.ts)): the workspace on `/` and `/network` (Mesh) and `/work` (Chat), and the specialist pages. `/operator` holds the operator tools (specialized model jobs, the offline statement check) that an asker does not need; nothing in Mesh, Jobs, Chat or Settings depends on it.

## Authority
- Owns the imperative DOM screens and navigation: Mesh ([computers](src/features/computers)), [Jobs](src/features/jobs), Chat and Threads ([chat](src/features/chat)), the conversation details drawer, the Settings page, and first-visit, loading and failure states ([app](src/app)).
- Framework-free [host decisions](../poolday/host/decisions/conversation-controller.js) decide; the [host](../poolday/host/CATSCAN.md) and [conversation library](../../packages/reploid/src/chat/CATSCAN.md) own execution, admission and settlement.
- Components come only from `@reploid/poolday-ui` ([contract](../../docs/poolday-ui-architecture.md)).

## Scope
This directory; [Poolday](../poolday/CATSCAN.md) owns the HTML entries and serves the bundles.

## Contracts
Inputs: the opened product host ([adapter](src/features/shell/infrastructure/productHost.ts)) and its conversation controller.

Outputs: the [app entry](src/main-app.ts) (`initPoolHome`, `mountPoolday`) built to `ui/react/app.js`; the [design entry](src/main-design.ts) for `/design`.

## Invariants
- Layers follow [the architecture rules](../../scripts/poolday-ui-architecture.json); features never import each other.
- Mesh is home; Jobs, Chat and Settings are its peers ([place](src/app/place.ts)). Each page is built once and kept; a hidden page is inert and its subscriptions wait ([page scope](src/app/pageScope.ts)). Threads and conversation details open in drawers, in Chat only. The address records the page, drawer and Mesh part for Back and Forward.
- Jobs shows what this browser recorded ([projection](../poolday/host/decisions/jobs.js)): its own questions and the requests it answered. It never infers a job on another computer.
- Chat opens during discovery. A starter fills the draft. Send enforces readiness and keeps the reader disclosure visible.
- Answer on lists ready models first. Selecting a ready model, including through Chat on Network or `/models`, preserves the draft and its privacy restrictions. Downloads show their size for review.
- Independent threads retain history, permissions and attempts; failures, Stop and unsettled cleanup stay visible.
- Mesh opens on your computers and the network. Contribute (`?view=computers&tab=contribute`) owns the four switches and download review. Discovery and participation default on and respect saved choices. Settings manages storage.
- Account (`?view=computers&tab=devices`, read on a timer only while it shows) groups desktop pairing and the decentralized local account key (backup, restore, credits, and paired computers). Pair a desktop in the privacy sheet opens the pairing form directly with `&pair=open`.
- Labels never imply stronger evidence than the record.

## Acceptance
- Evidence: [shell](../../tests/e2e/cuj-01-first-visit-and-mesh.spec.js), [navigation](../../tests/e2e/cuj-01-first-visit-and-mesh.spec.js), [conversations](../../tests/e2e/cuj-02-ask-and-models.spec.js), [workspace](../../tests/unit/poolday-ui/chat-workspace.test.ts), [boundaries](../../scripts/check-poolday-ui-boundaries.mjs).

## Non-goals
Primitives ([@reploid/poolday-ui](../../packages/poolday-ui)), host decisions, [projections](../poolday/ui/pool-home/CATSCAN.md).

## Freedom
Preserve contracts and acceptance.
