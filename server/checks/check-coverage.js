/** Evidence emitted by the project's node-tests runner. Only the final suite step can contribute file results. */
import { StringDecoder } from 'node:string_decoder';
import { named, SOFTWARE } from './check-adapter.js';

const slash = name => name.replaceAll('\\', '/');
const skip = /\bskipped\s*(?:\(|:|[1-9]\d*\b)|#\s*(?:skip|todo)\b(?!\s+0\s*$)|"skipped"\s*:\s*true/i;

export function readCoverage(listed) {
  const decoder = new StringDecoder();
  const coverage = { listed, completed: [], failed: [], skippedFiles: [], browsers: [], skipped: 0, total: null };
  let pending = '', browser = null, skippedFile = false;
  function line(text) {
    if (skip.test(text)) { coverage.skipped++; skippedFile = true; }
    const total = /^\[node-tests\] ok: (\d+) files$/.exec(text);
    if (total) {
      coverage.total = coverage.total === null ? Number(total[1]) : -1;
      return;
    }
    const file = /^\[node-tests\] (ok|fail): (.+)$/.exec(text);
    if (file) {
      const script = slash(file[2]);
      if (file[1] === 'fail') coverage.failed.push(script);
      else coverage.completed.push(script);
      if (skippedFile) coverage.skippedFiles.push(script);
      if (browser) coverage.browsers.push({ script, result: browser });
      browser = null;
      skippedFile = false;
      return;
    }
    if (text.includes('"browserVersion"')) {
      try {
        const data = JSON.parse(text.replace(/^# /, ''));
        if (data?.browserVersion) browser = data;
      } catch { /* Non-JSON output cannot supply browser evidence. */ }
    }
  }
  const scan = text => {
    const lines = (pending + text).split(/\r?\n/);
    pending = lines.pop().slice(-64 * 1024);
    for (const value of lines) line(value);
  };
  return { write: chunk => scan(decoder.write(chunk)), end() { scan(decoder.end() + '\n'); return coverage; } };
}

export function matchesInventory(listed, inventory) {
  return Array.isArray(listed) && listed.length === inventory.length
    && listed.every((name, i) => typeof name === 'string' && slash(name) === inventory[i].script);
}

// Browser tests report their own results. A browser adapter may redact its device ID.
// Keep this separate from native queue counts and require the project's actual comparisons.
function browserAdapter(result, backend) {
  const adapter = result?.adapter;
  if (!named(result?.browserVersion) || !named(adapter?.vendor) || !named(adapter?.architecture)
    || adapter.isFallbackAdapter || adapter.fallback || result.fallback || SOFTWARE.test(JSON.stringify(adapter))
    || [result.backend, adapter.backend].some(value => value !== undefined && value !== backend)) return false;
  return true;
}

function browserPassed(script, result, backend) {
  if (!browserAdapter(result, backend)) return false;
  if (script !== 'tests/kernels/' + result.test + '.test.js') return false;
  if (result.test === 'subgroup-portability-browser') {
    return result.passed === true && result.rmsCases === 60 && result.attentionCases === 54
      && Array.isArray(result.languageFeatures) && result.languageFeatures.includes('subgroup_id');
  }
  if (result.test !== 'hyper-connection-rounding-browser') return false;
  return Array.isArray(result.errors) && result.errors.length === 0 && Array.isArray(result.rows) && result.rows.length === 2
    && ['branch', 'inject'].every((op, i) => result.rows[i].operation === op && result.rows[i].count === [771, 3084][i] && result.rows[i].mismatches === 0);
}

function complete(inventory, coverage) {
  return matchesInventory(coverage?.listed, inventory) && matchesInventory(coverage.completed, inventory)
    && coverage.failed?.length === 0 && coverage.total === inventory.length;
}

export function coverageProblems(inventory, coverage, backend, worked) {
  if (!complete(inventory, coverage)) return ['The project did not report the complete pinned inventory exactly once'];
  const reasons = [];
  if (coverage.skipped !== 0 || coverage.skippedFiles?.length !== 0) reasons.push('The suite skipped work');
  const browsers = inventory.filter(file => file.kind === 'browser');
  if (!Array.isArray(coverage.browsers) || coverage.browsers.length !== browsers.length
    || !browsers.every(({ script }, i) => coverage.browsers[i].script === script && browserPassed(script, coverage.browsers[i].result, backend))) {
    reasons.push('The physical browser results are incomplete');
  }
  for (const { script, kind } of inventory) {
    if (kind === 'node' && !worked(script)) reasons.push(script + ' lacks completed physical GPU work');
  }
  return reasons;
}

/**
 * The files that keep a suite from passing, read from its signed results: `failed`, `skipped` (skipped work was reported
 * before its result) or `missing` (no reported result) in inventory order, then files reported more than once or not required.
 * `failed` is the project runner's word, which may cover a crash. Output and failures arrive on two streams, so a skip beside a
 * failed file can be its neighbour's. An empty list is not a pass: GPU work and browser results are judged apart.
 */
export function fileFindings(inventory, coverage) {
  const [completed, failed, skipped] = ['completed', 'failed', 'skippedFiles'].map(field => (coverage?.[field] ?? []).map(slash));
  const results = [...completed, ...failed], required = inventory.map(file => file.script), findings = [];
  for (const script of required) {
    if (failed.includes(script)) findings.push({ script, result: 'failed' });
    if (skipped.includes(script)) findings.push({ script, result: 'skipped' });
    if (!results.includes(script)) findings.push({ script, result: 'missing' });
  }
  for (const script of new Set(results)) {
    if (results.indexOf(script) !== results.lastIndexOf(script)) findings.push({ script, result: 'repeated' });
    if (!required.includes(script)) findings.push({ script, result: 'unexpected' });
  }
  return findings;
}
