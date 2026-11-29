// The regtest referee trusts its private directory and the pinned data-only runner.
// No command, path or executable supplied by a participant runs on the referee's host.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalize } from '../../packages/reploid/src/artifacts/canonical-json.js';
import { digestHex, isDigest, isHexDigest } from '../../packages/reploid/src/contracts/identifiers.js';

const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const digestObject = value => digest(canonicalize(value));
const issue = 'Classify positive integer parcel weights in grams. Small is 1 through 10, medium is 11 through 20, and large is 21 or more.';
const source = '{"smallMax":1,"mediumMax":2}';
const prefix = ['--- a/bands.json', '+++ b/bands.json', '@@ -1 +1 @@', '-' + source, '+'].join('\n');
const publicCases = [[1, 'small'], [11, 'medium'], [21, 'large']];
const pins = {
  snapshotDigest: digestObject({ 'bands.json': source + '\n' }),
  issueDigest: digest(issue),
  publicTestsDigest: digestObject(publicCases),
  runner: digest(readFileSync(new URL(import.meta.url)))
};

function checkSpec(spec) {
  if (!spec || !isDigest(spec.holdoutCommitment) || Object.entries(pins).some(([k, v]) => spec[k] !== v)) {
    throw new Error('Unknown patch snapshot, issue, public tests, runner or commitment');
  }
}

function classify({ smallMax, mediumMax }, grams) {
  if (grams <= smallMax) return 'small';
  if (grams <= mediumMax) return 'medium';
  return 'large';
}

function runCases(rules, cases) {
  return cases.map(([grams, expected]) => {
    const actual = classify(rules, grams);
    return { grams, expected, actual, passed: actual === expected };
  });
}

const commitment = opening => digestObject({ format: 'reploid.parcel-cases/v1', ...opening });

function checkOpening(spec, opening) {
  if (!opening || !isHexDigest(opening.salt) || !Array.isArray(opening.cases) ||
      Object.keys(opening).length !== 2 || opening.cases.length < 1 || opening.cases.length > 64) {
    throw new Error('Invalid holdout opening');
  }
  const seen = new Set();
  for (const row of opening.cases) {
    if (!Array.isArray(row) || row.length !== 2) throw new Error('Invalid holdout case');
    const [grams, expected] = row;
    if (!Number.isSafeInteger(grams) || grams < 1 || seen.has(grams) ||
        expected !== classify({ smallMax: 10, mediumMax: 20 }, grams)) throw new Error('Holdout case violates issue spec');
    seen.add(grams);
  }
  if (commitment(opening) !== spec.holdoutCommitment) throw new Error('Holdout commitment mismatch');
}

function patchedRules(patch) {
  if (typeof patch !== 'string' || patch.length > 1024 || !patch.startsWith(prefix) || !patch.endsWith('\n')) {
    throw new Error('Unsupported patch; expected one bands.json replacement');
  }
  // The changed line must be an unambiguous two-integer JSON record in the pinned format.
  const line = patch.slice(prefix.length, -1);
  const match = /^\{"smallMax":(\d{1,8}),"mediumMax":(\d{1,8})\}$/.exec(line);
  if (!match) throw new Error('Unsupported patch content');
  const rules = { smallMax: Number(match[1]), mediumMax: Number(match[2]) };
  if (JSON.stringify(rules) !== line || rules.smallMax < 1 || rules.mediumMax <= rules.smallMax) {
    throw new Error('Invalid thresholds');
  }
  return rules;
}

export function patchDigest(patch) {
  if (typeof patch !== 'string') throw new TypeError('Expected patch text');
  return digest(patch);
}

export function createPatchFixture() {
  const weights = [10, 20, randomInt(2, 10), randomInt(12, 20), randomInt(22, 128)];
  const opening = { salt: randomBytes(32).toString('hex'),
    cases: weights.map(grams => [grams, classify({ smallMax: 10, mediumMax: 20 }, grams)]) };
  const jobSpec = { ...pins, holdoutCommitment: commitment(opening) };
  return { jobSpec, opening,
    workingPatch: prefix + '{"smallMax":10,"mediumMax":20}\n',
    failingPatch: prefix + '{"smallMax":9,"mediumMax":20}\n' };
}

export function runPublicPatch(jobSpec, patch) {
  checkSpec(jobSpec);
  const baselineResults = runCases(JSON.parse(source), publicCases);
  const publicResults = runCases(patchedRules(patch), publicCases);
  return { patchDigest: patchDigest(patch), baselinePassed: baselineResults.every(r => r.passed),
    passed: publicResults.every(r => r.passed), publicResults };
}

const openingFile = (dir, spec) => join(dir, digestHex(spec.holdoutCommitment) + '.json');

export async function depositPatchTests(privateDir, jobSpec, opening) {
  checkSpec(jobSpec);
  checkOpening(jobSpec, opening);
  const payload = canonicalize(opening);
  const destination = openingFile(privateDir, jobSpec);
  await mkdir(privateDir, { mode: 0o700, recursive: true });
  const temp = join(privateDir, randomBytes(16).toString('hex') + '.tmp');
  try {
    await writeFile(temp, payload, { mode: 0o600, flag: 'wx' });
    try {
      await link(temp, destination);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (await readFile(destination, 'utf8') !== payload) throw new Error('Referee storage differs from deposit');
  } finally {
    await unlink(temp).catch(err => { if (err.code !== 'ENOENT') throw err; });
  }
  return { ...pins, holdoutCommitment: jobSpec.holdoutCommitment };
}

function adjudicate(jobSpec, patch, opening) {
  checkSpec(jobSpec);
  checkOpening(jobSpec, opening);
  const { passed: publicPassed, publicResults } = runPublicPatch(jobSpec, patch);
  if (!publicPassed) throw new Error('Public tests failed; holdout stays private');
  const failures = runCases(patchedRules(patch), opening.cases).filter(row => !row.passed);
  const result = { patchDigest: patchDigest(patch), publicPassed, holdoutPassed: failures.length === 0, publicResults };
  if (failures.length) return { ...result, holdoutOpening: opening, failureLog: failures };
  return result;
}

export async function reviewPatch(privateDir, jobSpec, patch) {
  checkSpec(jobSpec);
  const opening = JSON.parse(await readFile(openingFile(privateDir, jobSpec), 'utf8'));
  return adjudicate(jobSpec, patch, opening);
}

export function verifyPatchRejection(jobSpec, patch, opening) {
  const result = adjudicate(jobSpec, patch, opening);
  if (result.holdoutPassed) throw new Error('Submitted patch passes the committed holdout');
  return result;
}
