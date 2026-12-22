/**
 * @fileoverview What the evidence of one check allows: `passed`, `failed`, or `unverified` when the commands succeeded but
 * did not show the work happened on this computer's physical GPU. Nothing unknown counts as a pass.
 */
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|softwarerasterizer|basic render|\bwarp\b/i;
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

function gpuProblems({ processes, said, gpus, backend, checked }) {
  const problems = [], opened = processes.filter(({ adapters }) => adapters.length > 0);
  const physical = ({ adapters }) => adapters.length > 0 && adapters.every(item => isPhysicalGpu(item.adapter, item.fallback) && isOn(backend, item, gpus));
  if (!opened.every(physical)) problems.push(`A process used a GPU that is not this computer's physical ${backend} one`);
  for (const { script, says, work } of checked) {
    if (!processes.some(item => item.script === script && physical(item) && item.finished >= work && item.exit === 0)) {
      problems.push(`${script} was not seen to finish ${work} pieces of work on the physical GPU and exit cleanly`);
    }
    if (!said.includes(says)) problems.push(`${script} did not report: ${says}`);
  }
  return problems;
}

/**
 * `steps` with their endings, `skipped` output lines, the lines of `checked` that were `said`, and per process its
 * `script`, `adapters`, `finished` and `exit`.
 */
export function judgeCheck({ steps, skipped, said, processes, gpus, backend, checked }) {
  const broken = steps.filter(({ ended }) => ended !== 0).map(({ command, ended }) => `${command} ended with ${ended}`);
  if (broken.length) return { outcome: 'failed', reasons: broken };
  const reasons = backend === null ? [] : gpuProblems({ processes, said, gpus, backend, checked });
  if (skipped > 0) reasons.push(`${skipped} lines of output report a skipped test`);
  return { outcome: reasons.length ? 'unverified' : 'passed', reasons };
}
