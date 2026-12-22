/**
 * @fileoverview What the evidence of one check allows: `passed`, `failed`, or `unverified` when the commands succeeded but
 * did not show the work happened on this computer's physical GPU. Nothing unknown counts as a pass.
 */
const SOFTWARE = /swift[\s-]*shader|llvmpipe|lavapipe|softpipe|software[\s-]*(rasteri[sz]er|render|adapter|device)|basic[\s-]*render|\bwarp\b/i;
const GPU_FIELDS = ['vendor', 'architecture', 'device', 'description'];
const named = value => typeof value === 'string' && value.trim() !== '';

/** Whether an adapter's own words say it is a real GPU: it is not a fallback, names a maker and itself, and no software renderer. */
export const isPhysicalGpu = (adapter, fallback) => fallback === false && named(adapter?.vendor) && (named(adapter.device) || named(adapter.description))
  && !SOFTWARE.test(GPU_FIELDS.map(field => adapter[field]).join(' '));

const sameGpu = (left, right) => GPU_FIELDS.every(field => left[field] === right[field]);

/**
 * Whether a process's adapter is one this computer has on `backend`. The process may have named a backend itself; one that
 * left it to Dawn counts only when the adapter is known under no other, as two backends can describe one GPU alike.
 */
function isOn(backend, { adapter, backend: asked = null }, gpus) {
  const found = gpus.filter(({ adapters }) => adapters.some(item => sameGpu(item, adapter))).map(item => item.backend);
  return found.includes(backend) && (asked === null ? found.length === 1 : asked === backend);
}

function gpuProblems({ processes, gpus, backend, checked }) {
  const problems = [], opened = processes.filter(({ adapters }) => adapters.length > 0);
  const physical = ({ adapters }) => adapters.length > 0 && adapters.every(item => isPhysicalGpu(item.adapter, item.fallback) && isOn(backend, item, gpus));
  if (!opened.every(physical)) problems.push(`A process used a GPU that is not this computer's physical ${backend} one`);
  for (const { script, says, work } of checked) {
    const worked = processes.filter(item => item.script === script && physical(item) && item.finished >= work && item.exit === 0);
    if (!worked.length) problems.push(`${script} was not seen to finish ${work} pieces of work on the physical GPU and exit cleanly`);
    // The process that did the work says so itself; the same words from another one prove nothing about it.
    else if (!worked.some(item => item.said.includes(says))) problems.push(`${script} did not report: ${says}`);
  }
  return problems;
}

/**
 * `steps` with their endings, `skipped` output lines, and per process its `script`, `adapters`, `finished`, `exit` and
 * which of the awaited lines it `said`.
 */
export function judgeCheck({ steps, skipped, processes, gpus, backend, checked }) {
  const broken = steps.filter(({ ended }) => ended !== 0).map(({ command, ended }) => `${command} ended with ${ended}`);
  if (broken.length) return { outcome: 'failed', reasons: broken };
  const reasons = backend === null ? [] : gpuProblems({ processes, gpus, backend, checked });
  if (skipped > 0) reasons.push(`${skipped} lines of output report a skipped test`);
  return { outcome: reasons.length ? 'unverified' : 'passed', reasons };
}
