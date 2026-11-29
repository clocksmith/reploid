/**
 * JS / TS / TSX / React AST analyzer for the changed-code quality ratchet.
 * Computes ESLint classic cyclomatic complexity, nonblank/non-comment lines,
 * stable enclosing-scope + AST shape fingerprints, and swallowed-error findings.
 */

import crypto from 'node:crypto';
import { parse } from '@babel/parser';
import { extractWaivers } from './scope.js';

const FUNCTION_NODE_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
]);

const COMPLEXITY_NODE_TYPES = new Set([
  'IfStatement',
  'ConditionalExpression',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'CatchClause',
  'LogicalExpression',
  'AssignmentPattern',
]);

const LOGICAL_ASSIGN_OPS = new Set(['&&=', '||=', '??=']);

const IGNORED_AST_KEYS = new Set([
  'loc', 'start', 'end', 'extra', 'comments',
  'leadingComments', 'trailingComments', 'innerComments', 'range', 'tokens',
]);

function parserPluginsForPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  const isTs = lower.endsWith('.ts') || lower.endsWith('.tsx');
  const plugins = ['importAttributes', 'decorators-legacy', 'explicitResourceManagement'];
  if (isTs) plugins.push('typescript');
  if (!lower.endsWith('.ts')) plugins.push('jsx');
  return plugins;
}

function isAstNode(value) {
  return Boolean(value && typeof value === 'object' && typeof value.type === 'string');
}

function walkChildren(node, visitor) {
  for (const key of Object.keys(node)) {
    if (IGNORED_AST_KEYS.has(key)) continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (isAstNode(item)) visitor(item, node, key);
      }
    } else if (isAstNode(child)) {
      visitor(child, node, key);
    }
  }
}

function propertyKeyName(keyNode, computed = false) {
  if (!keyNode) return null;
  if (computed) return null;
  if (keyNode.type === 'Identifier' || keyNode.type === 'PrivateName') {
    return keyNode.type === 'PrivateName' ? `#${keyNode.id?.name}` : keyNode.name;
  }
  if (keyNode.type === 'StringLiteral' || keyNode.type === 'NumericLiteral') {
    return String(keyNode.value);
  }
  return null;
}

function memberPathName(node) {
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed) {
    const left = memberPathName(node.object);
    const right = propertyKeyName(node.property, false);
    return left && right ? `${left}.${right}` : right;
  }
  return null;
}

const METHOD_TYPES = new Set(['ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);
const PROPERTY_PARENT_TYPES = new Set(['ObjectProperty', 'ClassProperty', 'ClassPrivateProperty']);

function inferParentBindingName(parent, parentKey) {
  if (!parent) return null;
  if (parent.type === 'VariableDeclarator' && parentKey === 'init' && parent.id && parent.id.type === 'Identifier') {
    return parent.id.name;
  }
  if (PROPERTY_PARENT_TYPES.has(parent.type) && parentKey === 'value') {
    return propertyKeyName(parent.key, parent.computed);
  }
  if (parent.type === 'AssignmentExpression' && parentKey === 'right') {
    return memberPathName(parent.left);
  }
  if (parent.type === 'ExportDefaultDeclaration' && parentKey === 'declaration') {
    return 'default';
  }
  return null;
}

function inferFunctionName(node, parent, parentKey) {
  if (node.id && node.id.name) return { name: node.id.name, isNamed: true };
  if (METHOD_TYPES.has(node.type)) {
    const keyName = propertyKeyName(node.key, node.computed);
    if (keyName) {
      const prefix = node.kind === 'get' || node.kind === 'set' ? `${node.kind} ` : '';
      return { name: `${prefix}${keyName}`, isNamed: true };
    }
  }
  const bound = inferParentBindingName(parent, parentKey);
  if (bound) return { name: bound, isNamed: true };
  return { name: '<anonymous>', isNamed: false };
}

function buildCommentLineRanges(comments = []) {
  return comments.map((comment) => ({
    startLine: comment.loc?.start?.line ?? 0,
    startCol: comment.loc?.start?.column ?? 0,
    endLine: comment.loc?.end?.line ?? 0,
    endCol: comment.loc?.end?.column ?? 0,
  }));
}

function stripCommentsFromLine(lineText, lineNumber, commentRanges) {
  let text = lineText;
  for (const range of commentRanges) {
    if (lineNumber < range.startLine || lineNumber > range.endLine) continue;
    if (range.startLine === range.endLine) {
      text = `${text.slice(0, range.startCol)}${' '.repeat(Math.max(0, range.endCol - range.startCol))}${text.slice(range.endCol)}`;
    } else if (lineNumber === range.startLine) {
      text = text.slice(0, range.startCol);
    } else if (lineNumber === range.endLine) {
      text = `${' '.repeat(range.endCol)}${text.slice(range.endCol)}`;
    } else {
      return '';
    }
  }
  return text;
}

function buildCodeLineMask(source, comments) {
  const rawLines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  const ranges = buildCommentLineRanges(comments);
  const isCodeLine = new Uint8Array(rawLines.length + 1);
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNum = idx + 1;
    const stripped = stripCommentsFromLine(rawLines[idx], lineNum, ranges);
    if (stripped.trim().length > 0) isCodeLine[lineNum] = 1;
  }
  return isCodeLine;
}

function countNonblankNonCommentLines(loc, isCodeLine) {
  if (!loc?.start || !loc?.end) return 0;
  let count = 0;
  for (let line = loc.start.line; line <= loc.end.line; line += 1) {
    if (isCodeLine[line]) count += 1;
  }
  return count;
}

function isNestedCodePathBoundary(node, parent, parentKey) {
  if (FUNCTION_NODE_TYPES.has(node.type)) return true;
  if (node.type === 'StaticBlock') return true;
  if ((parent?.type === 'ClassProperty' || parent?.type === 'ClassPrivateProperty') && parentKey === 'value') {
    return true;
  }
  return false;
}

function nodeComplexityIncrement(node) {
  if (COMPLEXITY_NODE_TYPES.has(node.type)) return 1;
  if (node.type === 'SwitchCase' && node.test != null) return 1;
  if (node.type === 'AssignmentExpression' && LOGICAL_ASSIGN_OPS.has(node.operator)) return 1;
  if ((node.type === 'OptionalMemberExpression' || node.type === 'OptionalCallExpression') && node.optional === true) {
    return 1;
  }
  return 0;
}

function computeFunctionComplexity(fnNode) {
  let complexity = 1;
  const visit = (node, parent, parentKey) => {
    if (isNestedCodePathBoundary(node, parent, parentKey)) return;
    complexity += nodeComplexityIncrement(node);
    walkChildren(node, visit);
  };
  walkChildren(fnNode, visit);
  return complexity;
}

function serializeAstShape(node, tokens) {
  if (!isAstNode(node)) return '';
  let tag = node.type;
  if (node.type === 'Identifier') tag += `:${node.name}`;
  else if (node.type === 'StringLiteral' || node.type === 'NumericLiteral' || node.type === 'BooleanLiteral') {
    tag += `:${String(node.value)}`;
  } else if (node.operator) {
    tag += `:${node.operator}`;
  }
  tokens.push(tag);
  const parts = [tag];
  for (const key of Object.keys(node)) {
    if (IGNORED_AST_KEYS.has(key)) continue;
    const child = node[key];
    if (Array.isArray(child)) {
      const items = child.filter(isAstNode).map((item) => serializeAstShape(item, tokens));
      if (items.length) parts.push(`${key}=[${items.join(',')}]`);
    } else if (isAstNode(child)) {
      parts.push(`${key}=${serializeAstShape(child, tokens)}`);
    }
  }
  return `(${parts.join(' ')})`;
}

function computeShapeFingerprint(fnNode) {
  const tokens = [];
  const canonical = serializeAstShape(fnNode, tokens);
  const shapeHash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  return { shapeHash, structuralTokens: tokens };
}

function hasCommentInSpan(comments, startOffset, endOffset) {
  for (const comment of comments) {
    if (comment.start >= startOffset && comment.end <= endOffset) return true;
  }
  return false;
}

function isSwallowedCallback(argNode, comments) {
  if (!argNode || (argNode.type !== 'ArrowFunctionExpression' && argNode.type !== 'FunctionExpression')) {
    return false;
  }
  if (argNode.body?.type === 'BlockStatement') {
    if (argNode.body.body.length > 0) return false;
    return !hasCommentInSpan(comments, argNode.start, argNode.end);
  }
  if (argNode.body?.type === 'NullLiteral') {
    return !hasCommentInSpan(comments, argNode.start, argNode.end);
  }
  if (argNode.body?.type === 'Identifier' && argNode.body.name === 'undefined') {
    return !hasCommentInSpan(comments, argNode.start, argNode.end);
  }
  return false;
}

function buildScopePath(scopeStack) {
  return scopeStack.length ? scopeStack.join(' > ') : '<module>';
}

function detectSilentCatch(node, comments, scopePath) {
  if (node.type !== 'CatchClause') return null;
  const body = node.body;
  if (!body || body.type !== 'BlockStatement' || body.body.length > 0) return null;
  if (hasCommentInSpan(comments, body.start, body.end)) return null;
  return {
    rule: 'silent-catch',
    enclosingScope: scopePath,
    line: node.loc ? node.loc.start.line : 0,
    shapeHash: computeShapeFingerprint(node).shapeHash,
    reason: 'Empty catch block swallows errors without a comment explaining why.',
  };
}

function detectSwallowedPromise(node, comments, scopePath) {
  if (node.type !== 'CallExpression') return null;
  const callee = node.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return null;
  if (!callee.property || callee.property.name !== 'catch') return null;
  if (!node.arguments.length || !isSwallowedCallback(node.arguments[0], comments)) return null;
  return {
    rule: 'swallowed-promise',
    enclosingScope: scopePath,
    line: node.loc ? node.loc.start.line : 0,
    shapeHash: computeShapeFingerprint(node).shapeHash,
    reason: 'Promise .catch() handler swallows rejection without a comment explaining why.',
  };
}

function detectSwallowedError(node, comments, scopePath) {
  return detectSilentCatch(node, comments, scopePath)
    || detectSwallowedPromise(node, comments, scopePath);
}

function buildFunctionRecord(node, parent, parentKey, enclosingScope, isCodeLine) {
  const { name, isNamed } = inferFunctionName(node, parent, parentKey);
  const { shapeHash, structuralTokens } = computeShapeFingerprint(node);
  const displayName = enclosingScope === '<module>' ? name : `${enclosingScope} > ${name}`;
  return {
    name,
    isNamed,
    enclosingScope,
    displayName,
    line: node.loc ? node.loc.start.line : 0,
    endLine: node.loc ? node.loc.end.line : 0,
    complexity: computeFunctionComplexity(node),
    lines: countNonblankNonCommentLines(node.loc, isCodeLine),
    shapeHash,
    structuralTokens,
  };
}

function getNamedClassId(node) {
  if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') return null;
  return node.id ? node.id.name : null;
}

export function analyzeSourceFile(source, filePath) {
  let ast;
  try {
    ast = parse(String(source || ''), {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      errorRecovery: false,
      plugins: parserPluginsForPath(filePath),
    });
  } catch (error) {
    return {
      ok: false,
      filePath,
      parseError: {
        line: error && error.loc ? error.loc.line : 1,
        column: error && error.loc ? error.loc.column : 0,
        message: error instanceof Error ? error.message : String(error),
      },
      functions: [],
      swallowedErrors: [],
      waivers: [],
    };
  }

  const comments = ast.comments || [];
  const isCodeLine = buildCodeLineMask(source, comments);
  const waivers = extractWaivers(comments);
  const functions = [];
  const swallowedErrors = [];
  const scopeStack = [];

  const visit = (node, parent, parentKey) => {
    const className = getNamedClassId(node);
    if (className) scopeStack.push(className);

    const swallowed = detectSwallowedError(node, comments, buildScopePath(scopeStack));
    if (swallowed) swallowedErrors.push(swallowed);

    let pushedFn = false;
    if (FUNCTION_NODE_TYPES.has(node.type)) {
      const record = buildFunctionRecord(node, parent, parentKey, buildScopePath(scopeStack), isCodeLine);
      functions.push(record);
      if (record.isNamed) {
        scopeStack.push(record.name);
        pushedFn = true;
      }
    }

    walkChildren(node, visit);
    if (pushedFn) scopeStack.pop();
    if (className) scopeStack.pop();
  };

  visit(ast.program, null, null);
  return { ok: true, filePath, parseError: null, functions, swallowedErrors, waivers };
}
