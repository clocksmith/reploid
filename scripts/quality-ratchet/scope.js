/**
 * Path classification and structured inline waiver parsing for the changed-code quality ratchet.
 */

const SOURCE_EXTENSION = /\.(?:[cm]?js|jsx|tsx?)$/i;
const TEST_FILE_PATTERN = /(?:^|\/)tests\/|\.(?:test|spec)\.(?:[cm]?js|jsx|tsx?)$/i;

const EXCLUDED_SEGMENTS = [
  'node_modules/',
  '.cache/',
  '.tmp/',
  '.claude/worktrees/',
  '.deployment-checkouts/',
  '.firebase-hosting/',
  'output/',
  'artifacts/',
  'coverage/',
  'test-results/',
  'playwright-report/',
  'shared/vendor/',
  'self/core/vendor/',
  'shared/core/vendor/',
  'apps/poolday/ui/react/',
  'packages/poolday-forecast/source/',
  // Byte-for-byte copy of vanilla-web-starter, pinned in UPSTREAM.json; it is changed upstream, never here.
  'packages/poolday-dom/src/',
  'self/lib/',
  'doppler/',
  'apps/mobile/',
  'tests/fixtures/',
  'reports/',
];

const EXCLUDED_SUBPATHS = ['/dist/', '/vendor/', '/generated/'];

export const DEFAULT_THRESHOLDS = Object.freeze({
  maxComplexity: 15,
  maxLines: 80,
});

export const VALID_WAIVER_SCOPES = Object.freeze(new Set([
  'complexity',
  'lines',
  'silent-catch',
  'swallowed-promise',
  'ambiguous-match',
  'all',
]));

export function normalizeRepoPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function classifyPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  if (/\.d\.ts$/i.test(normalized)) {
    return { included: false, isTest: false, reason: 'declaration-file' };
  }
  if (!SOURCE_EXTENSION.test(normalized)) {
    return { included: false, isTest: false, reason: 'non-source-extension' };
  }
  for (const prefix of EXCLUDED_SEGMENTS) {
    if (normalized === prefix.slice(0, -1) || normalized.startsWith(prefix)) {
      return { included: false, isTest: false, reason: `excluded:${prefix}` };
    }
  }
  const padded = `/${normalized}`;
  for (const subpath of EXCLUDED_SUBPATHS) {
    if (padded.includes(subpath)) {
      return { included: false, isTest: false, reason: `excluded:${subpath}` };
    }
  }
  const isTest = TEST_FILE_PATTERN.test(normalized);
  return { included: true, isTest, reason: isTest ? 'test-file' : 'production-source' };
}

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day;
}

export function resolveReferenceDate(explicitDate = null) {
  const candidate = explicitDate || process.env.QUALITY_RATCHET_DATE || null;
  if (candidate) {
    if (!isValidIsoDate(candidate)) {
      throw new Error(`Invalid quality ratchet reference date "${candidate}". Expected YYYY-MM-DD.`);
    }
    return candidate;
  }
  return new Date().toISOString().slice(0, 10);
}

function extractWaiverReason(body) {
  const doubleQuoted = body.match(/(?:^|\s)reason="([^"]+)"/);
  if (doubleQuoted) return doubleQuoted[1].trim();
  const singleQuoted = body.match(/(?:^|\s)reason='([^']+)'/);
  return singleQuoted ? singleQuoted[1].trim() : '';
}

function validateWaiverFields({ owner, scope, reason, expires }) {
  const errors = [];
  if (!owner) errors.push('missing owner');
  if (!VALID_WAIVER_SCOPES.has(scope)) errors.push(`invalid scope "${scope}"`);
  if (!reason) errors.push('missing quoted reason');
  if (!isValidIsoDate(expires)) errors.push(`invalid expires "${expires}" (expected YYYY-MM-DD)`);
  return errors;
}

/**
 * Parses a structured inline waiver comment:
 *   quality-waiver: owner=<id> scope=<rule> reason="<text>" expires=YYYY-MM-DD
 */
export function parseWaiverComment(commentText, lineNumber) {
  const match = String(commentText || '').match(/quality-waiver:\s*(.+)$/i);
  if (!match) return null;
  const body = match[1].trim();
  const fields = {
    owner: body.match(/(?:^|\s)owner=([^\s"']+)/)?.[1] || '',
    scope: body.match(/(?:^|\s)scope=([^\s"']+)/)?.[1] || '',
    reason: extractWaiverReason(body),
    expires: body.match(/(?:^|\s)expires=([^\s"']+)/)?.[1] || '',
  };
  const errors = validateWaiverFields(fields);
  return { line: lineNumber, ...fields, valid: errors.length === 0, errors };
}

export function extractWaivers(comments = []) {
  const waivers = [];
  for (const comment of comments) {
    const line = comment.loc?.end?.line ?? comment.loc?.start?.line ?? 0;
    const parsed = parseWaiverComment(comment.value, line);
    if (parsed) waivers.push(parsed);
  }
  return waivers;
}

export function findApplicableWaiver(waivers, targetLine, ruleName, referenceDate) {
  const matching = waivers.filter((waiver) => (
    waiver.line <= targetLine
    && waiver.line >= targetLine - 2
    && (waiver.scope === 'all' || waiver.scope === ruleName)
  ));
  if (!matching.length) return { status: 'none', waiver: null };
  const waiver = matching[matching.length - 1];
  if (!waiver.valid) return { status: 'invalid', waiver };
  if (referenceDate > waiver.expires) return { status: 'expired', waiver };
  return { status: 'active', waiver };
}
