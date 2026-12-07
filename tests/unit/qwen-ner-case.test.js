import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
// New panel outputs come from the pinned runtime, not the one the saved record used.
import engine from '../../shared/config/doppler-package.json' with { type: 'json' };

const run = (name, ...args) => promisify(execFile)(process.execPath, ['tests/fixtures/qwen-ner/' + name + '.mjs', ...args]);
const recordFile = 'docs/evidence/qwen-ner/custody-record.json';

it('replays the saved Qwen transfer, rejects a damaged record and refuses substituted pilot-arm identities', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reploid-qwen-test-'));
  try {
    expect(JSON.parse((await run('verify', recordFile)).stdout)).toMatchObject({ verifiedBytes: 43346432, verifiedChunks: 166 });
    const proof = JSON.parse(await readFile(recordFile, 'utf8'));
    proof.record.receipt.attempts[0].response.signature = 'damaged';
    const badRecord = path.join(dir, 'damaged.json');
    await writeFile(badRecord, JSON.stringify(proof));
    await expect(run('verify', badRecord)).rejects.toThrow();
    const prompts = path.join(dir, 'prompts.jsonl');
    expect(JSON.parse((await run('panel', 'prompts', prompts)).stdout).prompts).toBe(32);
    // Scoring mechanics only. These deliberately empty synthetic outputs never leave the temporary directory.
    const rows = (await readFile(prompts, 'utf8')).trim().split('\n').map(line => {
      const { id, suite } = JSON.parse(line);
      return { id, suite, modelIdentity: proof.base.manifest, runtimeVersion: engine.version,
        adapterIdentities: [], text: '' };
    });
    const base = path.join(dir, 'base.jsonl'), candidate = path.join(dir, 'candidate.jsonl');
    const writeRows = file => writeFile(file, rows.map(row => JSON.stringify(row)).join('\n'));
    await writeRows(base);
    await expect(run('panel', 'score', base, base)).rejects.toThrow();
    for (const row of rows) row.adapterIdentities = [proof.adapter.tensorIdentity];
    await writeRows(candidate);
    expect(JSON.parse((await run('panel', 'score', base, candidate)).stdout).outcome).toBe('fail');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
