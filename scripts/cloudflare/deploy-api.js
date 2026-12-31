#!/usr/bin/env node
/**
 * Deploy reploid-api from a clean checkout of a pushed commit. The release identity the coordinator
 * reports at /pool/deployment/check is the commit, the Worker name bound to it, and the SHA-256 of
 * the exact bundle uploaded.
 *
 * Each deploy opens a ten-minute drain window (PEER_ROOMS_DRAIN_UNTIL): a room whose own object starts in it first
 * takes over the room's pending messages from the coordinator (server/cloudflare/catscan.json). Messages live two
 * minutes, so the window covers the switch with room to spare.
 *
 *   node scripts/cloudflare/deploy-api.js [--dry-run]
 */
import { execFileSync } from 'node:child_process';
import { API_WORKER_CONFIG, buildApiRuntimeBundleHash } from './api-bundle.js';

const dryRun = process.argv.includes('--dry-run');
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim();
const revision = run('git', ['rev-parse', 'HEAD']);
if (run('git', ['status', '--porcelain=v1', '--untracked-files=no'])) throw new Error('Deploy from a clean checkout');
if (!dryRun && !run('git', ['branch', '-r', '--contains', revision])) throw new Error(`${revision} is not on a remote branch`);
const bundleHash = buildApiRuntimeBundleHash();
const DRAIN_MS = 10 * 60 * 1000;
const drainUntil = new Date(Date.now() + DRAIN_MS).toISOString();
const vars = { REPLOID_RELEASE_SOURCE_REVISION: revision, REPLOID_RELEASE_IMAGE: `workers.dev/reploid-api:${revision}`, REPLOID_RUNTIME_BUNDLE_HASH: bundleHash,
  PEER_ROOMS_DRAIN_UNTIL: drainUntil };
console.log(JSON.stringify({ revision, bundleHash, drainUntil, dryRun }));
if (!dryRun) {
  execFileSync('npx', ['wrangler', 'deploy', '--config', API_WORKER_CONFIG, '--message', `reploid-api ${revision}`,
    ...Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`])], { stdio: 'inherit' });
}
