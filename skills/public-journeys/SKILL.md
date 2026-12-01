---
name: public-journeys
description: Run and record Reploid's seven public-page critical user journeys (PJ-01 through PJ-07) as natural-language browser integration tests, tracking pass/fail, click counts, elapsed time, and scenario coverage.
---

# Reploid Public-Page Journeys (Browser Integration Skill)

This skill is the executable browser-test front end for Reploid's single source of truth:
[`journeys.json`](journeys.json).

Every agent (browser-controlled or paired with a physical phone) reads the exact journey list,
steps, assertions, and click/time budgets from `journeys.json`, executes them in a real browser
using visible UI labels (never brittle CSS selectors), and records structured results via
`scripts/record-public-journey-run.mjs`.

## The Seven Journeys

| ID | Journey | Default budget | Scenarios |
| --- | --- | --- | --- |
| `PJ-01` | Join the mesh | 0 clicks, <= 60s | `fresh-profile`, `returning-opt-out` |
| `PJ-02` | Ask and get an answer | 1 click (Send), <= 60s | `default-model`, `explicit-model-pick`, `unavailable-model-pick` |
| `PJ-03` | Contribute | <= 6 clicks, <= 60s | `fresh-defaults`, `independent-toggles`, `pause-all-then-ask`, `dual-offer-counters` |
| `PJ-04` | Inspect the mesh | <= 2 clicks, <= 30s | `inspect-roster`, `single-card-dual-offer`, `ask-without-inspect` |
| `PJ-05` | Download a model and use it here | <= 4 clicks, <= 300s | `download-and-select`, `unsupported-device-retains-files` |
| `PJ-06` | Keep working through an interruption | <= 3 clicks, <= 60s | `stop-mid-response`, `reload-mid-conversation`, `forced-disconnect-same-vs-different-recipient` |
| `PJ-07` | Keep this conversation on my device | <= 2 clicks, <= 30s | `device-only-no-local-model`, `device-only-with-local-model` |

Read `journeys.json` before starting a run so you always follow the current canonical wording,
steps, and assertions.

## Execution Rules

1. **Drive the UI like a user:** click visible button text, labels, and accessible controls. Do
   not read internal JS globals to declare a pass if the user cannot see it on screen.
2. **Count every click/tap accurately:** record the exact number of user clicks/taps taken inside
   each journey (`clicks`), and measure wall-clock time from journey start to completion
   (`elapsedMs`). For `PJ-02` and `PJ-07`, also record `timeToFirstTokenMs` when available.
3. **Never fake hardware or network conditions:**
   - `PJ-05` (`unsupported-device-retains-files`) and `PJ-06`
     (`forced-disconnect-same-vs-different-recipient`) require a physical phone and/or a separate
     serving computer when testing release readiness. If a scenario cannot be exercised in the
     current environment, record `status: "blocked"` with a clear `failureReason` instead of
     pretending it passed.
4. **Verify network privacy on `PJ-07`:** confirm in the browser network tab (or request log)
   that no prompt payload is sent off-device while `Device Only` is selected.
5. **Capture evidence on failures:** save a screenshot path in `screenshots` for any `fail` or
   visual discrepancy.

## Recording Results & Updating the Scoreboard

After running one or more journeys, write a JSON run report and feed it to the recorder:

```bash
node scripts/record-public-journey-run.mjs --record /path/to/run.json
```

Run JSON shape:

```json
{
  "runId": "2026-12-01T15:10:00Z-desktop",
  "recordedAt": "2026-12-01T15:10:00Z",
  "targetUrl": "https://replo.id",
  "releaseSha": "421713111",
  "device": "desktop",
  "browser": "Chrome 131",
  "runner": "agent-browser",
  "results": [
    {
      "journeyId": "PJ-01",
      "scenario": "fresh-profile",
      "status": "pass",
      "clicks": 0,
      "elapsedMs": 4200,
      "notes": "Discovered 6 ready computers automatically."
    }
  ]
}
```

The recorder validates every `journeyId`, `status`, `clicks`, and `elapsedMs` against
`skills/public-journeys/journeys.json`, appends the run to `reports/public-journeys/runs.jsonl`,
and rebuilds `reports/public-journeys/scoreboard.md` with per-journey pass rates, click budgets,
elapsed-time percentiles, and scenario coverage.

Useful commands:
- List canonical journeys: `node scripts/record-public-journey-run.mjs --list`
- Print/rebuild scoreboard: `node scripts/record-public-journey-run.mjs --summary`
