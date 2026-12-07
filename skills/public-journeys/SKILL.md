---
name: public-journeys
description: Run and record Reploid public-page journeys against a pinned build in a real browser, including click and time budgets, phone or peer requirements, and scenario evidence.
---

# Reploid Public-Page Journeys (Browser Integration Skill)

## Prerequisites

This skill runs the public-page procedures in [`journeys.json`](journeys.json) against a real browser.
What each journey must achieve is defined only in the
[journey catalogue](../../docs/critical-user-journeys.md): each procedure lists the catalogue
journeys it exercises (`journeys`), and each step lists the criteria it checks (`checks`, such
as `CHAT-01#7`, criterion 7 of CHAT-01). The procedure file owns only devices, scenarios, budgets
and steps; run evidence stays separate in `reports/public-journeys/runs.jsonl`, and
`reports/public-journeys/scoreboard.md` is generated from it. Before a run, read the procedure and
the cited criteria in the catalogue; judge each step against those criteria. Ensure you have a real browser (or physical phone paired as required by `PJ-05` / `PJ-06`) and the target Reploid URL and tested build `releaseSha` (7-40 hex characters; a run without a tested build SHA cannot record `status: "pass"`).

## Procedure

Every agent (browser-controlled or paired with a physical phone) reads the procedure,
its steps and click/time budgets from `journeys.json` and the cited criteria from the catalogue, executes them in a real browser
using visible UI labels (never brittle CSS selectors), and records structured results via
`scripts/record-public-journey-run.mjs`.

Run `node scripts/record-public-journey-run.mjs --list` to find the current
procedure IDs and the journeys each cites. Use `journeys.json` for the selected scenario's budgets
and the catalogue for its pass criteria.

### Execution Rules

1. **Drive the UI like a user:** click visible button text, labels, and accessible controls. Do
   not read internal JS globals to declare a pass if the user cannot see it on screen.
2. **Count every click/tap accurately:** record the exact number of user clicks/taps taken inside
   each journey (`clicks`), and measure wall-clock time from journey start to completion
   (`elapsedMs`). For `PJ-02` and `PJ-07`, also record `timeToFirstTokenMs` when available.
   The recorder uses `scenarioBudgets` where defined. Record a known scenario that misses its
   click or time budget as `fail`, even if it otherwise reaches the intended outcome.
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

### Recording Results & Updating the Scoreboard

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
  "evidenceLevel": "physical acceptance",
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

A `pass` counts only with a tested build `releaseSha` and the run's `evidenceLevel`: `source
integration` for a local or private-room run, `physical acceptance` for real devices on the deployed
page, `release qualified` only for a frozen release qualification. The scoreboard lists every
catalogue journey with its latest such pass; a journey with none is unverified.

Useful commands:
- Print/rebuild scoreboard: `node scripts/record-public-journey-run.mjs --summary`

## Validation

Confirm the recorder validates every `journeyId`, `status`, `clicks`, and `elapsedMs`
against `skills/public-journeys/journeys.json` without error, that `npm run verify:cuj-map`
accepts every journey and criterion the procedures cite, verify `PJ-07` sent no
prompt payload off-device while `Device Only` is selected, and confirm failure
screenshots are saved for any `fail` or visual discrepancy.

## Stop Conditions

- Stop and record `status: "blocked"` with a clear `failureReason` for any scenario
  whose required hardware or network conditions (such as a physical phone or separate
  serving computer for `PJ-05` / `PJ-06`) cannot be exercised in the current environment;
  never fake conditions or mark unrun scenarios as passing.
- Stop if `record-public-journey-run.mjs` rejects the run report schema or journey IDs.

## Outputs

Structured JSON run report, appended record in `reports/public-journeys/runs.jsonl`,
updated `reports/public-journeys/scoreboard.md`, and screenshot paths for any failures.

## Side Effects

Drives browser sessions against the target Reploid URL, appends run records to
`reports/public-journeys/runs.jsonl`, and rebuilds `reports/public-journeys/scoreboard.md`.
