# Poolday Participation, Identity, and Routing

Poolday separates permission to use the network from permission to contribute
resources. The browser stores one participation profile with three modes:

| Mode | Allowed role |
|------|--------------|
| `request` | Submit inference requests |
| `contribute` | Advertise an eligible local Doppler runtime and execute assignments |
| `both` | Request and contribute under the same device root |

The signed profile also limits concurrent runs, output tokens, adapter-cache
space, artifact relay, result verification, and the bandwidth value used to
rank artifact transfers. Publisher and adapter-creation capabilities are off by
default and are not implied by contribution.

## Identity

The browser creates an ECDSA P-256 device root. IndexedDB-capable browsers store
the private key as a non-exportable `CryptoKey`; the explicit fallback is an
exportable local browser key and is labeled as weaker protection. The device
root signs short role delegations for requester, provider, publisher, and
verifier keys. Every delegation binds the active participation-profile hash.
The device root lives in one browser profile on one device. Clearing site data
or switching browsers creates a new root; there is no cross-device sync, and the
device root by itself makes no user-verification claim.

A user may bind the device root to a WebAuthn passkey. A fresh passkey assertion
then accompanies role delegation. This proves possession of a registered
credential and continuity with its prior activity. It does not prove one human,
prevent identity cloning before enrollment, or make Sybil identities expensive
by itself. Reputation, rate limits, attestations, and endorsements remain
separate controls.

Peer-room messages and hosted coordinator requests verify the same profile and
delegation contract. Claims are rejected when the role key, role identifier,
device root, capability, profile hash, or advertised limits disagree.

## Artifact authority

Reploid does not decide that an adapter is good enough to use. The split of
authority and the evidence an adapter needs before it becomes routable are in
[Trained adapter promotion](../trained-adapter-promotion.md#authority).
Revocation removes an adapter from routing without rewriting prior receipts.

## Route decision

Routing first rejects incompatible candidates, then ranks the remainder. The
order is:

1. Exact model, manifest, runtime, backend, workload, and adapter identity.
2. Valid peer signature, participation proof, runtime profile, and policy.
3. Signed token, concurrency, and adapter-storage limits.
4. Active adapter, verified cache, then fetchable adapter.
5. Capacity, evidence history, transfer duration, expected latency, point cost,
   and a deterministic tie-break.

The route decision records every candidate, rejection reasons, selected
providers, and artifact source. Its hash is bound into each assignment,
adapter-acquisition record, peer transfer, and inference receipt. A receipt with
a different route hash cannot enter agreement.

### Answer priority across route types

The list above describes the existing provider and artifact ordering. The common
answer objective below is the target for comparing an eligible whole-model route
with an eligible split route, not a claim that the current choosers do so.

First filter by the selected model and adapter, task quality, authorized
recipients, live capacity, memory, and the signed maximum charge. With no
spending permission, only free routes qualify. For a paid route, a missing or
expired quote is not zero. A pinned model or adapter is never substituted.
An automatic model choice starts with an eligible base model; an adapter is
not selected automatically without task-specific evidence and policy.

For the same request and deadline, minimize:

```text
expected seconds spent through completion, authorized fallback or deadline
+ seconds per credit × expected net credits charged
+ missed-answer penalty × probability of no usable answer by the deadline
```

Count queue time, missing artifact transfer, preparation, inference and
network time on the authorized execution path. Include retries only when
that path actually permits them. A fleet replacement requires an explicit
retry; do not price an automatic replacement into the current attempt. Use the existing
whole-model [observations](../../apps/poolday/host/route-preference.js) and
[split estimates](../../packages/reploid/src/mesh/partitions/partition-route-ranking.js)
rather than a new scheduler. Compare remaining work: an active adapter saves
loading, a cached adapter saves transfer, and a fetchable adapter adds both.
Track time to first output separately. Use the fleet requester's
[charge ceiling](../../server/fleet/requester.js) to check eligibility before
reserving anything, and its quote and settlement terms to estimate net
charges, not reserved credits or provider-advertised points. Under the same
terms and output cap, splitting the provider payout does not make the
request cheaper. Treat missing timing or reliability data as an estimate with
declared defaults, not a measurement.

The existing Answer priority choices supply the preference: Balanced weighs
time, reliability and credits; Faster prioritizes elapsed time within the
same hard limits; More reliable gives missed answers more weight. Policy
owns the defaults, not the UI. Break near ties by lower expected charge,
then stable route identity. Ranking never authorizes a new recipient,
reserves funds or moves an active attempt. Quality is an eligibility gate
for a fixed model and adapter. In Auto, any alternative model must meet
the applicable [answer-quality policy](../product-specification.md#4-consumer-utility).

## Pieces, partitions and routes

Stored model pieces, split computation and replicas are defined in the
[glossary](../glossary.md#terms-used-in-code). Which routes run a whole model on
one computer and which split it across stages is in the product specification's
[route table](../product-specification.md#5-contribution-and-execution).
Adapter chunks have a verified peer-transfer path.
