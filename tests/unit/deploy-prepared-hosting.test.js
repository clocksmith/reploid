// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

async function copyApiConfig(root) {
  await mkdir(path.join(root, 'shared/config'), { recursive: true });
  for (const file of ['hosted-api.js', 'hosted-api.json']) {
    await copyFile(path.resolve('shared/config', file), path.join(root, 'shared/config', file));
  }
}

// The fake checkout holds what the deploy reads and writes: the committed manifest and the Hosting output folder.
const PREPARE_CHECKOUT = "fs.mkdirSync('apps/poolday/config', {recursive:true}); fs.writeFileSync('apps/poolday/config/browser-bundle-manifest.json', JSON.stringify({bundleHash:'sha256:fixture'})); fs.mkdirSync('.firebase-hosting/reploid', {recursive:true});";
// Live /build.json answers with the record the deploy wrote into its checkout, as the published site would.
const SERVE_BUILD_RECORD = [
  "  if (String(url).endsWith('/build.json')) {",
  "    const dir = '.deployment-checkouts';",
  "    const release = fs.readdirSync(dir).find(name => fs.existsSync(dir + '/' + name + '/.firebase-hosting/reploid/build.json'));",
  "    return Response.json(JSON.parse(fs.readFileSync(dir + '/' + release + '/.firebase-hosting/reploid/build.json')));",
  "  }",
].join('\n');

describe('isolated deployment preparation', () => {
  for (const failPreparation of [false, true]) it(`prepares once for a Hosting-only publish; failure=${failPreparation}`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'reploid-deploy-routing-'));
    try {
      await copyApiConfig(root);
      await mkdir(path.join(root, 'scripts'));
      await mkdir(path.join(root, 'bin'));
      await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
      for (const file of ['deploy.js', 'deploy-revision.js', 'hosting-release-policy.js', 'build-record.js']) await copyFile(path.resolve('scripts', file), path.join(root, 'scripts', file));
      const config = await readFile(path.resolve('firebase.json'), 'utf8');
      expect(Object.keys(JSON.parse(config))).toEqual(['hosting']);
      await writeFile(path.join(root, 'firebase.json'), config);
      const command = `#!/usr/bin/env node
import fs from 'node:fs'; import path from 'node:path';
const command = path.basename(process.argv[1]), args = process.argv.slice(2);
const event = { command, args };
if (command === 'git') {
  if (args[0] === 'rev-parse') process.stdout.write('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\n');
  if (args.includes('checkout')) { fs.mkdirSync('packages/functions', {recursive:true}); fs.copyFileSync(process.env.FIXTURE_CONFIG, 'firebase.json'); ${PREPARE_CHECKOUT} }
}
if (command === 'firebase') {
  const config = JSON.parse(fs.readFileSync(args[args.indexOf('--config') + 1]));
  event.configKeys = Object.keys(config);
  event.predeploy = config.hosting.find(item => item.target === 'reploid').predeploy;
}
fs.appendFileSync(process.env.FIXTURE_TRACE, JSON.stringify(event) + '\\n');
if (command === 'npm' && args.join(' ') === 'run prepare:hosting' && process.env.FAIL_PREPARATION === '1') process.exit(7);
`;
      for (const name of ['git', 'npm', 'gcloud', 'firebase']) await writeFile(path.join(root, 'bin', name), command, { mode: 0o755 });
      const trace = path.join(root, 'trace.jsonl');
      await writeFile(path.join(root, 'mock.mjs'), ['import fs from "node:fs";', 'globalThis.fetch = async url => {', SERVE_BUILD_RECORD,
        '  throw new Error("unexpected request " + url);', '};'].join('\n'));
      const result = spawnSync(process.execPath, ['--import', './mock.mjs', 'scripts/deploy.js'], { cwd: root, encoding: 'utf8', timeout: 15000,
        env: { ...process.env, PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH,
          FIXTURE_CONFIG: path.join(root, 'firebase.json'), FIXTURE_TRACE: trace, FAIL_PREPARATION: failPreparation ? '1' : '0' } });
      const events = (await readFile(trace, 'utf8').catch(error => { throw new Error(result.stderr, { cause: error }); })).trim().split('\n').map(JSON.parse);
      expect(events.filter(row => row.command === 'npm' && row.args.join(' ') === 'run prepare:hosting'), result.stderr + JSON.stringify(events)).toHaveLength(1);
      expect(await readFile(path.join(root, 'firebase.json'), 'utf8')).toBe(config);
      if (failPreparation) {
        expect(result.status).toBe(1);
        expect(events.some(row => ['gcloud', 'firebase'].includes(row.command))).toBe(false);
      } else {
        expect(result.status, result.stderr).toBe(0);
        const prepared = events.findIndex(row => row.command === 'npm' && row.args.join(' ') === 'run prepare:hosting');
        expect(events.some(row => row.command === 'gcloud')).toBe(false);
        expect(events.findIndex(row => row.command === 'firebase')).toBeGreaterThan(prepared);
        const publish = events.find(row => row.command === 'firebase');
        expect(publish.configKeys).toEqual(['hosting']);
        expect(publish.args.slice(-3)).toEqual(['--only', 'hosting:reploid', '--non-interactive']);
        expect(events.find(row => row.command === 'firebase').predeploy).toBe('node scripts/package-hosting.js --check --require-build-record');
        expect(result.stdout).toContain('live-verified');
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  for (const scenario of ['pass', 'stale', 'coupled', 'backend-drift', 'without-pool', 'without-pool-coupled', 'without-pool-no-base']) {
    it('uses only Firebase Hosting and fails closed on ' + scenario, async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'reploid-hosting-routing-'));
      try {
        await copyApiConfig(root);
        await mkdir(path.join(root, 'scripts'));
        await mkdir(path.join(root, 'bin'));
        await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
        for (const file of ['deploy.js', 'deploy-revision.js', 'hosting-release-policy.js', 'build-record.js']) {
          await copyFile(path.resolve('scripts', file), path.join(root, 'scripts', file));
        }
        await copyFile('firebase.json', path.join(root, 'firebase.json'));
        await copyFile('apps/poolday/config/browser-bundle-manifest.json', path.join(root, 'manifest.json'));
        const mock = [
          "import fs from 'node:fs';",
          "let checks = 0;",
          "globalThis.fetch = async url => {",
          SERVE_BUILD_RECORD,
          // With the pool down, its check answers 503 and is counted: a release without the pool reads it never.
          "  if (url.pathname.includes('/pool/') && process.env.CASE.startsWith('without-pool')) {",
          "    fs.appendFileSync(process.env.FIXTURE_TRACE, JSON.stringify({command:'fetch',args:[url.pathname]})+'\\n');",
          "    return new Response('unavailable', { status: 503 });",
          "  }",
          "  if (url.pathname.includes('browser-bundle-manifest')) {",
          "    return Response.json(process.env.CASE === 'stale' ? {} : JSON.parse(fs.readFileSync('manifest.json')));",
          "  }",
          "  const sourceRevision = 'a'.repeat(40);",
          "  const platformRevision = ++checks === 2 && process.env.CASE === 'backend-drift' ? 'new' : 'original';",
          "  return Response.json({ ok:true, configVersion:'v1', configHash:'sha256:'+'b'.repeat(64),",
          "    release: {sourceRevision, sourceRevisionValid:true, image:'image:'+sourceRevision,",
          "      imageBoundToSourceRevision:true, runtimeBundleHash:'sha256:'+'c'.repeat(64), platformRevision} });",
          "};"
        ].join('\n');
        await writeFile(path.join(root, 'mock.mjs'), mock);
        const executable = [
          '#!/usr/bin/env node',
          "import fs from 'node:fs'; import path from 'node:path';",
          'const command = path.basename(process.argv[1]); const args = process.argv.slice(2);',
          "if (command === 'git') {",
          "  if (args[0] === 'rev-parse') console.log('b'.repeat(40));",
          "  if (args[0] === 'show') process.stdout.write(fs.readFileSync('manifest.json'));",
          "  if (args[0] === 'diff' && process.env.CASE.endsWith('coupled')) process.stdout.write('packages/reploid/src/chat/workspace.js\\0');",
          "  if (args.includes('checkout')) { fs.copyFileSync(process.env.FIXTURE_CONFIG, 'firebase.json'); " + PREPARE_CHECKOUT + " }",
          '}',
          "fs.appendFileSync(process.env.FIXTURE_TRACE, JSON.stringify({command,args})+'\\n');",
        ].join('\n');
        for (const file of ['git', 'npm', 'gcloud', 'firebase']) {
          await writeFile(path.join(root, 'bin', file), executable, { mode: 0o755 });
        }
        const trace = path.join(root, 'trace.jsonl');
        const deployArgs = { 'without-pool': ['--hosting-from', 'a'.repeat(40), '--without-pool'],
          'without-pool-coupled': ['--hosting-from', 'a'.repeat(40), '--without-pool'], 'without-pool-no-base': ['--without-pool'] }[scenario]
          ?? ['--hosting-from', 'a'.repeat(40)];
        const result = spawnSync(process.execPath, ['--import', './mock.mjs', 'scripts/deploy.js', ...deployArgs], {
          cwd: root, encoding: 'utf8', timeout: 15000,
          env: { ...process.env, PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH, CASE: scenario,
            FIXTURE_CONFIG: path.join(root, 'firebase.json'), FIXTURE_TRACE: trace }
        });
        const events = (await readFile(trace, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
        expect(events.some(event => event.command === 'gcloud')).toBe(false);
        const firebase = events.filter(event => event.command === 'firebase');
        if (scenario === 'without-pool') {
          expect(result.status, result.stderr).toBe(0);
          expect(firebase).toHaveLength(1);
          expect(events.filter(event => event.command === 'fetch')).toEqual([]);
          expect(events.some(event => event.args.includes('--without-pool') && event.args.includes('smoke:pool'))).toBe(true);
          expect(result.stdout).toContain('"pool":"unverified: not checked by this release"');
          expect(result.stdout).toContain('live-verified');
        } else if (scenario === 'pass') {
          expect(result.status, result.stderr).toBe(0);
          expect(firebase).toHaveLength(1);
          expect(firebase[0].args.slice(-3)).toEqual(['--only', 'hosting:reploid', '--non-interactive']);
          expect(events.filter(event => event.args[0] === 'ci')).toHaveLength(1);
          expect(events.some(event => event.args.includes('--baseline'))).toBe(true);
          expect(events.some(event => event.args.includes('--quick'))).toBe(true);
          expect(result.stdout).toContain('live-verified');
        } else {
          expect(result.status, result.stderr).toBe(1);
          expect(firebase).toHaveLength(0);
          expect(result.stderr).toMatch({
            stale: /does not match the live Hosting manifest/,
            coupled: /coordinated release required/,
            'backend-drift': /backend identity or config changed/,
            'without-pool-coupled': /coordinated release required/,
            'without-pool-no-base': /--without-pool needs --hosting-from/,
          }[scenario]);
        }
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }
});
