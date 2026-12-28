/** Doe uses its own Node-API transport. Its three hardware tests have fixed output and work requirements. */
import { createHash } from 'node:crypto';
import { isPhysicalGpu } from './check-adapter.js';
import { hasExactly, isCommit, isObject, requireCheck } from './check-messages.js';

const PARITY = 'runtime/js/compute-parity.js';
const RANGES = 'runtime/js/tests/compute-binding-ranges.js';
const PIPELINES = 'runtime/js/gpu-pipelines-at-once.test.js';
const WORK = [[PARITY, 9], [RANGES, 4], [PIPELINES, 2]];
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hashes = (list, count) => Array.isArray(list) && list.length === count && list.every(digest);

// Expand only the two literal hardware routes. The plan binds both the common template and each slot's backend.
export function doeSteps(backend) {
  return [
    ['node', 'runtime/js/build-host-library.js'],
    ['node', PARITY, backend + '-hardware'],
    ['node', RANGES, backend + '-hardware'],
    ['node', '--test', '--test-reporter=tap', PIPELINES]
  ];
}

function binaryFor(binary, backend) {
  const windows = backend === 'd3d12';
  return hasExactly(binary, windows ? ['file', 'sha256', 'dxcompiler'] : ['file', 'sha256'])
    && typeof binary.file === 'string' && (windows ? /^doe-js-d3d12-[a-f0-9]{16}\.node$/ : /^doe-js-vulkan-[a-f0-9]{16}\.node$/).test(binary.file)
    && digest(binary.sha256) && (!windows || digest(binary.dxcompiler));
}

export function checkDoeSuite({ doe, steps, checked, gpu, inventory, doppler }) {
  requireCheck(gpu && checked.length === 0 && !inventory && !doppler && same(steps, doeSteps('{backend}'))
    && hasExactly(doe, ['commit', 'prebuilt', 'digests', 'hashes']) && isCommit(doe.commit)
    && hashes(doe.digests, 9) && hashes(doe.hashes, 4), 'invalid Doe hardware suite');
  requireCheck(isObject(doe.prebuilt) && Object.keys(doe.prebuilt).length > 0
    && Object.entries(doe.prebuilt).every(([key, pin]) => ['linux-x64', 'linux-arm64', 'win32-x64'].includes(key)
      && binaryFor(pin, key === 'win32-x64' ? 'd3d12' : 'vulkan')), 'invalid Doe binary pins');
}

export function doeTarget(os, arch, backend) {
  if (os === 'windows' && arch === 'x64' && backend === 'd3d12') return 'win32-x64';
  if (os === 'linux' && ['arm64', 'x64'].includes(arch) && backend === 'vulkan') return 'linux-' + arch;
  return null;
}

// Dawn names the physical device with a slug. Doe supplies the driver's original name in description.
// Compare the whole name and vendor. An architecture or vendor alone cannot identify a device.
const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function onDevice(item, backend, gpus) {
  const { adapter, fallback } = item;
  if (item.backend !== backend || !isPhysicalGpu(adapter, fallback) || typeof adapter.description !== 'string') return false;
  const name = slug(adapter.description);
  return name && gpus.some(group => group.backend === backend && group.adapters.some(probe =>
    isPhysicalGpu(probe, false) && probe.vendor === adapter.vendor && typeof probe.device === 'string'
    && [slug(probe.device), slug(probe.vendor + '-' + probe.device)].includes(name)));
}

function completeTap(text) {
  const lines = text.split(/\r?\n/);
  const counts = lines.filter(line => /^# (tests|pass|fail|cancelled|skipped|todo) /.test(line));
  return same(counts, ['# tests 3', '# pass 3', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0'])
    && same(lines.filter(line => /^(?:not )?ok /.test(line)).map(line => line.split(' ')[1]), ['1', '2', '3'])
    && !/^(?:not ok |Bail out!)|#\s*(?:SKIP|TODO)\b(?!\s+0\s*$)/im.test(text);
}

// All three tests fit together in the signed tail. Split by the provider's byte offsets,
// not by prefixes that could also occur in build output. Fail closed if anything is missing or truncated.
function outputs(steps, log) {
  if (!log || typeof log.tail !== 'string' || steps.length !== 4) return [];
  const bytes = Buffer.from(log.tail);
  if (bytes.length !== log.bytes || createHash('sha256').update(bytes).digest('hex') !== log.sha256
    || steps[0].outputStart !== 0 || !steps.every(({ outputStart }, i) => Number.isSafeInteger(outputStart)
      && outputStart < bytes.length && (!i || outputStart > steps[i - 1].outputStart))) return [];
  return steps.map(({ outputStart }, i) =>
    bytes.subarray(outputStart, steps[i + 1]?.outputStart).toString('utf8').trim());
}

function answers({ steps, log, doe, backend }, description, binary) {
  const [build, parity, ranges, tap] = outputs(steps, log);
  try {
    const first = JSON.parse(parity), second = JSON.parse(ranges);
    return build.endsWith(binary.file) && first.scope === backend + '-hardware' && first.adapter === description
      && same(first.digests, doe.digests) && second.provider === first.scope && second.bytesChecked === 4096
      && same(second.hashes, doe.hashes) && completeTap(tap);
  } catch { return false; }
}

function observed(row, work, binary, description, { backend, computer }) {
  return row?.runtime === 'doe' && binaryFor(row.binary, backend) && Object.keys(binary).every(key => row.binary[key] === binary[key])
    && row.exit === 0 && row.submitted === work && row.finished === work && row.adapters.length === 1
    && row.adapters[0].adapter.description === description && onDevice(row.adapters[0], backend, computer.gpus);
}

export function doeProblems(evidence) {
  const { backend, computer, processes, doe, commit } = evidence;
  const target = doeTarget(computer.os, computer.arch, backend);
  if (!target || commit !== doe.commit) return ['Wrong Doe commit or hardware route'];
  const binary = processes[0]?.binary, pin = doe.prebuilt[target];
  if (!pin || !binaryFor(binary, backend) || Object.keys(pin).some(key => binary[key] !== pin[key])) return ['Unverified Doe library'];
  const description = processes[0]?.adapters[0]?.adapter?.description;
  const problems = [];
  if (processes.length !== WORK.length) problems.push('Expected three Doe GPU processes');
  for (const [script, work] of WORK) {
    const row = processes.find(item => item.script === script);
    if (!observed(row, work, binary, description, evidence)) {
      problems.push(script + ' lacks completed work on the expected physical Doe device');
    }
  }
  if (!answers(evidence, description, binary)) problems.push('Incomplete or mismatched Doe readbacks or pipeline tests');
  return problems;
}
