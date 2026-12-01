import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_JOURNEYS_PATH,
  REPO_ROOT,
  appendRun,
  loadJourneys,
  validateRun,
} from '../../scripts/record-public-journey-run.mjs';

describe('Reploid public-page CUJ single source of truth', () => {
  it('defines all 7 public-page CUJs in journeys.json and references them in SKILL.md', () => {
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

    const skillMd = fs.readFileSync(path.join(REPO_ROOT, 'skills/public-journeys/SKILL.md'), 'utf8');
    for (const j of doc.journeys) {
      expect(j.name.length).toBeGreaterThan(0);
      expect(j.summary.length).toBeGreaterThan(0);
      expect(j.steps.length).toBeGreaterThanOrEqual(3);
      expect(j.assertions.length).toBeGreaterThanOrEqual(2);
      expect(j.scenarios.length).toBeGreaterThanOrEqual(2);
      expect(typeof j.budgets?.maxClicks).toBe('number');
      expect(typeof j.budgets?.maxElapsedMs).toBe('number');
      expect(skillMd).toContain(j.id);
    }
    expect(skillMd).toContain('scripts/record-public-journey-run.mjs');
  });

  it('rejects unknown journey IDs and missing required metrics', () => {
    const doc = loadJourneys(DEFAULT_JOURNEYS_PATH);
    const errors = validateRun(
      {
        runId: 'test-invalid',
        recordedAt: '2026-12-01T15:10:00Z',
        targetUrl: 'https://replo.id',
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
          device: 'physical-phone',
          results: [
            { journeyId: 'PJ-02', scenario: 'explicit-model-pick', status: 'pass', clicks: 2, elapsedMs: 7100 },
          ],
        },
        { reportsDir: tmpDir }
      );
      expect(out2.totalRuns).toBe(2);
      expect(out2.scoreboard).toMatch(/\| PJ-01 \| Join the mesh \| pass \(desktop, 421713111\) \| 1\/1 \| 0 \(<= 0\) \| 3\.2s/);
      expect(out2.scoreboard).toMatch(/\| PJ-02 \| Ask and get an answer \| pass \(physical-phone, 421713111\) \| 2\/2 \| 1\.5 \(<= 1\) \| 6\.5s/);
      expect(out2.scoreboard).toContain('2/3: default-model, explicit-model-pick');
      expect(out2.scoreboard).toMatch(/\| PJ-05 \| Download a model and use it here \| blocked \(desktop, 421713111\) \| 0\/1/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
