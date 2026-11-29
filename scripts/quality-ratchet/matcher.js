/**
 * Function-identity matcher and ratchet evaluator for changed files.
 * Matches by named enclosing scope and stable AST shape (never line number or sibling order),
 * detects copied oversized functions as new debt, and flags ambiguous pairings for review.
 */

import { DEFAULT_THRESHOLDS, findApplicableWaiver } from './scope.js';

const SIMILARITY_MIN = 0.65;
const SIMILARITY_MARGIN = 0.15;

function toTokenCounts(tokens) {
  const counts = new Map();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  return counts;
}

function multisetJaccard(leftTokens, rightTokens) {
  if (!leftTokens.length && !rightTokens.length) return 1;
  const left = toTokenCounts(leftTokens);
  const right = toTokenCounts(rightTokens);
  let intersection = 0;
  let union = 0;
  const keys = new Set([...left.keys(), ...right.keys()]);
  for (const key of keys) {
    const a = left.get(key) || 0;
    const b = right.get(key) || 0;
    intersection += Math.min(a, b);
    union += Math.max(a, b);
  }
  return union === 0 ? 1 : intersection / union;
}

function isOversized(fn, thresholds) {
  return fn.complexity > thresholds.maxComplexity || fn.lines > thresholds.maxLines;
}

function groupByKey(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

function matchExactNamed(beforeFns, afterFns, usedBefore, usedAfter, pairs) {
  const beforeNamed = groupByKey(
    beforeFns.filter((fn) => fn.isNamed),
    (fn) => `${fn.enclosingScope}\0${fn.name}`
  );
  const afterNamed = groupByKey(
    afterFns.filter((fn) => fn.isNamed),
    (fn) => `${fn.enclosingScope}\0${fn.name}`
  );

  for (const [key, afterList] of afterNamed.entries()) {
    const beforeList = beforeNamed.get(key) || [];
    if (beforeList.length === 1 && afterList.length === 1) {
      usedBefore.add(beforeList[0]);
      usedAfter.add(afterList[0]);
      pairs.push({ kind: 'matched', before: beforeList[0], after: afterList[0], matchBy: 'scope+name' });
    }
  }
}

function matchExactShapeInScope(beforeList, afterList, usedBefore, usedAfter, pairs) {
  const beforeByShape = groupByKey(beforeList, (fn) => fn.shapeHash);
  const afterByShape = groupByKey(afterList, (fn) => fn.shapeHash);

  for (const [shapeHash, afterGroup] of afterByShape.entries()) {
    const beforeGroup = beforeByShape.get(shapeHash) || [];
    const pairCount = Math.min(beforeGroup.length, afterGroup.length);
    for (let i = 0; i < pairCount; i += 1) {
      usedBefore.add(beforeGroup[i]);
      usedAfter.add(afterGroup[i]);
      pairs.push({ kind: 'matched', before: beforeGroup[i], after: afterGroup[i], matchBy: 'scope+shape' });
    }
    // Any extra after copies beyond beforeGroup.length remain unmatched and are scored as NEW debt!
  }
}

function flagOversizedAmbiguous(afterList, thresholds, usedAfter, pairs, reasonFn) {
  for (const afterFn of afterList) {
    if (!isOversized(afterFn, thresholds)) continue;
    usedAfter.add(afterFn);
    pairs.push({ kind: 'ambiguous', before: null, after: afterFn, reason: reasonFn(afterFn) });
  }
}

function collectSimilarityClaims(remBefore, remAfter, thresholds, usedAfter, pairs) {
  const claimedBefore = new Map();
  for (const afterFn of remAfter) {
    const candidates = remBefore
      .map((beforeFn) => ({ beforeFn, similarity: multisetJaccard(beforeFn.structuralTokens, afterFn.structuralTokens) }))
      .sort((a, b) => b.similarity - a.similarity);
    const top = candidates[0];
    const second = candidates[1];
    if (!top || top.similarity < SIMILARITY_MIN) continue;
    if (second && (top.similarity - second.similarity) < SIMILARITY_MARGIN) {
      flagOversizedAmbiguous([afterFn], thresholds, usedAfter, pairs, (fn) => (
        `Ambiguous AST similarity between multiple anonymous siblings in "${fn.enclosingScope}".`
      ));
      continue;
    }
    if (!claimedBefore.has(top.beforeFn)) claimedBefore.set(top.beforeFn, []);
    claimedBefore.get(top.beforeFn).push(afterFn);
  }
  return claimedBefore;
}

function resolveAnonymousScope(beforeAnon, afterAnon, thresholds, usedBefore, usedAfter, pairs) {
  const remBefore = beforeAnon.filter((fn) => !usedBefore.has(fn));
  const remAfter = afterAnon.filter((fn) => !usedAfter.has(fn));
  if (!remBefore.length || !remAfter.length) return;

  const beforeShapeCounts = groupByKey(remBefore, (fn) => fn.shapeHash);
  const hasDuplicateBeforeSiblings = [...beforeShapeCounts.values()].some((group) => group.length > 1);
  if (hasDuplicateBeforeSiblings) {
    flagOversizedAmbiguous(remAfter, thresholds, usedAfter, pairs, (fn) => (
      `Ambiguous pairing among duplicate anonymous siblings in "${fn.enclosingScope}".`
    ));
    return;
  }

  const claimedBefore = collectSimilarityClaims(remBefore, remAfter, thresholds, usedAfter, pairs);
  for (const [beforeFn, claimants] of claimedBefore.entries()) {
    if (claimants.length === 1) {
      usedBefore.add(beforeFn);
      usedAfter.add(claimants[0]);
      pairs.push({ kind: 'matched', before: beforeFn, after: claimants[0], matchBy: 'scope+ast-similarity' });
    } else {
      flagOversizedAmbiguous(claimants, thresholds, usedAfter, pairs, (fn) => (
        `Multiple edited anonymous callbacks in "${fn.enclosingScope}" match one prior callback.`
      ));
    }
  }
}

export function matchFunctions(beforeFns, afterFns, thresholds = DEFAULT_THRESHOLDS) {
  const usedBefore = new Set();
  const usedAfter = new Set();
  const pairs = [];

  // 1. Unique (enclosingScope, name) matches for named functions (handles moves & renames).
  matchExactNamed(beforeFns, afterFns, usedBefore, usedAfter, pairs);

  // 2. Remaining functions grouped by enclosingScope: exact AST shape 1-to-1 (handles formatting & moved anonymous).
  const scopes = new Set([
    ...beforeFns.filter((fn) => !usedBefore.has(fn)).map((fn) => fn.enclosingScope),
    ...afterFns.filter((fn) => !usedAfter.has(fn)).map((fn) => fn.enclosingScope),
  ]);

  for (const scope of scopes) {
    const remBefore = beforeFns.filter((fn) => !usedBefore.has(fn) && fn.enclosingScope === scope);
    const remAfter = afterFns.filter((fn) => !usedAfter.has(fn) && fn.enclosingScope === scope);
    matchExactShapeInScope(remBefore, remAfter, usedBefore, usedAfter, pairs);

    const beforeAnon = remBefore.filter((fn) => !usedBefore.has(fn) && !fn.isNamed);
    const afterAnon = remAfter.filter((fn) => !usedAfter.has(fn) && !fn.isNamed);
    resolveAnonymousScope(beforeAnon, afterAnon, thresholds, usedBefore, usedAfter, pairs);
  }

  // 3. Unmatched after functions are NEW (includes copied oversized functions!).
  for (const afterFn of afterFns) {
    if (!usedAfter.has(afterFn)) {
      pairs.push({ kind: 'new', before: null, after: afterFn, matchBy: 'new' });
    }
  }

  return pairs;
}

function resolveWaiverScope(rule) {
  if (rule === 'new-complexity' || rule === 'complexity-regression') return 'complexity';
  if (rule === 'new-lines' || rule === 'lines-regression') return 'lines';
  return rule;
}

function recordFindingWithWaiver(findings, waivers, referenceDate, finding) {
  const waiverScope = resolveWaiverScope(finding.rule);
  const check = findApplicableWaiver(waivers, finding.line, waiverScope, referenceDate);
  if (check.status === 'active') return;
  if (check.status === 'expired') {
    findings.push({
      ...finding,
      rule: 'expired-waiver',
      reason: `Waiver by ${check.waiver.owner} expired on ${check.waiver.expires} (reference date ${referenceDate}): ${finding.reason}`,
    });
    return;
  }
  if (check.status === 'invalid') {
    findings.push({
      ...finding,
      rule: 'invalid-waiver',
      reason: `Malformed quality-waiver (${check.waiver.errors.join(', ')}): ${finding.reason}`,
    });
    return;
  }
  findings.push(finding);
}

function evaluateFunctionPair(pair, context, findings) {
  const { base, filePath, previousFilePath, thresholds, waivers, referenceDate } = context;
  const fn = pair.after;
  const baseInfo = {
    base,
    file: filePath,
    previousFile: previousFilePath && previousFilePath !== filePath ? previousFilePath : null,
    function: fn.displayName,
    line: fn.line,
  };

  if (pair.kind === 'ambiguous') {
    recordFindingWithWaiver(findings, waivers, referenceDate, {
      ...baseInfo,
      rule: 'ambiguous-match',
      before: null,
      after: { complexity: fn.complexity, lines: fn.lines },
      threshold: thresholds,
      reason: pair.reason,
    });
    return;
  }

  if (pair.kind === 'new') {
    if (fn.complexity > thresholds.maxComplexity) {
      recordFindingWithWaiver(findings, waivers, referenceDate, {
        ...baseInfo,
        rule: 'new-complexity',
        before: null,
        after: fn.complexity,
        threshold: thresholds.maxComplexity,
        reason: `New or copied function has complexity ${fn.complexity} (max ${thresholds.maxComplexity}).`,
      });
    }
    if (fn.lines > thresholds.maxLines) {
      recordFindingWithWaiver(findings, waivers, referenceDate, {
        ...baseInfo,
        rule: 'new-lines',
        before: null,
        after: fn.lines,
        threshold: thresholds.maxLines,
        reason: `New or copied function has ${fn.lines} nonblank/non-comment lines (max ${thresholds.maxLines}).`,
      });
    }
    return;
  }

  if (fn.complexity > pair.before.complexity && fn.complexity > thresholds.maxComplexity) {
    recordFindingWithWaiver(findings, waivers, referenceDate, {
      ...baseInfo,
      rule: 'complexity-regression',
      before: pair.before.complexity,
      after: fn.complexity,
      threshold: thresholds.maxComplexity,
      reason: `Existing function complexity increased from ${pair.before.complexity} to ${fn.complexity} (threshold ${thresholds.maxComplexity}).`,
    });
  }
  if (fn.lines > pair.before.lines && fn.lines > thresholds.maxLines) {
    recordFindingWithWaiver(findings, waivers, referenceDate, {
      ...baseInfo,
      rule: 'lines-regression',
      before: pair.before.lines,
      after: fn.lines,
      threshold: thresholds.maxLines,
      reason: `Existing function nonblank/non-comment lines increased from ${pair.before.lines} to ${fn.lines} (threshold ${thresholds.maxLines}).`,
    });
  }
}

function evaluateSwallowedErrors(beforeErrors, afterErrors, context, findings) {
  const { base, filePath, previousFilePath, waivers, referenceDate } = context;
  const beforeCounts = new Map();
  for (const item of beforeErrors) {
    const key = `${item.enclosingScope}\0${item.rule}\0${item.shapeHash}`;
    beforeCounts.set(key, (beforeCounts.get(key) || 0) + 1);
  }
  for (const item of afterErrors) {
    const key = `${item.enclosingScope}\0${item.rule}\0${item.shapeHash}`;
    const remaining = beforeCounts.get(key) || 0;
    if (remaining > 0) {
      beforeCounts.set(key, remaining - 1);
      continue;
    }
    recordFindingWithWaiver(findings, waivers, referenceDate, {
      base,
      file: filePath,
      previousFile: previousFilePath && previousFilePath !== filePath ? previousFilePath : null,
      function: item.enclosingScope,
      line: item.line,
      rule: item.rule,
      before: 0,
      after: 1,
      threshold: 0,
      reason: item.reason,
    });
  }
}

function buildParseFailureFinding(base, filePath, previousFilePath, parseError) {
  return {
    base,
    file: filePath,
    previousFile: previousFilePath && previousFilePath !== filePath ? previousFilePath : null,
    function: '<parse>',
    line: parseError ? parseError.line : 1,
    rule: 'parse-error',
    before: null,
    after: null,
    threshold: null,
    reason: `Parse failure in covered file: ${parseError ? parseError.message : 'unknown syntax error'}`,
  };
}

export function evaluateFileRatchet(params) {
  const { base, filePath, afterAnalysis, referenceDate } = params;
  const previousFilePath = params.previousFilePath || null;
  const beforeAnalysis = params.beforeAnalysis || null;
  const isTest = params.isTest === true;
  const thresholds = params.thresholds || DEFAULT_THRESHOLDS;
  const findings = [];

  if (!afterAnalysis || !afterAnalysis.ok) {
    findings.push(buildParseFailureFinding(base, filePath, previousFilePath, afterAnalysis && afterAnalysis.parseError));
    return { findings, pairs: [] };
  }

  const beforeFns = beforeAnalysis && beforeAnalysis.ok ? beforeAnalysis.functions : [];
  const beforeSwallowed = beforeAnalysis && beforeAnalysis.ok ? beforeAnalysis.swallowedErrors : [];
  const context = { base, filePath, previousFilePath, thresholds, waivers: afterAnalysis.waivers, referenceDate };

  const pairs = isTest ? [] : matchFunctions(beforeFns, afterAnalysis.functions, thresholds);
  for (const pair of pairs) evaluateFunctionPair(pair, context, findings);
  evaluateSwallowedErrors(beforeSwallowed, afterAnalysis.swallowedErrors, context, findings);
  return { findings, pairs };
}
