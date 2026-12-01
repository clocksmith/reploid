/** Reproduce the content digest reported by the hosted coordinator release. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const API_WORKER_CONFIG = 'deploy/cloudflare/wrangler.api.jsonc';

export function buildApiRuntimeBundleHash() {
  const outdir = mkdtempSync(path.join(tmpdir(), 'reploid-api-'));
  try {
    execFileSync('npx', ['wrangler', 'deploy', '--config', API_WORKER_CONFIG, '--dry-run', '--outdir', outdir],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    return 'sha256:' + createHash('sha256').update(readFileSync(path.join(outdir, 'index.js'))).digest('hex');
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}
