# Independence runs

Dated runs behind the [independence checklist](../../deco-only-cutover.json), newest first, as they were written at the
time. The checklist holds the current state of each gate.

## Browser guests on a second computer over an owned LAN, 2026-12-29

One Linux computer ran the WebGPU Node server on AMD RDNA 3 and the paired
owner in Chrome 146.0.7680.177. A second Linux computer ran the guests in
separate Chromium 145.0.7632.6 contexts. Both browsers had GPU use disabled.
The owner created two invitations and revoked one through the browser.
The pairing and guest links used unmodified fragments, an empty query and
no WebSocket shim. The browser harness blocked external HTTP requests.

An SSH reverse forward (`ssh -R`) carried HTTP and signaling to provide a
loopback secure context. WebRTC carried the prompts and answers separately
over UDP. Guest 1 had a direct LAN IPv4 host pair at 2 ms round trip.
Guest 2's observations included a LAN IPv4 host pair at 4 ms and an IPv6
overlay pair at 3 ms. The test disabled local address hiding in the guest
browser to inspect candidate pairs. It did not test phone cameras, mobile
Safari, cellular links or TURN traversal across public networks.

| Check | Observation |
| --- | --- |
| First response | Guest 1 received 491 for 17 times 23 in 1.9 s (4 tokens). The correct product is 391. This test measured delivery. |
| Reuse | A fresh browser context received an explicit refusal in 1.39 s. |
| Overlap | Requests started 150 ms apart. Guest 1 received the count through 12 in 1.4 s (38 tokens). Guest 2 received Lisbon in 1.1 s (2 tokens). No cross-talk was observed. |
| Revocation | The owner revoked Guest 1 during generation. The admitted turn completed with 230 tokens and settled once in SQLite 2,866 ms after revocation. All three admitted requests for this invite had one settlement each. |
| Next request | The revoked guest's test prompt was absent from the host log and signaling frames. SQLite had no fourth request for that invite. Guest 2 received Oslo in 0.7 s (2 tokens) and the owner received 42 in 1.0 s (3 tokens). |

**Reproduction pins and private evidence digests (Pack 14)**

- Reploid commit `4c7fd4df027db4bab8c07c5b4b1724ec7f62028a`, tree `8b86c7bbf291f0bb15a217eb444ce4545f60d59e`.
- Model `qwen-3-5-0-8b-q4k-ef16-af32-vf16`, catalog manifest SHA-256 `cdda7ddc748f581e3c79b5067fc8647a20d43c7030644e0c48b1560a1ac30d7d`.
- Signaling change manifest SHA-256 `fd8c3b4260bd756cc54699a7eee5db5e1be6400a9f6916dd1289e8bd40ed236c`.
- Report SHA-256 `637576005fce08a4c3020daef5f5896c36d1a743edbd563fe22201cc573ba016`, 12-file manifest SHA-256 `0efbb44c6242fa3fd3d1ffe99175b7973aad7324e41aa51c5b9795c7dd965236`.

## Three-stage 27B answer with signaling down, 2026-12-29

On `a4774a772`, Suby, Venus and Pluto ran `split 27b --plan three` with a
signaling address that refused connections. Signed [introductions](../../native-participant.json#your-own-computers-while-discovery-is-down)
used loopback endpoints and SSH forwards. All three stages reported direct,
authenticated WebRTC connections. `--no-relay` disabled TURN. Built-in STUN
remained available.

The requester on Suby found three ready stages. One answer gave both 272
and Madrid in 61.078 s. All reservations settled. The
[run record](../../../reports/fleet-split/20261229/suby-venus-pluto-introductions-27b.json)
lists the 16,994,352,128 bytes assigned across the three existing stage
directories. Suby also held stage 0 in its own directory. The requester's
default model directory was empty after teardown.

## The runnable entry

**The runnable entry, 2026-12-21.** Until now both sides existed only behind
the test fixture. [`reploid jobs`](../../native-participant.json#signed-jobs-between-paired-computers)
([command](../../../server/jobs/jobs-command.js), [composition](../../../server/jobs/paired-computers.js))
is the shipped one: a provider with its own room, a list of the requesters it
answers and a drain on stop, and a requester that pairs, submits, reads and
cancels. [Tests](../../../tests/integration/paired-jobs-cli.test.js) run it between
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
does not accept [the hashes in its manifest](../../native-participant.json#signed-jobs-between-paired-computers).
That proof stays open until a corrected model is signed, listed in the catalog and
qualified for the form that provides it.

## Gate 2: no rendezvous at all

**Gate 2, 2026-12-21: the provider-hosted part passed on two owned
computers, with the synthetic Pack session.** On Reploid `1e6f98592` with
`REPLOID_DIRECT=1`, no coordinator ran anywhere: the provider served its own
peer-room relay ([`server/pool/direct-room.js`](https://github.com/clocksmith/reploid/blob/1e6f98592/server/pool/direct-room.js)) on a fixed address on the
LAN, and the host kept the provider's contact (key id, that relay, the
room) in its jobs folder ([`server/jobs/contacts.js`](../../../server/jobs/contacts.js)) and reached the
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
([`openDurablePackJobs`](../../../server/jobs/compose.js)' `currentAdvert`), with the same endings and one
provider run per job. On `74c55ca47` that room also pushes a hint on a
WebSocket for each message, and its relay sequences start at the time; two
more rounds of the four orders across the same two computers, also started
cold from a saved contact, gave the same endings and receipts, with no errors
and host candidates only: provider then requester settled in 0.7 s (3.4 s
before), requester then provider in 7.8 to 8.1 s (12.4 s), requester only at
19.8 s and cancel on resume at 19.7 to 19.8 s, the held run.

**Gate 2, 2026-12-22: passed with no room at all on two owned computers, with
the synthetic Pack session (no model, no GPU).** On Reploid `39d553aac`, two
`reploid jobs` processes ([the fixture](../../../tests/fixtures/paired-jobs-cli.js)) ran on two
computers of one LAN, the provider on Linux and the requester on macOS. The
requester knew only the provider's key id and address, saved by a separate
`pair` process. Three runs in each of the four orders, each job held after its
first update, SIGKILL on the processes named:

| Order | Ending, each run | Signed receipt | Provider runs per job | From the kill to the end |
| --- | --- | --- | --- | --- |
| provider, then requester | failed: the provider stopped the job, settled | partial, failed | 1 | 2.7 to 3.7 s |
| requester, then provider 3.6 s later | failed: the provider stopped the job, settled | partial, failed | 1 | 5.0 to 5.4 s |
| requester only | completed | partial, completed | 1 | 2.5 to 2.9 s, held 1.5 s of it |
| requester only, cancelled on resume | cancelled, settled | partial, cancelled | 1, stopped early | 1.8 to 2.0 s |

In every run the provider answered a room's message path with 404, and both
sides gathered host addresses only and asked for no other origin (the fixture
refuses and reports any other `fetch`). A restarted provider had the same link.
At the first update, every TCP connection of the provider went to the
requester's computer; UDP was not observed from outside the process, and the
internet was reachable. Still open: a real fleet with both clouds and the public
internet blocked, and Gate 1's strict isolation.

## Gate 3: restart on both sides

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

## Gate 1: a local coordinator, no public traffic

**Gate 1, 2026-12-22: every socket accounted for on both machines; nothing was
sent outside, and the gate's own words are not met.** On Reploid `1ea03e42c`,
between two owned Linux computers, with the synthetic Pack session (no model, no
GPU): the coordinator (`server/proxy.js`) and the requesters on one, the
providers on the other, with the settings of the run below. `strace` followed all
ten processes from their first instruction and recorded every network call and
every write to a socket. `io_uring`, which `strace` cannot see into, was
refused to them, so nothing could go around it.

- Three pairs ran the three journeys side by side, 9 of 9 as expected, and a
  requester process killed after its first update (SIGKILL) recovered its job when
  started again. The providers started each of the 10 jobs once.
- Every address a process exchanged data with belongs to one of the two computers.
  No name server was asked.
- **The exception.** Each of the nine processes that use WebRTC, 3 to 12 times,
  points a UDP socket at the public address `8.8.8.8`, reads which local address
  the system would use, and closes it. Nothing was sent on any of these sockets. It
  tries the same with an IPv6 address, and here the system had no route. This is
  in the native WebRTC library, and we know of no setting that turns it off. The
  coordinator does not do it.

The gate says the processes "open no socket outside loopback, the LAN and the
owned overlay network", so it stays open. Two earlier traced runs the same day
gave the same endings and the same exception; they left `io_uring` in use.
macOS was not traced: it has no such tool without administrator rights.

**Gate 1, 2026-12-21: the functional part passed; strict isolation is
still open.** Between two owned computers, on Reploid `84a33159d` with the
fixture as updated in `63f97cfa1` ([`tests/fixtures/durable-room-relay.js`](../../../tests/fixtures/durable-room-relay.js),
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
