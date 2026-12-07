import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROOT } from '../../scripts/critical-user-journey-contract.js';
import {
  EVIDENCE_STATUSES,
  GROUP_SIZE,
  parseJourneyCatalogue,
  validateReploidCriticalUserJourneys
} from '../../scripts/verify-reploid-critical-user-journeys.js';

const catalogue = readFileSync(`${PROJECT_ROOT}/docs/critical-user-journeys.md`, 'utf8');
const validate = validateReploidCriticalUserJourneys;
const entryOf = (id) => catalogue.match(new RegExp(`### ${id}[^]*?(?=\\n#{2,3} )`))[0];

describe('Reploid journey catalogue integrity (not runtime qualification)', () => {
  it('validates the actual catalogue, evidence links, anchors and scenario references', async () => {
    expect(await validate(catalogue)).toEqual([]);
  });

  it('organizes entries by kind: actor groups of four to eight, shared checks, network scenarios and the release checklist', () => {
    const { entries, retired } = parseJourneyCatalogue(catalogue);
    const byKind = (kind) => [...entries.values()].filter(entry => entry.kind === kind).map(entry => entry.id);
    expect(byKind('release')).toEqual(['FIRST-01', 'FIRST-02', 'FIRST-03', 'FIRST-04']);
    expect(byKind('shared')).toEqual(['CHECK-01']);
    expect(byKind('scenario')).toEqual(['NET-01', 'NET-02', 'NET-03', 'NET-04', 'NET-05']);
    const groups = new Map();
    for (const entry of entries.values()) {
      if (entry.kind === 'journey') groups.set(entry.section, (groups.get(entry.section) || 0) + 1);
    }
    expect(groups.size).toBe(4);
    for (const size of groups.values()) {
      expect(size).toBeGreaterThanOrEqual(GROUP_SIZE.min);
      expect(size).toBeLessThanOrEqual(GROUP_SIZE.max);
    }
    // Five merges and the 25 renames that gave each section one prefix.
    expect(retired.size).toBe(30);
    expect(retired.get('CHAT-02').now).toBe('REQ-01');
    expect(retired.get('TRUST-01').now).toBe('CHECK-01');
    expect(retired.get('MESH-06').now).toBe('GIVE-06');
    for (const entry of entries.values()) {
      const prefix = { release: 'FIRST', shared: 'CHECK', scenario: 'NET' }[entry.kind]
        ?? { Requester: 'REQ', Contributor: 'GIVE', 'Operator: delegated work': 'JOB' }[entry.section] ?? 'OPS';
      expect(entry.id.startsWith(`${prefix}-`)).toBe(true);
    }
  });

  it('detects duplicate IDs, malformed headings, wrong prefixes and entries outside the catalogue sections', async () => {
    expect(await validate(catalogue.replace('### REQ-02 —', '### GIVE-09 —')))
      .toContain('GIVE-09: entries under "Requester" use the REQ prefix');
    expect(await validate(catalogue.replace('### REQ-02 —', '### REQ-01 —'))).toContain('Duplicate journey ID: REQ-01');
    expect(await validate(catalogue.replace('### REQ-01 —', '### CHAT-1 —')))
      .toContain('Malformed journey heading: CHAT-1 — Ask and continue without downloading model weights');
    const moved = catalogue.replace(entryOf('OPS-06'), '').replace('## Mapping the earlier seven examples', `${entryOf('OPS-06')}\n\n## Mapping the earlier seven examples`);
    expect(await validate(moved)).toContain('OPS-06: entry is outside the catalogue sections (found under "Coverage matrix")');
  });

  it('keeps each actor group between four and eight journeys', async () => {
    const shrunk = ['OPS-05', 'OPS-06', 'OPS-03'].reduce((text, id) => text.replace(entryOf(id), ''), catalogue)
      .replaceAll(/\bOPS-0[356]\b/g, 'OPS-01');
    expect(await validate(shrunk))
      .toContain('Journey group "Operator: trust, change and integration" holds 3 journeys; keep each group between 4 and 8');
  });

  it('never loses an ID: removed IDs must be retired, and retired IDs map to current entries', async () => {
    const previousIds = [...catalogue.matchAll(/^### ([A-Z]+-\d{2}) — /gm)].map(match => match[1]);
    expect(await validate(catalogue, { previousIds: [...previousIds, 'CHAT-02'] })).toEqual([]);
    expect(await validate(catalogue, { previousIds: [...previousIds, 'CHAT-09'] }))
      .toContain('Journey ID removed without retiring it: CHAT-09');
    expect(await validate(catalogue.replace('| CHAT-02 | REQ-01 |', '| CHAT-02 | CHAT-09 |')))
      .toContain('Retired ID CHAT-02 must map to a current entry, not CHAT-09');
    expect(await validate(catalogue.replace('| CHAT-02 | REQ-01 |', '| CHAT-02 | FIRST-02 |')))
      .toContain('Retired ID CHAT-02 must map to a current entry, not FIRST-02');
    expect(await validate(catalogue.replace('### REQ-02 —', '### CHAT-02 —'))).toContain('Retired ID is still a heading: CHAT-02');
  });

  it('cites a retired ID only as "formerly", and rejects unknown references', async () => {
    const line = catalogue.split('\n').findIndex(text => text.startsWith('| Ordinary conversation |')) + 1;
    expect(await validate(catalogue.replace('| Ordinary conversation | REQ-01,', '| Ordinary conversation | CHAT-02,')))
      .toContain(`Line ${line} cites retired CHAT-02; cite REQ-01`);
    expect(await validate(catalogue.replace('| Ordinary conversation | REQ-01,', '| Ordinary conversation | CHAT-99,')))
      .toContain('Unknown journey reference: CHAT-99');
  });

  it('rejects absent, empty and repeated required fields', async () => {
    for (const replacement of ['', '- **Successful outcome:**', '- **Successful outcome:** yes\n- **Successful outcome:** again']) {
      expect(await validate(catalogue.replace(/^- \*\*Successful outcome:\*\*.*$/m, replacement)))
        .toContain('REQ-01: require one nonempty Successful outcome field');
    }
  });

  it('requires linked evidence and rejects missing files, anchors and escaped paths', async () => {
    expect(await validate(catalogue.replace(/^- \*\*Acceptance evidence:\*\*.*$/m, '- **Acceptance evidence:** no proof linked')))
      .toContain('REQ-01: acceptance evidence requires a link');
    for (const link of ['../missing-proof.md', '../ROADMAP.md#missing-anchor', '../../outside.md', '#missing-anchor']) {
      expect((await validate(catalogue + `\n[bad evidence](${link})\n`)).some(error => error.startsWith(`Broken catalogue link: ${link}`))).toBe(true);
    }
  });

  it('rejects ambiguous and missing scenario references and malformed rows', async () => {
    expect(await validate(catalogue.replace('| Ordinary conversation | REQ-01,', '| Ordinary conversation | REQ-01/05,')))
      .toContain('Scenario must list explicit journey IDs: Ordinary conversation');
    expect(await validate(catalogue.replace('| Scenario | Journeys exercised |', '| Other | Journeys exercised |')))
      .toContain('Missing scenario coverage table');
    const broken = '| Ordinary conversation | REQ-01 | broken row without end pipe';
    expect(await validate(catalogue.replace(/^\| Ordinary conversation \|.*$/m, broken)))
      .toContain(`Incomplete scenario: ${broken}`);
  });

  it('gives every entry acceptance criteria and an evidence status from the allowed set', async () => {
    const { entries } = parseJourneyCatalogue(catalogue);
    for (const entry of entries.values()) {
      if (entry.kind === 'release') continue;
      expect(entry.criteria).toBeGreaterThan(0);
      expect(EVIDENCE_STATUSES.some(value => entry.fields.get('Evidence status')[0].startsWith(value))).toBe(true);
    }
    expect(await validate(catalogue.replace(/^(### REQ-01[^]*?)- \*\*Evidence status:\*\* .*$/m, '$1- **Evidence status:** mostly fine.')))
      .toContain('REQ-01: evidence status must start with one of: not shown, source integration, physical acceptance, release qualified');
    expect(await validate(catalogue.replace(/^(### OPS-04[^]*?)- \*\*Acceptance criteria:\*\*\n(?: {2}\d+\. .*\n)+/m, '$1')))
      .toContain('OPS-04: require one nonempty Acceptance criteria field');
    expect(await validate(catalogue.replace(/^(### GIVE-06[^]*?)- \*\*Evidence status:\*\* .*$/m, '$1- **Evidence status:** physical acceptance on one laptop.')))
      .toContain('GIVE-06: physical acceptance must name its retained receipt or commit');
  });

  it('keeps the four first-visit promises as a checklist over catalogue journeys', async () => {
    expect(await validate(catalogue.replace('- **Covers:** GIVE-01, GIVE-02, GIVE-05, REQ-03', '- **Covers:** GIVE-01, CONTRIB-09')))
      .toContain('FIRST-03: covers unknown catalogue journey CONTRIB-09');
    expect(await validate(catalogue.replace('- **Covers:** GIVE-06', '- **Covers:** FIRST-01')))
      .toContain('FIRST-04: Covers entry is not a catalogue journey ID: FIRST-01');
    expect(await validate(catalogue.replace('- **Covers:** GIVE-06\n', '')))
      .toContain('FIRST-04: require one nonempty Covers field');
    expect(await validate(catalogue.replace(/^- \*\*Shared checks:\*\* CHECK-01$/m, '- **Shared checks:** OPS-01')))
      .toContain('REQ-01: Shared checks entry is not a shared check: OPS-01');
  });

  it("requires the owner's block of four promises and its acceptance line, without pinning its wording", async () => {
    expect(await validate(catalogue.replace('get an answer without configuring', 'get an answer without setting up'))).toEqual([]);
    expect(await validate(catalogue.replace('<!-- owner-text:end -->', '')))
      .toContain("Missing the owner's first-visit journeys between owner-text markers");
    expect(await validate(catalogue.replace(/^4\. \*\*Inspect the mesh\.\*\*/m, 'Inspect the mesh.')))
      .toContain("The owner's first-visit block must hold four numbered promises and an Acceptance line");
  });

  it('allows additional journeys and variable-length flows', async () => {
    const extended = catalogue.replace('## Shared checks', `${entryOf('OPS-05').replaceAll('OPS-05', 'OPS-07')}\n\n## Shared checks`)
      .replace(/^- \*\*Main flow:\*\*.*$/m, '- **Main flow:** Ask and receive an accepted answer.');
    expect(await validate(extended)).toEqual([]);
  });
});
