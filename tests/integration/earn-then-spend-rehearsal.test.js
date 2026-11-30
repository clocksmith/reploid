// @vitest-environment node
// The earn-then-spend rehearsal end to end: ledger, signaling and three fleet native hosts as separate processes over
// real WebRTC, with a scripted model. It needs the optional native WebRTC package, so a checkout installed without
// optional packages (as CI installs) skips it; run it locally before changing settlement or admission.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runEarnThenSpend } from '../../scripts/settlement/earn-then-spend.js';

const rtc = await import('@roamhq/wrtc').then(() => true, () => false);

describe.skipIf(!rtc)('earn, then spend what was earned (one-operator rehearsal)', () => {
  it('refuses A before it earns, credits A for serving B, debits exactly that for C, and refuses a second spend', async () => {
    const out = await fs.mkdtemp(path.join(os.tmpdir(), 'earn-then-spend-test-'));
    try {
      const report = await runEarnThenSpend({ out, print: () => {} });
      expect(report.steps.map(step => [step.name, step.ok])).toEqual([
        ['refused-before-earning', true], ['a-earns-serving-b', true], ['a-spends-earned-on-c', true], ['second-spend-refused', true]]);
      const [, earned, spent] = report.steps;
      expect(earned.outsider).toMatchObject({ ok: true, status: 'settled', debit: 24, payouts: { 'account-a': 24 }, hold: { basis: 'coordinator-signed', remaining: 0, byPublishedKey: true } });
      expect(spent.outsider).toMatchObject({ ok: true, status: 'settled', debit: 24, payouts: { 'account-c': 24 }, hold: { basis: 'coordinator-signed', remaining: 0, byPublishedKey: true } });
      expect(spent.accounts['account-a']).toEqual({ balance: 0, held: 0 });
    } finally { await fs.rm(out, { recursive: true, force: true }); }
  }, 120000);
});
