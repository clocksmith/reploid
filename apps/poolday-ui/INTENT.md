# INTENT: Poolday Conversation Workspace (`apps/poolday-ui`)

Parent: [Reploid INTENT](../../INTENT.md) · Charter: [CATSCAN.md](CATSCAN.md)

## Why this exists

Make Reploid usable on a first visit without forcing a visitor to understand
mesh topology, download gigabytes of weights, or surrender visibility into who
can read their prompt.

## Intended outcome

A visitor lands on Mesh and sees their own computers and the ones the network
offers. One press opens Chat, where available shared models come first and a
prompt goes to a disclosed route without configuring Mesh or downloading weights
locally. They can inspect or pause their own device's file/compute offers
separately.

## Which page comes first

**Mesh first, since 2026-12-22.** The direction reached this repository through the
coordinating session. That day the owner was asked whether these pages, opening on Mesh,
could go live on replo.id, and answered "yes"; they were released from `65f6e769d`. It
replaces chat as the landing page. Chat is one application
beside Jobs and Settings, and the decisions below still govern it.

## Who it is for

Owner decisions of 2026-12-11:

1. **The first-time asker comes first.** First-load screens and defaults are
   written for someone with no setup who wants an answer. Contributor, operator
   and developer features stay out of that path.
2. **Operator and developer surfaces live in a separate operator area**, not
   inside Chat, Computers or Settings. The Docs link was in the phone menu; the menu is gone
   (2026-12-22) and the link is in Settings > Advanced at every width. The area is
   `/operator`; it holds specialized model jobs and the offline statement check.
   Pairing a computer is under Computers and visible without Technical details
   (owner, 2026-12-11: "yes" to showing it); the native program's computers and
   guest links wait for that switch.
3. **One word for the machine that answers: "computer".** Visible copy does not
   call it a device, host, contributor, peer, provider or participant. A person
   who offers a computer may still be called a contributor.
4. **Helping peers connect is on by default**, with serving, sharing files and
   automatic downloads, and the Computers page states the defaults before the
   switches.

5. **The first Chat screen says what this is**, above the empty composer: "Chat with
   open models running on computers in the Reploid network." The computer that
   will answer and who can read the prompt stay visible where the person sends.
6. **The specialist routes stay** (`/ask`, `/compute` and the others the
   multi-computer and deploy checks use), out of first-time navigation, until
   their callers have moved and the same checks still pass. This replaces the
   removal in item 2; `/room-1` is already removed.

7. **No search note in the composer.** The line naming where a web search sends
   the message is removed from the composer ("jsut remove this altogehter").
   Settings still names the search service. This narrows "Explicit pre-send
   disclosure" below: it covers the answering route, not the search recipient.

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
- Wording: [visitor-wording.test.ts](../../tests/unit/poolday-ui/visitor-wording.test.ts) fails on any word but "computer" for the answering machine in the copy a first-time asker meets. It does not yet cover copy built in `apps/poolday/ui/pool-home` or the rest of `apps/poolday/host`.
