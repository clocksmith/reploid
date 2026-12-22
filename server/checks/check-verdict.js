/**
 * @fileoverview What the evidence of one check allows: `passed`, `failed`, or `unverified` when the commands succeeded but
 * did not show the work happened on this computer's physical GPU. Nothing unknown counts as a pass.
 */
const sameGpu = (left, right) => ['vendor', 'architecture', 'device', 'description'].every(field => left[field] === right[field]);

/** The one backend whose physical adapters include `adapter`, or null when none or more than one do. */
function backendOf(adapter, gpus) {
  const found = gpus.filter(({ adapters }) => adapters.some(item => sameGpu(item, adapter)));
  return found.length === 1 ? found[0].backend : null;
}

function gpuProblems({ processes, gpus, backend, checked }) {
  const problems = [], opened = processes.filter(({ adapters }) => adapters.length > 0);
  const physical = ({ adapters }) => adapters.length > 0 && adapters.every(({ adapter, fallback }) => fallback === false && backendOf(adapter, gpus) === backend);
  if (!opened.every(physical)) problems.push(`A process used a GPU that is not this computer's physical ${backend} one`);
  for (const script of checked) {
    if (!processes.some(item => item.script === script && physical(item) && item.finished > 0 && item.exit === 0)) {
      problems.push(`${script} did not finish work on the physical GPU and exit cleanly`);
    }
  }
  return problems;
}

/** `steps` with their endings, `skipped` output lines, and per process its `script`, `adapters`, `finished` and `exit`. */
export function judgeCheck({ steps, skipped, processes, gpus, backend, checked }) {
  const broken = steps.filter(({ ended }) => ended !== 0).map(({ command, ended }) => `${command} ended with ${ended}`);
  if (broken.length) return { outcome: 'failed', reasons: broken };
  const reasons = backend === null ? [] : gpuProblems({ processes, gpus, backend, checked });
  if (skipped > 0) reasons.push(`${skipped} lines of output report a skipped test`);
  return { outcome: reasons.length ? 'unverified' : 'passed', reasons };
}
