# Status records

Dated records in this folder are retained observations. They are not rewritten;
a later record or document says what changed. Current claim status lives in the
undated registries: [surface-claim-index.json](status/surface-claim-index.json),
[zero-critical-user-journeys.json](status/zero-critical-user-journeys.json) and
[x-critical-user-journeys.json](status/x-critical-user-journeys.json). The ESM-2 and
coordinator records below belong to the coordinator lane whose journeys were
[retired on 2026-11-26](critical-user-journeys.md).
[model-manifests/](status/model-manifests/) holds undated, content-addressed model manifests.

| Date | Record | What it records | Later or superseding record |
| --- | --- | --- | --- |
| 2026-08-02 | [esm2-35m-browser-protein-observation](status/esm2-35m-browser-protein-observation-2026-08-02.json) | One browser run of a frozen protein-sequence fixture | None |
| 2026-08-15 | [esm2-35m-poolday-browser-smoke](status/esm2-35m-poolday-browser-smoke-2026-08-15.json) | Dirty-worktree Chromium smoke run of the ESM-2 lane | None; not a clean-release qualification |
| 2026-08-15 | [esm2-35m-poolday-cached-shard-recovery-smoke](status/esm2-35m-poolday-cached-shard-recovery-smoke-2026-08-15.json) | Detection and refetch of a mutated cached shard | None |
| 2026-08-15 | [esm2-35m-poolday-cancellation-smoke](status/esm2-35m-poolday-cancellation-smoke-2026-08-15.json) | Cancellation discarding late output and publishing no receipt | None |
| 2026-08-15 | [esm2-35m-poolday-corruption-smoke](status/esm2-35m-poolday-corruption-smoke-2026-08-15.json) | Rejection of mutated manifest bytes before model load | None |
| 2026-08-15 | [esm2-35m-poolday-interruption-recovery-smoke](status/esm2-35m-poolday-interruption-recovery-smoke-2026-08-15.json) | Requester reload requiring an explicit retry or discard decision | None |
| 2026-08-15 | [esm2-35m-poolday-interruption-retry-smoke](status/esm2-35m-poolday-interruption-retry-smoke-2026-08-15.json) | Explicit retry after reload creating a distinct assignment | None |
| 2026-08-15 | [esm2-35m-poolday-stale-result-smoke](status/esm2-35m-poolday-stale-result-smoke-2026-08-15.json) | Rejection of a superseded result before receipt construction | None |
| 2026-08-23 | [poolday-clean-dual-host-release](status/poolday-clean-dual-host-release-2026-08-23.json) | Matching release identities on both hosting paths | None |
| 2026-08-23 | [change-passport-github-installation](status/change-passport-github-installation-2026-08-23.json) | Change Passport GitHub App installation on one repository | None |
| 2026-08-23 | [change-passport-github-least-privilege](status/change-passport-github-least-privilege-2026-08-23.json) | The App's least-privilege permission boundary | None |
| 2026-08-23 | [change-passport-github-authority-boundary](status/change-passport-github-authority-boundary-2026-08-23.json) | What the App may and may not decide | None |
| 2026-08-23 | [change-passport-github-external-installability](status/change-passport-github-external-installability-2026-08-23.json) | Why an outside adopter could not yet install the App | None |
| 2026-08-23 | [change-passport-live-github-dogfood](status/change-passport-live-github-dogfood-2026-08-23/) | One internal App-bound check through blocked, eligible and reopened states | None |
| 2026-08-23 | [rsi/visual-policy-rollback-identity](status/rsi/visual-policy-rollback-identity-2026-08-23/) | One internal improvement episode with rollback evidence | None |
| 2026-09-05 | [esm2-peer-pack](status/esm2-peer-pack-2026-09-05/README.md) | ESM-2 Pack rebuilt from complementary peers on one machine | None |
| 2026-09-05 | [esm2-pack-operation](status/esm2-pack-operation-2026-09-05/README.md) | Peer-owned Pack bytes through the shared operation interface | None |
| 2026-09-06 | [esm2-durable-peer](status/esm2-durable-peer-2026-09-06/README.md) | Durable parallel peer acquisition of ESM-2 | None |
| 2026-09-06 | [esm2-process-restart](status/esm2-process-restart-2026-09-06/README.md) | Model transfer recovered after a full browser restart | None |
| 2026-09-06 | [esm2-remote-operation](status/esm2-remote-operation-2026-09-06/README.md) | ESM-2 run on another browser over the common peer-job interface (job v1) | Later job versions below; current job schema is `peerJobs.schemas.job` in [`pool-config.json`](../shared/pool/pool-config.json) |
| 2026-09-06 | [esm2-durable-job](status/esm2-durable-job-2026-09-06/README.md) | Remote job result recovered after provider replacement (job v1) | Later job versions below |
| 2026-09-06 | [esm2-attempt-v2](status/esm2-attempt-v2-2026-09-06/README.md) | Numbered durable attempts (job v2) | [esm2-capability-plan](status/esm2-capability-plan-2026-09-06/README.md) (job v3) |
| 2026-09-06 | [esm2-capability-plan](status/esm2-capability-plan-2026-09-06/README.md) | Capability-planned job (job v3) | Current job schema is newer (v4 in `pool-config.json`) |
| 2026-09-06 | [document-search](status/document-search-2026-09-06/README.md) | Physical document search, 18 searches | Followed by [document-assistant](status/document-assistant-2026-09-06/README.md) |
| 2026-09-06 | [document-assistant](status/document-assistant-2026-09-06/README.md) | Search plus referenced answers, 24 searches and six answers | None |

The nine `2026-09-05` and `2026-09-06` records above other than
[esm2-peer-pack](status/esm2-peer-pack-2026-09-05/README.md) keep their README and `index.json` here.
Their episodes, archives and attachments left the tree on 2026-12-23, so links to those files and the two
document replay tests named in the READMEs work only at `867112b37`. To put a run's files back:

```sh
node scripts/restore-evidence.js docs/status/esm2-durable-job-2026-09-06
```

Historical `2026-09-05`–`2026-09-08` status bundles removed from the working tree in commit `f592bd2a6` (including `registry-audit`, `repository-repair`, `remote-adapter`, `qwen-adapter`, `ui-review`, `product-closure`, `doppler-060-release`, `document-answer-*`, `local-fallback-ui`, `zero-boot-boundaries`, and `closure-handoff`) remain retrievable at `f592bd2a6^`; the active Doppler pin is [`shared/config/doppler-package.json`](../shared/config/doppler-package.json).
