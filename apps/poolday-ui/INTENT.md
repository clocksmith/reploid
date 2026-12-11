# INTENT: Poolday Conversation Workspace (`apps/poolday-ui`)

Parent: [Reploid INTENT](../../INTENT.md) · Charter: [CATSCAN.md](CATSCAN.md)

## Why this exists

Make Reploid usable on a first visit without forcing a visitor to understand
mesh topology, download gigabytes of weights, or surrender visibility into who
can read their prompt.

## Intended outcome

A visitor lands on a clean chat workspace, sees available shared models first,
can send a prompt to a disclosed route without opening Computers or downloading
weights locally, and can inspect or pause their own device's file/compute offers
separately.

## Invariants that must survive redesigns

- **No silent prompt loss or thread cross-contamination:** Every Send either
  persists the user's message once or restores the full draft to the exact thread
  where Send started (never writing a failed Send's draft into a newly selected
  thread).
- **Explicit pre-send disclosure:** Before a prompt leaves the browser, the
  interface names the route and who can read it. Never imply confidentiality on
  an executor-readable plaintext route, and never silently widen recipients or
  substitute a different model when an explicit pick is unavailable.
- **Separate controls for asking vs. contributing:** Requesting answers, sharing
  cached model files, and answering requests for peers are independent grants.
  Saved opt-out and `Pause all` take precedence across reloads.
- **UI requests, host decides:** Screens render state and submit user intent
  through [conversation-controller.js](../poolday/host/decisions/conversation-controller.js);
  they do not own admission, settlement, or direct Doppler execution.
- **Honest state labels:** Pending, failed, cancelled, and unverified-cleanup
  outcomes stay visible rather than being smoothed into apparent success.
  The [conversation UX contract](../../docs/poolday-ui-architecture.md#conversation-ux-contract)
  defines the visible state, recovery and evidence rules shared by the requester views.

## Verification

- Public journeys: [journeys.json](../../skills/public-journeys/journeys.json) and [scoreboard.md](../../reports/public-journeys/scoreboard.md).
- Automated checks: [chat-workspace.test.ts](../../tests/unit/poolday-ui/chat-workspace.test.ts), [cuj-01-first-visit-and-mesh.spec.js](../../tests/e2e/cuj-01-first-visit-and-mesh.spec.js), and [check-poolday-ui-boundaries.mjs](../../scripts/check-poolday-ui-boundaries.mjs).
