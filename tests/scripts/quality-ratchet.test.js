import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Linter } from 'eslint';
import { analyzeSourceFile } from '../../scripts/quality-ratchet/ast-analysis.js';
import { evaluateFileRatchet } from '../../scripts/quality-ratchet/matcher.js';
import { runQualityRatchet, formatQualityReport } from '../../scripts/quality-ratchet/index.js';
import { classifyPath } from '../../scripts/quality-ratchet/scope.js';
import { lintChangedCode } from '../../scripts/lint-changed-code.js';

const REF_DATE = '2026-11-29';

function makeBranchyBody(branches, tag = 'x') {
  const lines = [`let acc_${tag} = 0;`];
  for (let i = 0; i < branches; i += 1) {
    lines.push(`if (input === ${i}) acc_${tag} += ${i + 1};`);
  }
  lines.push(`return acc_${tag};`);
  return lines.join('\n  ');
}

function evalPair(beforeSrc, afterSrc, opts = {}) {
  const filePath = opts.filePath || 'src/example.js';
  const previousFilePath = opts.previousFilePath || filePath;
  const beforeAnalysis = beforeSrc == null ? null : analyzeSourceFile(beforeSrc, previousFilePath);
  const afterAnalysis = analyzeSourceFile(afterSrc, filePath);
  return evaluateFileRatchet({
    base: 'abc1234',
    filePath,
    previousFilePath,
    beforeAnalysis,
    afterAnalysis,
    isTest: opts.isTest === true,
    referenceDate: opts.referenceDate || REF_DATE,
  });
}

describe('quality-ratchet AST parsing, metrics, and scope', () => {
  it('matches ESLint classic complexity on conversation-controller.js', () => {
    const filePath = 'apps/poolday/host/decisions/conversation-controller.js';
    const src = fs.readFileSync(new URL(`../../${filePath}`, import.meta.url), 'utf8');
    const analysis = analyzeSourceFile(src, filePath);
    assert.equal(analysis.ok, true);
    const byName = new Map(analysis.functions.map((fn) => [fn.name, fn]));
    const messages = new Linter().verify(src, [{
      languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
      rules: { complexity: ['error', 0] }
    }], { filename: filePath });
    const expected = new Map(messages.flatMap(({ ruleId, message }) => {
      const report = ruleId === 'complexity' && /^Function '([^']+)' has a complexity of (\d+)\./.exec(message);
      return report ? [[report[1], Number(report[2])]] : [];
    }));
    for (const name of ['project', 'advance', 'projectSheet']) {
      assert.ok(expected.has(name), `ESLint measured ${name}`);
      assert.equal(byName.get(name)?.complexity, expected.get(name), name);
    }
  });

  it('scores TypeScript and React TSX components and surfaces parse failures visibly', () => {
    const tsx = `
      import React from 'react';
      export function Badge({ status, count }: { status: string; count?: number }) {
        if (status === 'ready') return <span>{count ?? 0}</span>;
        return <span>{status}</span>;
      }
    `;
    const okAnalysis = analyzeSourceFile(tsx, 'apps/poolday-ui/src/Badge.tsx');
    assert.equal(okAnalysis.ok, true);
    assert.equal(okAnalysis.functions.length, 1);
    assert.equal(okAnalysis.functions[0].name, 'Badge');
    assert.equal(okAnalysis.functions[0].complexity, 3);

    const broken = evalPair('export const a = 1;\n', 'export function broken( { return 1; }\n', {
      filePath: 'apps/poolday-ui/src/Broken.tsx',
    });
    assert.equal(broken.findings.length, 1);
    assert.equal(broken.findings[0].rule, 'parse-error');
    assert.match(broken.findings[0].reason, /Parse failure in covered file/);
  });

  it('excludes generated/vendored/fixture paths and exempts tests only from size/complexity', () => {
    assert.equal(classifyPath('apps/poolday/ui/react/app.js').included, false);
    assert.equal(classifyPath('shared/vendor/foo.js').included, false);
    assert.equal(classifyPath('packages/poolday-dom/src/lifecycle.mjs').included, false);
    assert.equal(classifyPath('packages/poolday-ui/src/index.ts').included, true);
    assert.equal(classifyPath('tests/fixtures/sample.js').included, false);
    assert.equal(classifyPath('apps/poolday-ui/src/App.tsx').included, true);
    assert.equal(classifyPath('apps/poolday-ui/src/App.tsx').isTest, false);
    assert.equal(classifyPath('tests/unit/example.test.js').isTest, true);

    const testFile = `
      export function hugeTestHelper(input) {
        ${makeBranchyBody(22, 't')}
        try { doThing(); } catch {}
      }
    `;
    const res = evalPair('', testFile, { filePath: 'tests/unit/example.test.js', isTest: true });
    assert.deepEqual(res.findings.map((f) => f.rule), ['silent-catch']);
  });
});

describe('quality-ratchet function matching (7 core scenarios)', () => {
  it('1. matches moved named functions without false regression', () => {
    const before = `
      export function legacy(input) {
        ${makeBranchyBody(18, 'm')}
      }
      export function small() { return 1; }
    `;
    const after = `
      export function small() { return 1; }
      export function helper() { return 2; }
      export function legacy(input) {
        ${makeBranchyBody(18, 'm')}
      }
    `;
    assert.deepEqual(evalPair(before, after).findings, []);
  });

  it('2. matches functions across git file renames (-M) and flags true regressions', () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-ratchet-rename-'));
    try {
      const git = (args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
      git(['init']);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'Test']);
      fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
      const orig = `export function legacy(input) {\n  ${makeBranchyBody(18, 'r')}\n}\n`;
      fs.writeFileSync(path.join(repoDir, 'src/old-name.js'), orig);
      git(['add', '.']);
      git(['commit', '-m', 'base']);
      const baseRev = git(['rev-parse', 'HEAD']).trim();

      // Pure rename -> 0 findings (not treated as a brand-new oversized function!)
      git(['mv', 'src/old-name.js', 'src/new-name.js']);
      const pureRename = runQualityRatchet({ base: baseRev, local: true, cwd: repoDir, referenceDate: REF_DATE });
      assert.deepEqual(pureRename.findings, []);

      // Rename + complexity increase (19 -> 20) -> flagged as complexity-regression with previousFile!
      const worse = `export function legacy(input) {\n  ${makeBranchyBody(19, 'r')}\n}\n`;
      fs.writeFileSync(path.join(repoDir, 'src/new-name.js'), worse);
      const regressed = runQualityRatchet({ base: baseRev, local: true, cwd: repoDir, referenceDate: REF_DATE });
      assert.equal(regressed.findings.length, 1);
      assert.equal(regressed.findings[0].rule, 'complexity-regression');
      assert.equal(regressed.findings[0].previousFile, 'src/old-name.js');
      assert.equal(regressed.findings[0].before, 19);
      assert.equal(regressed.findings[0].after, 20);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('3. treats a copied oversized function as new debt', () => {
    const before = `
      export function legacy(input) {
        ${makeBranchyBody(18, 'c')}
      }
    `;
    const after = `
      export function legacy(input) {
        ${makeBranchyBody(18, 'c')}
      }
      export function legacyCopy(input) {
        ${makeBranchyBody(18, 'c')}
      }
    `;
    const res = evalPair(before, after);
    assert.equal(res.findings.length, 1);
    assert.equal(res.findings[0].rule, 'new-complexity');
    assert.equal(res.findings[0].function, 'legacyCopy');
    assert.equal(res.findings[0].before, null);
    assert.equal(res.findings[0].after, 19);
  });

  it('4. handles duplicate anonymous siblings cleanly and flags ambiguous edits', () => {
    const sibling = `(input) => {\n  ${makeBranchyBody(17, 'd')}\n}`;
    const before = `export function run(items) { return [items.map(${sibling}), items.map(${sibling})]; }`;
    // Unchanged duplicate siblings -> 0 findings
    assert.deepEqual(evalPair(before, before).findings, []);

    // Both identical oversized anonymous siblings edited differently -> ambiguous-match for review!
    const editedA = `(input) => {\n  ${makeBranchyBody(17, 'd')}\n  if (input === 99) return 99;\n}`;
    const editedB = `(input) => {\n  ${makeBranchyBody(17, 'd')}\n  if (input === 88) return 88;\n}`;
    const after = `export function run(items) { return [items.map(${editedA}), items.map(${editedB})]; }`;
    const res = evalPair(before, after);
    assert.ok(res.findings.length >= 1);
    assert.ok(res.findings.every((f) => f.rule === 'ambiguous-match'));
  });

  it('5. ignores formatting-only edits (whitespace, line wraps, comments)', () => {
    const before = `export function legacy(input) {\n  ${makeBranchyBody(18, 'f')}\n}\n`;
    const after = `
      // Added explanatory header comment
      export function legacy(
        input
      ) {
        // Inline comment and extra blank lines

        ${makeBranchyBody(18, 'f').split('\n').join('\n\n')}
      }
    `;
    assert.deepEqual(evalPair(before, after).findings, []);
  });

  it('6. passes when an oversized function is split into smaller responsibilities', () => {
    const before = `
      export function processOrder(input) {
        ${makeBranchyBody(22, 's')}
      }
    `;
    const after = `
      function handleLow(input) {
        ${makeBranchyBody(6, 'lo')}
      }
      function handleHigh(input) {
        ${makeBranchyBody(6, 'hi')}
      }
      export function processOrder(input) {
        return input < 10 ? handleLow(input) : handleHigh(input);
      }
    `;
    assert.deepEqual(evalPair(before, after).findings, []);
  });

  it('7. flags ambiguous AST pairing between distinct oversized anonymous siblings', () => {
    const bodyA = `(input) => {\n  ${makeBranchyBody(16, 'common')}\n  return input + 1;\n}`;
    const bodyB = `(input) => {\n  ${makeBranchyBody(16, 'common')}\n  return input + 2;\n}`;
    const before = `export function wire(list) { return [list.map(${bodyA}), list.map(${bodyB})]; }`;
    const editedA = `(input) => {\n  ${makeBranchyBody(16, 'common')}\n  return input + 3;\n}`;
    const editedB = `(input) => {\n  ${makeBranchyBody(16, 'common')}\n  return input + 4;\n}`;
    const after = `export function wire(list) { return [list.map(${editedA}), list.map(${editedB})]; }`;
    const res = evalPair(before, after);
    assert.ok(res.findings.some((f) => f.rule === 'ambiguous-match'));
  });
});

describe('quality-ratchet swallowed errors, waivers, and report-only vs enforce modes', () => {
  it('flags newly introduced silent catch and swallowed promise, allows commented catch', () => {
    const before = 'export function load() { return fetch("/a"); }\n';
    const after = `
      export function load() {
        try { JSON.parse('{}'); } catch {}
        try { JSON.parse('{}'); } catch { /* Deliberately ignore malformed optional cache */ }
        return fetch('/a').catch(() => {});
      }
    `;
    const res = evalPair(before, after);
    assert.deepEqual(res.findings.map((f) => f.rule), ['silent-catch', 'swallowed-promise']);
  });

  it('honors valid waivers, rejects malformed waivers, and expires waivers deterministically by referenceDate', () => {
    const active = `
      // quality-waiver: owner=alice scope=complexity reason="State machine split tracked in #42" expires=2026-12-15
      export function newComplex(input) {
        ${makeBranchyBody(18, 'w')}
      }
    `;
    assert.deepEqual(evalPair('', active, { referenceDate: '2026-11-29' }).findings, []);

    const expired = evalPair('', active, { referenceDate: '2026-12-16' });
    assert.equal(expired.findings.length, 1);
    assert.equal(expired.findings[0].rule, 'expired-waiver');
    assert.match(expired.findings[0].reason, /alice/);

    const malformed = `
      // quality-waiver: scope=complexity expires=2026-12-15
      export function badWaiver(input) {
        ${makeBranchyBody(18, 'bw')}
      }
    `;
    const badRes = evalPair('', malformed, { referenceDate: '2026-11-29' });
    assert.equal(badRes.findings.length, 1);
    assert.equal(badRes.findings[0].rule, 'invalid-waiver');
  });

  it('runs report-only without failing exit errors and fails in enforce mode', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reploid-ratchet-mode-'));
    try {
      const git = (args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
      git(['init']);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'Test']);
      fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'src/a.js'), 'export const x = 1;\n');
      git(['add', '.']);
      git(['commit', '-m', 'base']);
      const base = git(['rev-parse', 'HEAD']).trim();

      fs.writeFileSync(path.join(repoDir, 'src/a.js'), `export function big(input) {\n  ${makeBranchyBody(18, 'm')}\n}\n`);
      git(['add', '.']);
      git(['commit', '-m', 'add big']);

      const reportRes = await lintChangedCode({
        base, head: 'HEAD', cwd: repoDir, qualityMode: 'report', qualityOnly: true, referenceDate: REF_DATE,
      });
      assert.equal(reportRes.errors, 0);
      assert.equal(reportRes.qualityFindings.length, 1);
      assert.match(formatQualityReport(reportRes.qualityReport), /before=null after=19 threshold=15/);

      const enforceRes = await lintChangedCode({
        base, head: 'HEAD', cwd: repoDir, qualityMode: 'enforce', qualityOnly: true, referenceDate: REF_DATE,
      });
      assert.equal(enforceRes.errors, 1);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('skips TypeScript declaration files (.d.ts) in scope classification', () => {
    assert.deepEqual(classifyPath('packages/poolday-dom/src/index.d.ts'), {
      included: false,
      isTest: false,
      reason: 'declaration-file',
    });
  });
});
