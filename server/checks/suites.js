/**
 * @fileoverview What this computer runs for others: one file its owner writes. It names repositories by their source and
 * the ref a commit must belong to, and for each the suites that may run there, as argument lists. An asking computer can
 * only pick from these names, so nothing it sends becomes a command.
 *
 *   { "schema": "reploid.check-suites/v1", "repositories": { "doppler": {
 *       "source": "https://github.com/clocksmith/doppler.git", "ref": "refs/heads/main",
 *       "suites": { "gpu": { "minutes": 30, "gpu": true, "steps": [["npm", "ci", "--ignore-scripts"], ["node", "tests/run.js"]],
 *         "checked": [{ "script": "tests/known-answer.test.js", "says": "adds two numbers: passed", "work": 10 }], "skipped": ["skipped ("] } } } } }
 *
 * `checked` names the scripts that compare a GPU result with a known answer. A pass needs one process of each to finish at
 * least `work` submissions on the physical GPU, more than starting the GPU takes, to print a line that starts with `says`
 * (as the script prints it, before a test runner adds to it), and to exit cleanly. A line of output with one of the
 * `skipped` texts says a test did not run, so the check is not a pass.
 */
import fs from 'node:fs/promises';
import { checkDoeSuite } from './doe-suite.js';
import { checkDigest, hasExactly, isName, isObject, MAX_CHECK_MS } from './check-messages.js';

const SCHEMA = 'reploid.check-suites/v1';
const REF = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const need = (value, message) => { if (!value) throw new Error(`Suites file: ${message}`); };
const isText = value => typeof value === 'string' && value.length > 0;
/** Whether `value` names one script that checks a GPU answer: { script, says, work }, with more work than starting a GPU takes. */
export const isChecked = value => hasExactly(value, ['script', 'says', 'work']) && isText(value.script) && isText(value.says) && value.says === value.says.trim()
  && Number.isSafeInteger(value.work) && value.work > 1;
const areTexts = value => Array.isArray(value) && value.every(isText);

export function checkedSuite(name, suite) {
  const fields = ['minutes', 'gpu', 'steps', 'checked', 'skipped'];
  fields.push(...['inventory', 'doppler', 'doe'].filter(key => suite?.[key] !== undefined));
  need(isName(name) && hasExactly(suite, fields), `suite ${name} takes minutes, gpu, steps, checked and skipped`);
  need(Number.isFinite(suite.minutes) && suite.minutes > 0 && suite.minutes * 60_000 <= MAX_CHECK_MS, `suite ${name} takes up to ${MAX_CHECK_MS / 60_000} minutes`);
  need(typeof suite.gpu === 'boolean' && areTexts(suite.skipped), `suite ${name} has an invalid gpu or skipped`);
  need(Array.isArray(suite.checked) && suite.checked.every(isChecked), `suite ${name} takes checked as { script, says, work }, with work above 1`);
  need(Array.isArray(suite.steps) && suite.steps.length > 0 && suite.steps.every(step => areTexts(step) && step.length > 0), `suite ${name} needs steps, each a list of arguments`);
  if (suite.doe !== undefined) checkDoeSuite(suite);
  else need(!suite.gpu || suite.checked.length > 0, `suite ${name} uses the GPU, so it names the scripts that check its answers`);
  if (suite.doppler !== undefined || suite.inventory !== undefined) checkInventory(suite);
}

function checkInventory(suite) {
  if (suite.doppler !== undefined) {
    need(suite.inventory && hasExactly(suite.doppler, ['webgpu', 'packedEmbedding'])
      && /^\d+\.\d+\.\d+$/.test(suite.doppler.webgpu) && typeof suite.doppler.packedEmbedding === 'boolean',
    'a Doppler suite names the installed WebGPU version and whether packed embedding is allowed');
  }
  const files = suite.inventory;
  need(suite.gpu && Array.isArray(files) && files.length > 0 && files.length <= 1024
    && files.every((file, index) => hasExactly(file, ['script', 'kind']) && isText(file.script)
      && /^(?:[\w-]+\/)+[\w.-]+\.test\.js$/.test(file.script)
      && ['node', 'browser', 'reference'].includes(file.kind) && (!index || files[index - 1].script < file.script))
    && suite.checked.every(item => files.some(file => file.kind === 'node' && file.script === item.script)),
  'inventory must name every file once in sorted order, including the checked GPU scripts');
  need(JSON.stringify(suite.steps.at(-1)) === JSON.stringify(['node', 'tools/run-node-tests.js', '--suite', 'gpu']),
    'an inventory requires the full node GPU suite as the final step');
}

// Duration is a provider limit. The repository, commands and evidence rules must agree across machines.
export const policyHash = ({ source, ref }, { minutes, ...policy }) => checkDigest({ source, ref, policy });

/** Throws unless `value` is a suites file's content; returns its repositories. */
export function checkedSuites(value) {
  need(hasExactly(value, ['schema', 'repositories']) && value.schema === SCHEMA && isObject(value.repositories), `expected ${SCHEMA}`);
  for (const [name, repository] of Object.entries(value.repositories)) {
    need(isName(name) && hasExactly(repository, ['source', 'ref', 'suites']) && isObject(repository.suites), `repository ${name} takes source, ref and suites`);
    // An argument that starts with a dash would be read by git as an option.
    need(isText(repository.source) && !repository.source.startsWith('-'), `repository ${name} needs a source`);
    need(REF.test(repository.ref) && !repository.ref.includes('..'), `repository ${name} needs a ref such as refs/heads/main`);
    for (const [suite, terms] of Object.entries(repository.suites)) checkedSuite(suite, terms);
  }
  return value.repositories;
}

export async function readSuites(file) {
  let text;
  try { text = await fs.readFile(file, 'utf8'); }
  catch (error) { throw error.code === 'ENOENT' ? new Error(`Write what this computer runs in ${file} (reploid checks in docs/native-participant.json shows one)`) : error; }
  return checkedSuites(JSON.parse(text));
}

/** The names another computer may ask for. */
export const offeredSuites = repositories => Object.entries(repositories).flatMap(([repository, config]) =>
  Object.entries(config.suites).map(([suite, terms]) => ({ repository, suite, gpu: terms.gpu, minutes: terms.minutes,
    policyHash: policyHash(config, terms), files: terms.inventory?.length ?? null })));
