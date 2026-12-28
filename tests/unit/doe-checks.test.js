// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { observeDriver } from '../../server/checks/doe-driver.js';
import { doeSteps } from '../../server/checks/doe-suite.js';
import { stageDoeBinaries } from '../../server/checks/doe-workspace.js';
import { judgeCheck } from '../../server/checks/check-verdict.js';
import { checkedSuite, checkedSuites, policyHash } from '../../server/checks/suites.js';

const { fawn } = checkedSuites(JSON.parse(readFileSync('docs/examples/fawn-gpu-suites.json', 'utf8')));
const policy = fawn.suites.doe;
const hash = text => createHash('sha256').update(text).digest('hex');

it('binds the ordered readbacks, hardware routes and binary pins into one provider policy', () => {
  expect(policy.doe.commit).toBe('78c34c5e8fc34f3caaed58726423f40a8e23abaa');
  expect(policyHash(fawn, policy)).toBe('sha256:0d4c61e5568b272c76e220264b24abaca73bf920e2b337ead5c2938b8fe45326');
  for (const change of [
    p => { p.steps[1][2] = 'vulkan-software'; }, p => p.steps.pop(), p => p.doe.hashes.pop(),
    p => { p.doe.prebuilt['win32-x64'].file = '../other.node'; }, p => { delete p.doe.prebuilt['win32-x64'].dxcompiler; },
    p => { p.doe.prebuilt['linux-arm64'].sha256 = ''; }, p => { p.gpu = false; }, p => { delete p.doe; }
  ]) {
    const altered = structuredClone(policy);
    change(altered);
    expect(() => checkedSuite('doe', altered)).toThrow();
  }
});

it('counts only accepted driver work and leaves a lost device below the completion threshold', async () => {
  const counts = { submitted: 0, finished: 0 }, seen = [];
  const driver = {
    submit(buffers) { if (buffers[0] === 'bad') throw Error('rejected'); },
    onSubmittedWorkDone() { return counts.submitted === 1 ? Promise.resolve() : Promise.reject(Error('device lost')); }
  };
  observeDriver(driver, counts, value => seen.push({ ...value }));
  driver.submit([]);
  expect(() => driver.submit(['bad'])).toThrow('rejected');
  driver.submit(['valid']);
  driver.submit(['lost']);
  await Promise.resolve();
  expect(seen).toEqual([{ submitted: 1, finished: 0 }, { submitted: 2, finished: 0 }, { submitted: 2, finished: 1 }]);
});

it('refuses an unpinned build or wrong binary before making the addon available to a test', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'doe-stage-'));
  try {
    const key = process.platform + '-' + process.arch;
    const pin = policy.doe.prebuilt['linux-x64'];
    await fs.mkdir(path.join(root, 'doe'));
    await fs.writeFile(path.join(root, 'doe', pin.file), 'other');
    await expect(stageDoeBinaries(root, root, {})).rejects.toThrow('No approved');
    await expect(stageDoeBinaries(root, root, { [key]: pin })).rejects.toThrow('binary digest');
    expect(await fs.readdir(path.join(root, 'runtime/js/build', key))).toEqual([]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

function sample(windows = true) {
  const backend = windows ? 'd3d12' : 'vulkan', scope = backend + '-hardware';
  const os = windows ? 'windows' : 'linux', arch = windows ? 'x64' : 'arm64';
  const vendor = windows ? 'intel' : 'nvidia', description = windows ? 'Intel(R) Arc(TM) 140V GPU (8GB)' : 'NVIDIA Tegra Orin (nvgpu)';
  const device = windows ? 'intel-r-arc-tm-140v-gpu-8gb-' : 'nvidia-tegra-orin-nvgpu-';
  const computer = { os, arch, gpus: [{ backend, adapters: [{ vendor, device, description: 'driver', architecture: 'gpu' }] }] };
  const doe = structuredClone(policy.doe), binary = doe.prebuilt[windows ? 'win32-x64' : 'linux-arm64'];
  const commands = doeSteps(backend);
  const processes = [9, 4, 2].map((work, i) => ({
    runtime: 'doe', script: commands[i + 1].find(arg => arg.endsWith('.js')), exit: 0, said: [], binary: { ...binary },
    submitted: work, finished: work, adapters: [{ backend, fallback: false, adapter: { vendor, description, architecture: '', device: '0x1234' } }]
  }));
  const parts = ['current ' + backend + ': /build/' + binary.file, JSON.stringify({ scope, adapter: description, digests: doe.digests }),
    JSON.stringify({ provider: scope, adapter: {}, bytesChecked: 4096, hashes: doe.hashes }),
    'TAP version 13\nok 1 - a\nok 2 - b\nok 3 - c\n1..3\n# tests 3\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0'];
  let tail = '';
  const steps = commands.map((args, i) => {
    const outputStart = Buffer.byteLength(tail);
    tail += parts[i] + '\r\n';
    return { command: args.join(' '), ended: 0, outputStart };
  });
  return { steps, doe, computer, backend, commit: doe.commit, processes, skipped: 0,
    log: { bytes: Buffer.byteLength(tail), sha256: hash(tail), tail } };
}

it('requires three complete Doe processes, the same binary and the probed physical device', () => {
  expect(judgeCheck(sample()).outcome).toBe('passed');
  expect(judgeCheck(sample(false)).outcome).toBe('passed');
  const linux = sample(false);
  linux.computer.arch = 'x64';
  for (const row of linux.processes) row.binary = { ...linux.doe.prebuilt['linux-x64'] };
  expect(judgeCheck(linux).outcome).toBe('passed');
  for (const row of linux.processes) row.binary.file = 'doe-js-vulkan-0000000000000000.node';
  expect(judgeCheck(linux).reasons).toContain('Unverified Doe library');
  delete linux.doe.prebuilt['linux-x64'];
  expect(judgeCheck(linux).outcome).toBe('unverified');
  for (const change of [
    e => e.processes.pop(), e => { e.processes[0].runtime = 'dawn'; }, e => { e.processes[1].finished--; },
    e => { e.processes[1].submitted++; }, e => { e.processes[2].exit = null; }, e => { e.processes[0].binary.sha256 = hash('other'); },
    e => { for (const row of e.processes) row.binary.dxcompiler = hash('other'); }, e => { e.commit = 'b'.repeat(40); },
    e => { e.processes[0].adapters[0].fallback = true; }, e => { e.processes[1].adapters[0].backend = 'vulkan'; },
    e => { e.processes[2].adapters[0].adapter.device = 'WARP'; }, e => { e.computer.gpus[0].adapters[0].device = 'intel-other'; },
    e => { e.steps[1].outputStart = 0; }, e => { e.skipped++; }, e => { e.log.bytes++; }
  ]) {
    const evidence = sample();
    change(evidence);
    expect(judgeCheck(evidence).outcome).toBe('unverified');
  }
});

it('rejudges readbacks and TAP even if a provider supplies new, consistent output hashes', () => {
  for (const [from, to] of [[policy.doe.digests[8], hash('bad')], [policy.doe.hashes[0], hash('bad')], ['4096', '1024'],
    ['# pass 3', '# pass 2'], ['# skipped 0', '# skipped 1'], ['ok 1 - a', 'ok 1 # SKIP'], ['d3d12-hardware', 'd3d12-software']]) {
    const evidence = sample(), { log } = evidence;
    log.tail = log.tail.replace(from, to);
    log.sha256 = hash(log.tail);
    log.bytes = Buffer.byteLength(log.tail);
    expect(judgeCheck(evidence).outcome).toBe('unverified');
  }
});
