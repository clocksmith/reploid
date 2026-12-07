import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ROOT } from './critical-user-journey-contract.js';

export const CATALOGUE_PATH = 'docs/critical-user-journeys.md';
export const EVIDENCE_STATUSES = ['not shown', 'source integration', 'physical acceptance', 'release qualified'];

// Sections that hold catalogue entries, the kind of entry each holds and the one ID prefix its
// entries use. User journeys are grouped by actor; an entry heading outside these sections is
// an error. Renaming an entry retires its old ID as an alias.
export const RELEASE_SECTION = 'The public-page bar';
export const SECTIONS = new Map([
  [RELEASE_SECTION, { kind: 'release', prefix: 'FIRST' }],
  ['Requester', { kind: 'journey', prefix: 'REQ' }],
  ['Contributor', { kind: 'journey', prefix: 'GIVE' }],
  ['Operator: delegated work', { kind: 'journey', prefix: 'JOB' }],
  ['Operator: trust, change and integration', { kind: 'journey', prefix: 'OPS' }],
  ['Shared checks', { kind: 'shared', prefix: 'CHECK' }],
  ['Network acceptance scenarios', { kind: 'scenario', prefix: 'NET' }]
]);
export const GROUP_SIZE = { min: 4, max: 8 };
const ENTRY_FIELDS = ['Actor and trigger', 'Starting conditions', 'Main flow',
  'Successful outcome', 'Interruption and recovery', 'Variants', 'Acceptance evidence',
  'Acceptance criteria', 'Evidence status'];
const OPTIONAL_FIELDS = ['Shared checks'];
const RELEASE_FIELDS = ["Owner's journey", 'Covers'];
const OWNER_TEXT_START = '<!-- owner-text:start -->\n';
const OWNER_TEXT_END = '<!-- owner-text:end -->';
const RETIRED_HEADER = '| Retired ID | Now | What moved |';
const ID = /^[A-Z]+-\d{2}$/;

const links = (text) => [...text.matchAll(/\[[^\]\n]+\]\(([^)\n]+)\)/g)].map(match => match[1]);
const idList = (value) => value.split(/,\s*/).map(entry => entry.trim()).filter(Boolean);

function anchors(text) {
  const result = new Set();
  const counts = new Map();
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = match[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/\s/g, '-');
    const count = counts.get(base) || 0;
    counts.set(base, count + 1);
    result.add(count ? `${base}-${count}` : base);
  }
  for (const match of text.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)) result.add(match[1]);
  return result;
}

function tableRows(lines, header) {
  const start = lines.indexOf(header);
  if (start < 0) return null;
  const rows = [];
  for (let index = start + 1; index < lines.length && lines[index].trim(); index += 1) rows.push(lines[index]);
  return rows;
}

function parseFields(body) {
  const labels = [...body.matchAll(/^- \*\*([^*]+):\*\*/gm)];
  const fields = new Map();
  labels.forEach((label, position) => {
    const value = body.slice(label.index + label[0].length, labels[position + 1]?.index).trim();
    fields.set(label[1], [...(fields.get(label[1]) || []), value]);
  });
  return fields;
}

function parseEntries(text, errors) {
  const entries = new Map();
  const sections = [...text.matchAll(/^## (.+)$/gm)];
  const sectionAt = (index) => sections.filter(section => section.index < index).at(-1)?.[1].trim();
  // Entry headings start with an ID-like prefix; other third-level headings are prose.
  const headings = [...text.matchAll(/^###\s+(.+)$/gm)].filter(heading => /^[A-Z]{2,}-/.test(heading[1]));
  for (const heading of headings) {
    const parsed = heading[1].match(/^([A-Z]+-\d{2}) — (\S.*)$/);
    if (!parsed) {
      errors.push(`Malformed journey heading: ${heading[1]}`);
      continue;
    }
    const [, id, title] = parsed;
    if (entries.has(id)) errors.push(`Duplicate journey ID: ${id}`);
    const section = sectionAt(heading.index);
    const { kind, prefix } = SECTIONS.get(section) ?? {};
    if (!kind) errors.push(`${id}: entry is outside the catalogue sections (found under "${section}")`);
    else if (!id.startsWith(`${prefix}-`)) errors.push(`${id}: entries under "${section}" use the ${prefix} prefix`);
    const fields = parseFields(text.slice(heading.index + heading[0].length).split(/^#{2,3} /m)[0]);
    const criteria = (fields.get('Acceptance criteria')?.[0] || '').match(/^\s*\d+\. \S/gm)?.length || 0;
    entries.set(id, { id, title, kind, section, fields, criteria });
  }
  return entries;
}

function parseRetired(text, errors) {
  const retired = new Map();
  const rows = tableRows(text.split('\n'), RETIRED_HEADER);
  if (!rows) return retired;
  if (!/^\|(?:\s*:?-+:?\s*\|){3}$/.test(rows.shift() || '')) errors.push('Invalid retired ID table separator');
  for (const row of rows) {
    const cells = row.split('|').slice(1, -1).map(cell => cell.trim());
    if (cells.length !== 3 || cells.some(cell => !cell) || !ID.test(cells[0])) errors.push(`Incomplete retired ID row: ${row}`);
    else retired.set(cells[0], { now: cells[1], what: cells[2] });
  }
  return retired;
}

/**
 * Parses the catalogue into entries and retired aliases. Shared with verify-cuj-map and the
 * public-page runner so every consumer reads one definition of each journey.
 * @returns {{ entries: Map<string, {id, title, kind, section, fields: Map<string,string[]>, criteria: number}>,
 *   retired: Map<string, {now: string, what: string}>, errors: string[] }}
 */
export function parseJourneyCatalogue(text) {
  const errors = [];
  const entries = parseEntries(text, errors);
  const retired = parseRetired(text, errors);
  return { entries, retired, errors };
}

function checkEvidenceStatus(id, value, errors) {
  const status = EVIDENCE_STATUSES.find(rung => value.startsWith(rung)
    && /^(?:[.;:,(]|\s|$)/.test(value.slice(rung.length)));
  if (!status) errors.push(`${id}: evidence status must start with one of: ${EVIDENCE_STATUSES.join(', ')}`);
  else if (status !== 'not shown' && status !== 'source integration'
    && !/\b[0-9a-f]{9,40}\b/.test(value) && links(value).length === 0) {
    errors.push(`${id}: ${status} must name its retained receipt or commit`);
  }
}

const FIELD_CHECKS = {
  'Acceptance evidence': (id, value, errors) => {
    if (links(value).length === 0) errors.push(`${id}: acceptance evidence requires a link`);
  },
  'Acceptance criteria': (id, value, errors) => {
    if (!/(?:^|\n)\s*1\. \S/.test(value)) errors.push(`${id}: acceptance criteria require a numbered list`);
  },
  'Evidence status': checkEvidenceStatus
};

function checkEntry({ id, kind, fields }, errors) {
  const required = kind === 'release' ? RELEASE_FIELDS : ENTRY_FIELDS;
  const allowed = kind === 'release' ? RELEASE_FIELDS : [...ENTRY_FIELDS, ...OPTIONAL_FIELDS];
  for (const name of required) {
    const values = fields.get(name) || [];
    if (values.length !== 1 || !values[0].trim()) errors.push(`${id}: require one nonempty ${name} field`);
  }
  for (const [name, values] of fields) {
    if (!allowed.includes(name)) errors.push(`${id}: unknown field ${name}`);
    else if (values.length > 1 && !required.includes(name)) errors.push(`${id}: repeated ${name} field`);
    FIELD_CHECKS[name]?.(id, values[0] || '', errors);
  }
}

// FIRST entries cover journeys; Shared checks fields name shared checks.
function checkFieldReferences(entries, errors) {
  const kindOf = (id) => entries.get(id)?.kind;
  for (const entry of entries.values()) {
    for (const target of entry.kind === 'release' ? idList(entry.fields.get('Covers')?.[0] || '') : []) {
      if (!ID.test(target) || kindOf(target) === 'release') errors.push(`${entry.id}: Covers entry is not a catalogue journey ID: ${target}`);
      else if (!entries.has(target)) errors.push(`${entry.id}: covers unknown catalogue journey ${target}`);
    }
    for (const target of idList(entry.fields.get('Shared checks')?.[0] || '')) {
      if (kindOf(target) !== 'shared') errors.push(`${entry.id}: Shared checks entry is not a shared check: ${target}`);
    }
  }
}

function checkGroups(entries, errors) {
  const releases = [...entries.values()].filter(entry => entry.kind === 'release');
  if (releases.length !== 4) errors.push(`The public-page bar requires the owner's four promises as FIRST entries (found ${releases.length})`);
  for (const [section, { kind }] of SECTIONS) {
    if (kind !== 'journey') continue;
    const size = [...entries.values()].filter(entry => entry.section === section).length;
    if (size < GROUP_SIZE.min || size > GROUP_SIZE.max) {
      errors.push(`Journey group "${section}" holds ${size} journeys; keep each group between ${GROUP_SIZE.min} and ${GROUP_SIZE.max}`);
    }
  }
}

function checkRetired({ entries, retired }, previousIds, errors) {
  for (const [id, { now }] of retired) {
    if (entries.has(id)) errors.push(`Retired ID is still a heading: ${id}`);
    if (!entries.has(now) || entries.get(now).kind === 'release') errors.push(`Retired ID ${id} must map to a current entry, not ${now}`);
  }
  for (const id of previousIds) {
    if (!entries.has(id) && !retired.has(id)) errors.push(`Journey ID removed without retiring it: ${id}`);
  }
}

// Every ID-shaped token must name a current entry. A retired ID may appear only in its
// alias row or as "formerly <ID>", so nothing new cites it as if it were current.
function checkTextReferences({ entries, retired }, text, errors) {
  for (const [index, line] of text.split('\n').entries()) {
    if (/^\| [A-Z]+-\d{2} \|/.test(line) && retired.has(line.slice(2).split(' ')[0])) continue;
    for (const match of line.matchAll(/\b[A-Z]+-\d{2}\b/g)) {
      const id = match[0];
      if (entries.has(id)) continue;
      if (!retired.has(id)) errors.push(`Unknown journey reference: ${id}`);
      else if (!/formerly $/.test(line.slice(0, match.index))) errors.push(`Line ${index + 1} cites retired ${id}; cite ${retired.get(id).now}`);
    }
  }
}

function checkReferences(catalogue, text, previousIds, errors) {
  checkFieldReferences(catalogue.entries, errors);
  checkGroups(catalogue.entries, errors);
  checkRetired(catalogue, previousIds, errors);
  checkTextReferences(catalogue, text, errors);
}

function checkOwnerText(text, errors) {
  const start = text.indexOf(OWNER_TEXT_START);
  const end = text.indexOf(OWNER_TEXT_END, start + 1);
  if (start < 0 || end < 0) {
    errors.push("Missing the owner's first-visit journeys between owner-text markers");
    return;
  }
  const block = text.slice(start + OWNER_TEXT_START.length, end);
  const items = block.match(/^\d\. \*\*/gm) || [];
  if (items.length !== 4 || !/^\*\*Acceptance:\*\* \S/m.test(block)) {
    errors.push("The owner's first-visit block must hold four numbered promises and an Acceptance line");
  }
}

function checkScenarioTable(text, errors) {
  const rows = tableRows(text.split('\n'), '| Scenario | Journeys exercised | Deployment variant | Acceptance boundary |');
  if (!rows) {
    errors.push('Missing scenario coverage table');
    return;
  }
  if (!/^\|(?:\s*:?-+:?\s*\|){4}$/.test(rows.shift() || '')) errors.push('Invalid scenario table separator');
  if (!rows.length) errors.push('Scenario coverage table requires a scenario');
  for (const row of rows) {
    const cells = row.split('|').slice(1, -1).map(cell => cell.trim());
    if (!row.startsWith('|') || !row.endsWith('|') || cells.length !== 4 || cells.some(cell => !cell)) errors.push(`Incomplete scenario: ${row}`);
    if (!/^[A-Z]+-\d{2}(?:, [A-Z]+-\d{2})*$/.test(cells[1] || '')) errors.push(`Scenario must list explicit journey IDs: ${cells[0]}`);
  }
}

async function checkLinks(text, root, errors) {
  const documents = new Map([[path.resolve(root, CATALOGUE_PATH), text]]);
  for (const target of new Set(links(text))) {
    if (/^https?:\/\//.test(target)) {
      try { new URL(target); } catch { errors.push(`Invalid external link: ${target}`); }
      continue; // Link integrity only; no remote availability or acceptance claim.
    }
    try {
      const [file, fragment] = target.split('#');
      const resolved = path.resolve(root, 'docs', decodeURIComponent(file || 'critical-user-journeys.md'));
      if (!resolved.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error('outside repository');
      if (!documents.has(resolved)) documents.set(resolved, await readFile(resolved, 'utf8'));
      if (fragment && !anchors(documents.get(resolved)).has(decodeURIComponent(fragment))) throw new Error('missing anchor');
    } catch (error) {
      errors.push(`Broken catalogue link: ${target} (${error.code || error.message})`);
    }
  }
}

/**
 * @param {string} text catalogue markdown
 * @param {{ root?: string, previousIds?: Iterable<string> }} options previousIds are the entry IDs
 *   at the base revision; each must still be an entry or a retired alias.
 */
export async function validateReploidCriticalUserJourneys(text, { root = PROJECT_ROOT, previousIds = [] } = {}) {
  const catalogue = parseJourneyCatalogue(text);
  const errors = [...catalogue.errors];
  for (const entry of catalogue.entries.values()) checkEntry(entry, errors);
  checkReferences(catalogue, text, previousIds, errors);
  checkOwnerText(text, errors);
  checkScenarioTable(text, errors);
  await checkLinks(text, root, errors);
  return [...new Set(errors)];
}

// The revision the change is measured against: JOURNEY_BASE_REF, else origin/main's merge base,
// else the parent commit when the branch is origin/main itself. No git history means no check.
export function previousCatalogueIds(root = PROJECT_ROOT, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    let ref = env.JOURNEY_BASE_REF;
    if (!ref) {
      const head = git('rev-parse', 'HEAD');
      const base = git('merge-base', 'HEAD', 'origin/main');
      ref = base === head ? 'HEAD~1' : base;
    }
    const previous = git('show', `${ref}:${CATALOGUE_PATH}`);
    return [...previous.matchAll(/^### ([A-Z]+-\d{2}) — /gm)].map(match => match[1]);
  } catch {
    return [];
  }
}

export async function loadJourneyCatalogue(root = PROJECT_ROOT) {
  return parseJourneyCatalogue(await readFile(path.join(root, CATALOGUE_PATH), 'utf8'));
}

export async function verifyReploidCriticalUserJourneys() {
  return validateReploidCriticalUserJourneys(await readFile(path.join(PROJECT_ROOT, CATALOGUE_PATH), 'utf8'),
    { previousIds: previousCatalogueIds() });
}
