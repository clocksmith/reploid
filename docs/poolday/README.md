# Poolday specialist-route documents

This folder covers the older hosted coordinator and the research lane on the
specialist routes (`/ask`, `/compute`, `/records`, `/examples`,
`/experiments`). It does not describe the conversation product at `/`, which the
[glossary](../glossary.json#1-overview) defines along with the name Poolday, and
which the [product specification](../product-specification.json) governs. The
coordinator journeys were retired on 2026-11-26
([what moved where](../critical-user-journeys.json));
the code remains and is still served on the specialist routes.

| File | What it covers |
| --- | --- |
| [catscan.json](catscan.json) | Component charter for this folder |
| [claims-and-nonclaims.json](claims-and-nonclaims.json) | Claim pointer, nonclaims and network-value rejection conditions |
| [coordinator-protocol.doc.jsonl](coordinator-protocol.doc.jsonl) | Threat model, receipts, reputation, canaries and challenges, policy classes, agent API |
| [p2p-envelope-protocol.doc.jsonl](p2p-envelope-protocol.doc.jsonl) | Signed peer envelopes, relay delivery contract, fault matrix |
| [participation-identity-routing.json](participation-identity-routing.json) | Participation modes, device identity, route decision |
| [artifact-manifest.json](artifact-manifest.json) | Model and adapter custody, origins, delivery controls |
| [complete-pack-jobs.json](complete-pack-jobs.json) | Complete Pack jobs to one peer, including base model plus one signed adapter |
| [document-search.json](document-search.json) | Local document search and reviewed public tasks |
| [biological-sequence-lane.json](biological-sequence-lane.json) | Protein sequence workloads in the coordinator lane |
| [discovery-contract.json](discovery-contract.json) | Discovery Contract and its implemented subset (its `/room-1` page was removed 2026-12-11) |
| [../archive/room-1-pilot-charter.doc.jsonl](../archive/room-1-pilot-charter.doc.jsonl) | Archived Room-1 protein annotation adjudication pilot charter (inactive) |
| [receipt-backed-retrieval.doc.jsonl](receipt-backed-retrieval.doc.jsonl) | Retrieval and embedding direction for the research lane |
| [product-intent.json](product-intent.json) | Compatibility links only |
