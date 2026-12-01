/**
 * Removes a private host file's values, and any address or machine path, from text and receipts bound for output.
 *
 * A receipt is walked value by value (keys included), never as JSON text, so an escaped backslash cannot hide a path and
 * a number or boolean is never touched. An alias matches only as a whole token (with its domain): `cafe` must not rewrite
 * a hex digest or a label. Text that already is JSON, such as another process's log line, is also covered.
 */
import { isIP, isIPv4 } from 'node:net';

// Where a token may start: not inside a word, or right after an escaped line end in JSON text.
const START = String.raw`(?:(?<![A-Za-z0-9._-])|(?<=\\[bfnrt]))`;
const PATH_CHARACTER = String.raw`[^\\/:*?"<>|\s]`;
const SEPARATOR = String.raw`(?:\\+|/)`;
// Directory names may hold spaces; the last name may not, so text after a path is kept.
const WINDOWS_TAIL = String.raw`(?:${PATH_CHARACTER}+(?: ${PATH_CHARACTER}+){0,4}\\+|${PATH_CHARACTER}+/)*${PATH_CHARACTER}*`;
const OCTET = '(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])';
// A dotted number that is longer, or a version written with a leading v, is not an address.
const IPV4 = String.raw`(?<![0-9])(?<![0-9]\.)(?<!\bv)${OCTET}(?:\.${OCTET}){3}(?![0-9])(?!\.[0-9])`;
const ACCESS_TOKEN = String.raw`access_token=[^&\s"'\\]+`;
const PATHS = [
  String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[bfnrt]))[A-Za-z]:(?:\\+|/(?!/))${WINDOWS_TAIL}`,
  String.raw`(?<!\\)\\{2,4}[A-Za-z0-9][A-Za-z0-9._-]*\\{1,2}${WINDOWS_TAIL}`,
  String.raw`(?:(?<![A-Za-z0-9_~-])|(?<=\\[bfnrt]))(?:/var)?/(?:Users|home|mnt)/[^\s/"'\\:,;<>|)\]}]*`
].join('|');
const ADDRESSES = [
  String.raw`(?:(?<![0-9A-Za-z_])|(?<=\\[bfnrt]))[0-9A-Fa-f:]*:[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*(?:%[0-9A-Za-z_-]+)?(?![0-9A-Za-z_])`,
  IPV4
].join('|');
const IPV4_PATTERN = new RegExp(IPV4, 'g');
const SECRET_LENGTH = 16;

const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
const anyCase = text => [...text].map(character => (/[a-z]/i.test(character)
  ? `[${character.toLowerCase()}${character.toUpperCase()}]` : escapePattern(character))).join('');

function valuePattern(value, isSecret) {
  if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(value)) {
    // Windows paths compare without regard to case or separator; what follows the directory goes with it.
    return value.split(/[\\/]+/).map(anyCase).join(SEPARATOR) + `(?![A-Za-z0-9_-])(?:${SEPARATOR}${WINDOWS_TAIL})?`;
  }
  if (value.startsWith('/') || (isSecret && value.length >= SECRET_LENGTH)) return escapePattern(value);
  return `${START}${escapePattern(value)}` + String.raw`(?:\.[A-Za-z0-9-]+)*(?![A-Za-z0-9_-])`;
}

/** The address in a run of address characters, without the punctuation that ends a sentence or names a port. */
function withoutAddress(run, marker) {
  const end = /[.:]+$/.exec(run)?.index ?? run.length;
  for (const candidate of [run, run.slice(0, end)]) {
    if (isIP(candidate.split('%')[0])) return marker + run.slice(candidate.length);
  }
  return run.replace(IPV4_PATTERN, match => (isIPv4(match) ? marker : match));
}

/** Every string in `values`, split into what an exempt key publishes anyway and what is private. */
function collectStrings(values, exemptKeys) {
  const exposed = new Set(), hidden = new Set();
  const collect = (value, key) => {
    if (Array.isArray(value)) value.forEach(row => collect(row, key));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([name, row]) => collect(row, name));
    else if (typeof value === 'string') (exemptKeys.includes(key) ? exposed : hidden).add(value);
  };
  collect(values, '');
  return { exposed, hidden };
}

/**
 * `values` is the private configuration; strings under `exemptKeys` are published by design and stay readable. `add`
 * registers a credential created later. `text` cleans free text; `receipt` returns a cleaned copy of a JSON value.
 */
export function createPrivateRedactor({ values = {}, exemptKeys = [], marker = '[private]' } = {}) {
  const known = new Map();
  let pattern = null;
  const add = (value, isSecret = true) => {
    if (typeof value !== 'string' || value.length < 3 || /^[0-9]+$/.test(value)) return;
    known.set(value, isSecret || known.get(value) === true);
    pattern = null;
  };
  const { exposed, hidden } = collectStrings(values, exemptKeys);
  for (const value of hidden) {
    if (exposed.has(value)) continue;
    add(value, false);
    if (/^[^\s@/\\]+@[^\s@/\\]+$/.test(value)) value.split('@').filter(part => !exposed.has(part)).forEach(part => add(part, false));
  }
  const compile = () => {
    const ordered = [...known].sort(([a], [b]) => b.length - a.length).map(([value, isSecret]) => valuePattern(value, isSecret));
    return new RegExp([ACCESS_TOKEN, `(?<known>${ordered.join('|') || '(?!)'})`, `(?<path>${PATHS})`, `(?<address>${ADDRESSES})`].join('|'), 'g');
  };
  const replace = (match, ...rest) => {
    const { known: isKnown, path, address } = rest.at(-1);
    if (isKnown !== undefined) return marker;
    if (address !== undefined) return withoutAddress(address, marker);
    if (path !== undefined) return marker + (/[.,;)\]}']+$/.exec(path)?.[0] ?? '');
    return `access_token=${marker}`;
  };
  const text = input => String(input).replace(pattern ??= compile(), replace);
  const receipt = input => {
    const value = typeof input?.toJSON === 'function' ? input.toJSON() : input;
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(receipt);
    if (!value || typeof value !== 'object') return value;
    const rows = new Map();
    for (const [key, row] of Object.entries(value)) {
      const cleaned = text(key);
      let name = cleaned;
      for (let copy = 2; rows.has(name); copy++) name = `${cleaned} (${copy})`;
      rows.set(name, receipt(row));
    }
    return Object.fromEntries(rows);
  };
  return { add, text, receipt };
}
