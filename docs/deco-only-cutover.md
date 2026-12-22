# Deco-only Reploid cutover

Reploid uses its normal application and mesh protocol. Deco is the first set
of operator-owned peers, not a separate product profile. The fleet supplies the site, enrolled peers, model files and
compute. The Cloudflare Worker is only a rendezvous and TURN issuer. No public
service is retired by configuring the first bootstrap deployment.

## Enrolled relay slice

> **Status:** Enrolled-relay Worker/bootstrap source and unit tests landed in commit `fbfd79bf3` (`server/cloudflare/turn.js`, `shared/pool/enrolled-relay-proof.js`, `shared/pool/enrolled-rtc-config.js`, `apps/poolday/host/{open-product-host,product-session}.js`, `tests/cloudflare/swarm.spec.js`, `tests/unit/{enrolled-rtc-config,swarm-rtc-config}.test.js`); the 5 physical fleet cutover gates below remain open.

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

## Gates before cutover

1. Provision the private HTTPS entry, enroll requesters and providers, and
   verify pairing, identity continuity after restart, and denied access after
   revocation. Prove ordinary and forced-relay data channels with Google
   dependencies blocked. Keep the forced-relay run open past the first credential
   expiry; record renewal or recovery, no direct fallback and a single receipt.
   A mocked credential response is not a TURN pass.
2. Run the approved private warm inference journeys on real Deco hardware.
   Start with the same small model on two peers, then add heavy lanes.
3. Stop one supplier, start a peer with an empty weight cache, and retain the
   verified file-transfer and inference receipts. Distinguish catalog metadata
   requests from weight requests. Record all external egress and fail the run
   on hidden fallback.
4. Qualify signed completion, cancellation, and retry under bilateral spending
   limits. Do not promise cross-issuer credits without an explicit finality rule.
5. Only propose hosted endpoint retirement after the real fleet journeys and
   cross-client handoff pass and the hosted-use audit and rollback decisions
   are complete. Run the handoff in a second browser context or client, using
   a phone-sized viewport or browser emulation for the small-screen UI and
   deterministic audio input for voice steering. Close or disconnect the
   first client while the job stays on the host. No physical phone, native
   mobile app, or phone-specific service is required. This is not a substitute
   for the real peer hardware and transport checks above.

## Independence gates

These gates qualify one half of the [ideal state](../GOALS.md#ideal-state): a mesh of
your own computers that needs no cloud.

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

An owned fleet keeps working when every hosted service is gone. On
2026-12-21 the Cloudflare free tier's Durable Object cap took the hosted
coordinator down, and with it every room on replo.id. These three gates
come before any hosted endpoint is retired; each is reported on its own.

1. **A local coordinator, no public traffic.** Two owned computers reach
   each other through a Reploid Node server's `/pool` routes on one of them
   (the room routes need no sign-in), with no STUN or TURN servers. A job
   completes once, survives a requester restart and is cancelled. Pass:
   every job runs once on the provider, and the processes open no socket
   outside loopback, the LAN and the owned overlay network.
2. **No rendezvous at all.** Previously paired computers reconnect after a
   drop or a process restart, with no coordinator running, through saved
   contacts and direct addresses, and run the same jobs.
3. **Restart on both sides.** The provider restarts mid-job and recovers an
   authoritative outcome from its own record under the same identity, with
   no second execution. A signed cancellation and the provider's work
   finishing are checked as separate outcomes.

**Gate 1, 2026-12-21: the functional part passed; strict isolation is
still open.** Between two owned computers, on Reploid `84a33159d` with the
fixture as updated in `63f97cfa1` ([`tests/fixtures/durable-room-relay.js`](../tests/fixtures/durable-room-relay.js),
`REPLOID_RELAY_BASE_URL` at a Node server on the host machine,
`REPLOID_ICE_SERVERS=none`, `REPLOID_EGRESS_ONLY=1`), 7 runs passed 21 of
21 journeys (a job completes; the requester's jobs service closes and
reopens mid-job and the job still completes; a job is cancelled). In the
last 4 runs, which log job and attempt ids, each of the 12 jobs was marked
running once and started once on the provider; the first 3 runs did not
log ids. Only host ICE candidates were gathered, the egress guard refused
nothing, and sampled sockets on both machines showed only loopback, the LAN
and the overlay network. Sampling and a fetch guard show no public traffic
was seen; they do not prove none was sent. Strict isolation needs outbound
traffic blocked, or every socket accounted for, on both machines.
Separately, on one machine with outbound traffic limited to loopback, a
requester process killed after a saved partial update and started again
recovered the same job and attempt, with one provider run (2A's check).

**Gate 3, 2026-12-21: passed on two owned computers, with the synthetic
Pack session (no model, no GPU).** On the Reploid `11e678e0f` runtime, with
the fixture's `submit` and `resume` roles added in `109e972aa` (the provider
with `REPLOID_PROVIDER_STATE`, the host with `REPLOID_HOST_STATE`, each job
held 20 s after its first update, Gate 1's local coordinator and functional
settings, so Gate 1's strict isolation is not implied),
each process was killed with SIGKILL after the first saved update and
started again from its own state, three runs in each of four orders:

| Order | Ending, each run | Signed receipt | Provider runs per job |
| --- | --- | --- | --- |
| provider killed and restarted, then the requester | failed: the provider stopped the job, settled | partial, failed | 1 |
| requester killed, provider killed, requester resumes, provider back 3.6 s later | failed: the provider stopped the job, settled | partial, failed | 1 |
| requester only | completed, output matches | partial, completed | 1 |
| requester only, cancelled on resume | cancelled, settled | partial, cancelled | 1, stopped early |

The restarted provider kept its identity, found the attempt in its journal,
did not run it again, and answered with its signed record; the requester
verified each ending before settling it. In the cancelled runs the provider
stayed up; its signed cancellation came when the synthetic session's hold,
which cannot be cut short, ended about 20 s after the first update, and the
run stopped there without completing. That shows an early stop on the
synthetic session only. Cancelling real GPU work, and how long its work
drains after a signed cancellation, is still open; a withdrawal from a
restarted provider's journal is covered by unit tests, not by a run here.
Only host ICE candidates were gathered, here and in Gate 2 below, and the egress guard
refused nothing. A restarted provider does not finish an interrupted job:
its record ends it as failed, and the requester may submit again.

**Gate 2, 2026-12-21: the provider-hosted part passed on two owned
computers, with the synthetic Pack session.** On Reploid `1e6f98592` with
`REPLOID_DIRECT=1`, no coordinator ran anywhere: the provider served its own
peer-room relay ([`server/pool/direct-room.js`](../server/pool/direct-room.js)) on a fixed address on the
LAN, and the host kept the provider's contact (key id, that relay, the
room) in its jobs folder ([`server/jobs/contacts.js`](../server/jobs/contacts.js)) and reached the
provider only through it, with no default room. The same four orders as
Gate 3 ran three times each, SIGKILL on both sides. A restarted provider
came back with an empty relay, the same key and its journal:

| Order | Ending, each run | Signed receipt | Provider runs per job |
| --- | --- | --- | --- |
| provider, then requester | failed: the provider stopped the job, settled | partial, failed | 1 |
| requester, then provider 3.6 s later | failed: the provider stopped the job, settled | partial, failed | 1 |
| requester only | completed, output matches | partial, completed | 1 |
| requester only, cancelled on resume | cancelled, settled | partial, cancelled | 1, stopped early |

While the provider was down, the requester asked again every 500 ms
under the same deadline, so the requester-first order took about 12 s
against 7 s with a coordinator. This shows no third machine and no
hosted service, not no rendezvous: signaling still uses a room, the
provider's own. A second round of twelve runs, with the commit that adds it,
started cold from saved contacts alone: a separate `pair` process saved the
contact and exited, and submit read the job's advert through that contact
([`openDurablePackJobs`](../server/jobs/compose.js)' `currentAdvert`), with the same endings and one
provider run per job. On `74c55ca47` that room also pushes a hint on a
WebSocket for each message, and its relay sequences start at the time; two
more rounds of the four orders across the same two computers, also started
cold from a saved contact, gave the same endings and receipts, with no errors
and host candidates only: provider then requester settled in 0.7 s (3.4 s
before), requester then provider in 7.8 to 8.1 s (12.4 s), requester only at
19.8 s and cancel on resume at 19.7 to 19.8 s, the held run. Still open: signaling with no room at all, a real
fleet with both clouds and the public internet blocked, and Gate 1's
strict isolation.

**The runnable entry, 2026-12-21.** Until now both sides existed only behind
the test fixture. [`reploid jobs`](native-participant.md#signed-jobs-between-paired-computers)
([command](../server/jobs/jobs-command.js), [composition](../server/jobs/paired-computers.js))
is the shipped one: a provider with its own room, a list of the requesters it
answers and a drain on stop, and a requester that pairs, submits, reads and
cancels. [Tests](../tests/integration/paired-jobs-cli.test.js) run it between
processes on one computer with the synthetic session: a requester killed
mid-job, a provider killed mid-job, a cancellation and a drain, one provider
run per job. The provider's room no longer needs Express or the coordinator, so
the npm package can carry it. Not shown: a real
model's answer, or a job cancelled while a GPU works on it. At `8928bd8c6` the
command ran between two owned computers, one providing its physical GPU:
pairing, the signed job, its signed failure and the drain worked, and Doppler
refused the model. ESM-2 35M, the one enabled model with a signed binding, is
qualified for browsers and not for a Node server, so `provide` now refuses it at
startup. A browser tab tried as the provider refused it too: the pinned Doppler
does not accept [the hashes in its manifest](native-participant.md#signed-jobs-between-paired-computers).
That proof stays open until a corrected model is signed, listed in the catalog and
qualified for the form that provides it.
