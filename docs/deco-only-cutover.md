# Independence checklist: Reploid without a cloud

Reploid must keep working on a person's own computers when every hosted service is gone. This checklist qualifies that
half of the [ideal state](../GOALS.md#ideal-state) and says what must be true before any hosted service is retired. The
fleet of owned computers uses Reploid's normal application and mesh protocol, not a separate product profile. No public
service is retired by anything here. Each gate is reported on its own; the
[dated runs](evidence/independence-runs/README.md) hold the measurements.

## What it is for

Owner, 2026-12-21, on the goals of this work: "add this to ghoals of this
loop!~", "we can fallback on firebase on cloudflaure but it shoulve never
block!!!!!!!!!!!!!" and "we can keep firebase for now fine but also". So:

- **Owned fleet, no cloud.** From an installed or local bundle and computers
  paired earlier, with both clouds and the public internet blocked:
  discovery, reconnection, local journals, one execution, cancellation and
  restart, with no shared coordinator or default room. A room a peer
  serves itself is reported apart from no rendezvous at all.
- **Public replo.id, no Firebase requirement.** It can be deployed without
  Firebase, for example with Cloudflare serving the assets and API from
  one origin; signaling uses one WebSocket room each instead of polling one
  global coordinator; TURN and an artifact mirror stay optional; device
  proofs replace Firebase sign-in once their permissions and identities
  match. Mirrors and local paths keep working on their own.
- **Fallback never blocks.** Firebase and Cloudflare may stay as fallbacks,
  never as requirements. Firebase Hosting and sign-in stay for now. Only a
  service that needs unavailable infrastructure degrades; nothing falls
  back silently to an account, ledger, credential or paid service.
- **Releases.** A static release whose changes do not depend on the pool
  qualifies without live pool health; coupled changes keep their backend
  checks, and public features read as unverified until their live checks
  pass. Each cloud's outage is tested alone and together with the other.

On 2026-12-21 the Cloudflare free tier's Durable Object cap took the hosted coordinator down, and with it every room on
replo.id.

## Independence gates

These three come before any hosted endpoint is retired.

- [ ] **Gate 1. A local coordinator, no public traffic.** Two owned computers reach each other through a Reploid Node
  server's `/pool` routes on one of them (the room routes need no sign-in), with no STUN or TURN servers. A job completes
  once, survives a requester restart and is cancelled. Pass: every job runs once on the provider, and the processes open
  no socket outside loopback, the LAN and the owned overlay network.
  - Done 2026-12-21: [the functional part](evidence/independence-runs/README.md#gate-1-a-local-coordinator-no-public-traffic),
    21 of 21 journeys on two owned computers.
  - Done 2026-12-22: [every socket accounted for](evidence/independence-runs/README.md#gate-1-a-local-coordinator-no-public-traffic)
    on two owned Linux computers. No data went anywhere else.
  - Open: the WebRTC library points a UDP socket at a public address to learn its own, and sends nothing on it. By this
    gate's words that is a socket outside.
- [ ] **Gate 2. No rendezvous at all.** Previously paired computers reconnect after a drop or a process restart, with no
  coordinator running, through saved contacts and direct addresses, and run the same jobs.
  - Done 2026-12-21: [the part where the provider serves its own room](evidence/independence-runs/README.md#gate-2-no-rendezvous-at-all),
    with the synthetic session.
  - Done 2026-12-22, [between two owned computers](evidence/independence-runs/README.md#gate-2-no-rendezvous-at-all):
    no room at all. Two `reploid jobs` processes, with the synthetic session, know
    only a key ID and an address, and connect with one signed offer and one signed answer. After SIGKILL on both sides
    (either one back first) or on the requester alone (completing, or cancelling when back), each job ran once and ended on
    signed evidence, with local addresses only ([test](../tests/integration/paired-no-room.test.js),
    [refusals](../tests/unit/direct-connection.test.js)). It replaces the room the provider served itself.
  - Open: a real fleet with both clouds and the public internet blocked.
- [x] **Gate 3. Restart on both sides.** The provider restarts mid-job and recovers an authoritative outcome from its own
  record under the same identity, with no second execution. A signed cancellation and the provider's work finishing are
  checked as separate outcomes.
  - Done 2026-12-21: [passed on two owned computers](evidence/independence-runs/README.md#gate-3-restart-on-both-sides) with
    the synthetic session: no model, no GPU, and Gate 1's strict isolation not implied.
  - Open beyond the gate: cancelling real GPU work, and how long it drains after a signed cancellation.

[`reploid jobs`](native-participant.md#signed-jobs-between-paired-computers) is the shipped way to run these. No real
model has answered through it yet: that needs a corrected model signed, listed in the catalog and qualified for the form
that provides it.

## Gates before cutover

All five are open. They come after the gates above.

- [ ] **1. Private entry and relay.** Provision the private HTTPS entry, enroll requesters and providers, and verify
  pairing, identity continuity after restart, and denied access after revocation. Prove ordinary and forced-relay data
  channels with Google dependencies blocked. Keep the forced-relay run open past the first credential expiry; record
  renewal or recovery, no direct fallback and a single receipt. A mocked credential response is not a TURN pass.
- [ ] **2. Real inference.** Run the approved private warm inference journeys on real owned hardware. Start with the same
  small model on two peers, then add heavy lanes.
- [ ] **3. Files from peers.** Stop one supplier, start a peer with an empty weight cache, and retain the verified
  file-transfer and inference receipts. Distinguish catalog metadata requests from weight requests. Record all external
  egress and fail the run on hidden fallback.
- [ ] **4. Spending limits.** Qualify signed completion, cancellation, and retry under bilateral spending limits. Do not
  promise cross-issuer credits without an explicit finality rule.
- [ ] **5. Handoff, then the proposal.** Only propose hosted endpoint retirement after the real fleet journeys and
  cross-client handoff pass and the hosted-use audit and rollback decisions are complete. Run the handoff in a second
  browser context or client, using a phone-sized viewport or browser emulation for the small-screen UI and deterministic
  audio input for voice steering. Close or disconnect the first client while the job stays on the host. No physical
  phone, native mobile app, or phone-specific service is required. This is not a substitute for the real peer hardware
  and transport checks above.

## Enrolled relay slice

Setup for cutover gate 1. The fleet supplies the site, enrolled peers, model files and compute; the Cloudflare Worker is
only a rendezvous and TURN issuer. The Worker and bootstrap source and their unit tests landed in `fbfd79bf3`
(`server/cloudflare/turn.js`, `shared/pool/enrolled-relay-proof.js`, `shared/pool/enrolled-rtc-config.js`,
`apps/poolday/host/{open-product-host,product-session}.js`, `tests/cloudflare/swarm.spec.js`,
`tests/unit/{enrolled-rtc-config,swarm-rtc-config}.test.js`).

On an isolated Worker configure `REPLOID_ENROLLED_BROWSER_ORIGIN` to the exact
trusted HTTPS origin and `REPLOID_ENROLLED_RELAY_PARTICIPANTS` to a JSON array
of enrolled signing-key IDs. Use a separate relay credential and bound the
run's usage budget. The Worker never needs participants' private keys. Do not
log Authorization headers. Unknown or removed participants cannot mint new
credentials; existing TURN credentials expire at their normal TTL.
Public routing and the existing Firebase-based TURN route stay unchanged.

The trusted Deco origin serves an exact pinned app release and sets this
JavaScript data object before application bootstrap, with actual fleet values:

```js
globalThis.REPLOID_SWARM_BOOTSTRAP = {
  roomId: 'reploid-swarm-deco-test',
  signalingUrl: 'wss://deco-swarm.example/swarm',
  relayEndpoint: 'https://deco-swarm.example/rtc-config/enrolled',
  participants: [/* verified requester and provider participant IDs */],
  forceRelay: false
};
```

The browser must enter that room using the existing private invitation. Use
provisioned, verified participant identities; do not copy private keys or
place room capabilities in the static release. The relay endpoint is set by the trusted bootstrap configuration, never by an
invitation. Qualify on an isolated Worker; do not switch the public site over for this test.

Changing to public rooms, asking Firebase for TURN credentials, and pulling
weights from an external origin are not fallbacks. Pinned manifest and piece
index metadata may come from the same HTTPS origin; model contents must come
from verified retained bytes or an enrolled peer. Hosted earning is disabled
when using enrolled bootstrap. This slice does not replace all optional hosted
API features or the existing room-invitation format.
