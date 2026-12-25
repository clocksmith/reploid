import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_JOURNEYS_PATH,
  REPO_ROOT,
  appendRun,
  loadCatalogue,
  loadJourneys,
  renderScoreboard,
  validateRun,
} from '../../scripts/record-public-journey-run.mjs';

describe('Reploid public-page CUJ single source of truth', () => {
  it('defines the public-page CUJs and routes the skill to their canonical list', () => {
    const doc = loadJourneys(DEFAULT_JOURNEYS_PATH);
    expect(doc.journeys.map((j) => j.id)).toEqual([
      'PJ-01',
      'PJ-02',
      'PJ-03',
      'PJ-04',
      'PJ-05',
      'PJ-06',
      'PJ-07',
    ]);

    // Procedures cite catalogue journeys and criteria; acceptance prose lives only in the catalogue.
    const catalogue = loadCatalogue();
    for (const j of doc.journeys) {
      expect(j.name.length).toBeGreaterThan(0);
      expect(j).not.toHaveProperty('summary');
      expect(j).not.toHaveProperty('assertions');
      expect(j.journeys.length).toBeGreaterThan(0);
      for (const id of j.journeys) expect(catalogue.entries.get(id)?.kind).toMatch(/^(journey|shared|scenario)$/);
      expect(j.steps.length).toBeGreaterThanOrEqual(3);
      const checks = j.steps.flatMap(step => step.checks ?? []);
      expect(checks.length).toBeGreaterThan(0);
      for (const check of checks) {
        const [id, n] = check.split('#');
        expect(j.journeys).toContain(id);
        expect(Number(n)).toBeLessThanOrEqual(catalogue.entries.get(id).criteria);
      }
      expect(j.scenarios.length).toBeGreaterThanOrEqual(2);
      expect(typeof j.budgets?.maxClicks).toBe('number');
      expect(typeof j.budgets?.maxElapsedMs).toBe('number');
    }
    const skillMd = fs.readFileSync(path.join(REPO_ROOT, 'skills/public-journeys/SKILL.md'), 'utf8');
    expect(skillMd).toContain('[`journeys.json`](journeys.json)');
    expect(skillMd).toContain('node scripts/record-public-journey-run.mjs --list');
  });

  it('rejects unknown journey IDs, missing required metrics, and unattributed passing runs', () => {
    const doc = loadJourneys(DEFAULT_JOURNEYS_PATH);
    const errors = validateRun(
      {
        runId: 'test-invalid',
        recordedAt: '2026-12-01T15:10:00Z',
        targetUrl: 'https://replo.id',
        releaseSha: 'unknown',
        device: 'desktop',
        results: [
          { journeyId: 'PJ-99', scenario: 'x', status: 'pass', clicks: 0, elapsedMs: 1000 },
          { journeyId: 'PJ-02', scenario: 'default-model', status: 'pass', clicks: -1, elapsedMs: 500 },
          { journeyId: 'PJ-06', scenario: 'forced-disconnect', status: 'blocked' },
        ],
      },
      doc
    );
    expect(errors.some((e) => e.includes('PJ-99'))).toBe(true);
    expect(errors.some((e) => e.includes('clicks'))).toBe(true);
    expect(errors.some((e) => e.includes('failureReason'))).toBe(true);
    expect(errors.some((e) => e.includes('releaseSha'))).toBe(true);

    // Unrecorded releaseSha is allowed for failed or blocked observations, never passes.
    const observationErrors = validateRun(
      {
        runId: 'test-blocked',
        recordedAt: '2026-12-01T15:10:00Z',
        targetUrl: 'https://replo.id',
        releaseSha: 'unknown',
        device: 'desktop',
        results: [
          { journeyId: 'PJ-02', scenario: 'default-model', status: 'fail', clicks: 2, elapsedMs: 1500 },
          { journeyId: 'PJ-05', scenario: 'download-and-select', status: 'blocked', failureReason: 'No local storage headroom' },
        ],
      },
      doc
    );
    expect(observationErrors).toEqual([]);
  });

  it('never marks journeys passing on the scoreboard without a tested build SHA', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-pj-unverified-'));
    try {
      const out = appendRun(
        {
          runId: 'run-fail-only',
          recordedAt: '2026-12-01T15:10:00Z',
          targetUrl: 'https://replo.id',
          releaseSha: 'unknown',
          device: 'desktop',
          results: [
            { journeyId: 'PJ-02', scenario: 'default-model', status: 'fail', clicks: 1, elapsedMs: 5000 },
          ],
        },
        { reportsDir: tmpDir }
      );
      expect(out.scoreboard).toMatch(/\| PJ-02 \| Ask and get an answer \| fail \(desktop, unrecorded build\) \| 0\/1/);
      const doc = loadJourneys(DEFAULT_JOURNEYS_PATH);
      const rendered = renderScoreboard(doc, [{
        runId: 'historical-unknown',
        recordedAt: '2026-12-01T15:10:00Z',
        targetUrl: 'https://replo.id',
        releaseSha: 'unknown',
        device: 'desktop',
        results: [{ journeyId: 'PJ-01', scenario: 'fresh-profile', status: 'pass', clicks: 0, elapsedMs: 1200 }]
      }]);
      expect(rendered).toMatch(/\| PJ-01 \| Join the mesh \| unverified \(desktop, unrecorded build\) \| 0\/1 \|/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects invalid passes and leaves historical invalid passes out of coverage', () => {
    const doc = loadJourneys(DEFAULT_JOURNEYS_PATH);
    const run = {
      runId: 'invalid-passes',
      recordedAt: '2026-12-06T00:00:00Z',
      targetUrl: 'https://example.invalid',
      releaseSha: '421713111abc',
      evidenceLevel: 'physical acceptance',
      device: 'desktop',
      results: [
        { journeyId: 'PJ-01', scenario: 'undefined-scenario', status: 'pass', clicks: 0, elapsedMs: 1000 },
        { journeyId: 'PJ-01', scenario: 'returning-opt-out', status: 'pass', clicks: 1, elapsedMs: 1000 },
        { journeyId: 'PJ-01', scenario: 'fresh-profile', status: 'pass', clicks: 0, elapsedMs: 60001, effectiveStatus: 'pass' },
      ],
    };
    expect(validateRun(run, doc)).toEqual([
      expect.stringContaining('scenario'),
      expect.stringContaining('clicks'),
      expect.stringContaining('elapsedMs'),
    ]);
    expect(renderScoreboard(doc, [run])).toMatch(/\| PJ-01 \| Join the mesh \| unverified \(desktop, 421713111\) \| 0\/3 .*\| 0\/2 \|/);
  });

  it('records JSONL runs and builds an accurate scoreboard', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-pj-'));
    try {
      const out1 = appendRun(
        {
          runId: 'run-1',
          recordedAt: '2026-12-01T15:10:00Z',
          targetUrl: 'https://replo.id',
          releaseSha: '421713111abc',
          evidenceLevel: 'physical acceptance',
          device: 'desktop',
          results: [
            { journeyId: 'PJ-01', scenario: 'fresh-profile', status: 'pass', clicks: 0, elapsedMs: 3200 },
            { journeyId: 'PJ-02', scenario: 'default-model', status: 'pass', clicks: 1, elapsedMs: 5900, timeToFirstTokenMs: 1400 },
            { journeyId: 'PJ-05', scenario: 'unsupported-device-retains-files', status: 'blocked', failureReason: 'Requires physical phone' },
          ],
        },
        { reportsDir: tmpDir }
      );
      expect(out1.totalRuns).toBe(1);

      const out2 = appendRun(
        {
          runId: 'run-2',
          recordedAt: '2026-12-01T15:20:00Z',
          targetUrl: 'https://replo.id',
          releaseSha: '421713111abc',
          evidenceLevel: 'physical acceptance',
          device: 'physical-phone',
          results: [
            { journeyId: 'PJ-02', scenario: 'explicit-model-pick', status: 'pass', clicks: 2, elapsedMs: 7100 },
          ],
        },
        { reportsDir: tmpDir }
      );
      expect(out2.totalRuns).toBe(2);
      expect(out2.scoreboard).toMatch(/\| PJ-01 \| Join the mesh \| pass \(desktop, 421713111\) \| 1\/1 \| 0 \(<= 0\) \| 3\.2s/);
      expect(out2.scoreboard).toMatch(/\| PJ-02 \| Ask and get an answer \| pass \(physical-phone, 421713111\) \| 2\/2 \| 1\.5 \(<= 2\) \| 6\.5s/);
      expect(out2.scoreboard).toContain('2/3: default-model, explicit-model-pick');
      // Each catalogue journey reports its latest eligible receipt; one with none is unverified.
      expect(out2.scoreboard).toContain('| REQ-01 | Ask and continue without downloading model weights | PJ-01, PJ-02 | #6 #7 #8 #9 #10 #11 | physical acceptance · 421713111 · physical-phone · 2026-12-01 · PJ-02 explicit-model-pick |');
      expect(out2.scoreboard).toMatch(/\| REQ-02 \| Ask about a saved attachment \| none \| none \| unverified \|/);
      expect(out2.scoreboard).not.toMatch(/\| FIRST-0/);
      expect(out2.scoreboard).toMatch(/\| PJ-05 \| Download a model and use it here \| blocked \(desktop, 421713111\) \| 0\/1/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('requires an evidence level for a pass and counts no pass without one', () => {
    const doc = loadJourneys(DEFAULT_JOURNEYS_PATH);
    const run = {
      runId: 'no-level',
      recordedAt: '2026-12-06T00:00:00Z',
      targetUrl: 'https://replo.id',
      releaseSha: '421713111abc',
      device: 'desktop',
      results: [{ journeyId: 'PJ-04', scenario: doc.journeys[3].scenarios[0], status: 'pass', clicks: 0, elapsedMs: 1000 }],
    };
    expect(validateRun(run, doc)).toEqual([expect.stringContaining('evidenceLevel')]);
    expect(validateRun({ ...run, evidenceLevel: 'not shown' }, doc)).toContainEqual(expect.stringContaining('evidenceLevel "not shown"'));
    expect(renderScoreboard(doc, [run])).toMatch(/\| GIVE-06 \| See which computers are ready and what each offers \| PJ-01, PJ-04 \| [^|]+\| unverified \|/);
  });
});
