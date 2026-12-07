#!/usr/bin/env node
/**
 * Verifies the RD design system of the Zero and X surfaces, and its separation from Poolday.
 *
 * RD bundle (styles/rd.css, the "bundle" in self/styles/rd.json):
 *   - Top level holds only @property, @keyframes and one `@layer rd` holding exactly one
 *     `@scope (:root) to (.pool-home)`. Every style rule sits inside that scope, so RD never
 *     styles Poolday markup, and inside the layer, so an unlayered Zero or X stylesheet always
 *     overrides it. (A scoped rule would otherwise beat an unscoped one of equal specificity.)
 *   - Tokens are declared only in the scope's `:scope` block and reference only tokens.
 *   - Primitives and components read tokens and --rd-param-* parameters, contain no colour
 *     literal, and follow the shared literal policy (scripts/lib/css-rules.js).
 *
 * Zero and X stylesheets (the "surfaces" in rd.json, every stylesheet under self/ that is
 * not the bundle):
 *   - read no Poolday token and select no Poolday class;
 *   - read only RD tokens, --rd-param-* parameters, or custom properties they define;
 *   - hold at most their recorded number of colour and length literals. The ratchet is one-way:
 *     a baseline may only fall relative to rd.json at the base revision (origin/main, or the
 *     previous commit when HEAD is origin/main; override with RD_BASELINE_REF), and a new
 *     surface starts at zero.
 *
 * Legacy capsule files (rd.json "legacyCapsuleFiles"): the Poolday-styled modules and stylesheet
 * that capsules saved before the RD split import by URL. They stay served, byte-frozen by
 * sha256, so those capsules still boot; no current source may import them.
 *
 * Boundary between the two systems:
 *   - Zero and X sources (self/zero, self/ui, self/x, self/host entries) name no pool-* class
 *     or --pool-* token and import no Poolday module or stylesheet.
 *   - Poolday sources import no RD module or stylesheet.
 *
 * Usage: node scripts/verify-rd-css.js [--counts]
 *   --counts  print each surface's current literal counts (to set a baseline)
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveServedFile } from '../server/browser-roots.js';
import {
  COLOR_LITERAL, literalViolations, namedColors, splitSelectors, stripComments, varRefs, walkDeclarations,
} from './lib/css-rules.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT, 'self/styles/rd.json');
const LAYER_PRELUDE = '@layer rd';
const SCOPE_PRELUDE = '@scope (:root) to (.pool-home)';
const POOL_GUARD = ':where(:not(.pool-home, .pool-home *))';
/* The token block: :scope directly inside the layer's scope. */
const isTokenBlock = (context) => context.length === 3 && context[2] === ':scope';
const PARAMETER_VAR = /^--rd-param-[\w-]+$/;
const isParameter = (name) => PARAMETER_VAR.test(name);

const violations = [];
const report = (file, line, message) => violations.push(`${file}:${line} ${message}`);
const relative = (file) => path.relative(ROOT, file);
const read = (file) => readFileSync(file, 'utf8');

/* Top-level statements of a stylesheet: [{ prelude, body, line }]. */
const topLevelBlocks = (clean) => {
  const blocks = [];
  let depth = 0, start = 0, prelude = '', line = 1, startLine = 1;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '\n') line += 1;
    if (ch === '{') {
      if (depth === 0) { prelude = clean.slice(start, i).trim(); start = i + 1; startLine = line; }
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) { blocks.push({ prelude, body: clean.slice(start, i), line: startLine }); start = i + 1; }
    } else if (ch === ';' && depth === 0) {
      blocks.push({ prelude: clean.slice(start, i).trim(), body: null, line });
      start = i + 1;
    }
  }
  return blocks;
};

const isKeyframes = (entry) => /^@(-[a-z]+-)?keyframes/.test(entry);

/* ---------- RD bundle ---------- */

const checkBundle = (servedPath) => {
  const file = relative(resolveServedFile(servedPath));
  const clean = stripComments(read(resolveServedFile(servedPath)));
  const layers = [];
  // A registered @property (an animatable angle, say) is a token the scope may read.
  const tokens = new Set();
  for (const block of topLevelBlocks(clean)) {
    if (block.prelude.startsWith('@property')) { tokens.add(block.prelude.split(/\s+/)[1]); continue; }
    if (isKeyframes(block.prelude)) continue;
    if (block.prelude.replace(/\s+/g, ' ') === LAYER_PRELUDE) { layers.push(block); continue; }
    report(file, block.line, `top-level "${block.prelude}" must sit inside ${LAYER_PRELUDE} { ${SCOPE_PRELUDE} }`);
  }
  if (layers.length !== 1) report(file, 1, `expected exactly one ${LAYER_PRELUDE} block, found ${layers.length}`);
  for (const layer of layers) {
    const inner = topLevelBlocks(layer.body);
    if (inner.length !== 1 || inner[0].prelude.replace(/\s+/g, ' ') !== SCOPE_PRELUDE) {
      report(file, layer.line, `${LAYER_PRELUDE} must hold exactly one ${SCOPE_PRELUDE} block`);
    }
  }

  walkDeclarations(clean, ({ property, line, context }) => {
    if (!property.startsWith('--')) return;
    const inTokenBlock = isTokenBlock(context);
    if (isParameter(property)) {
      if (inTokenBlock) report(file, line, `${property} is a parameter; set it in a component rule, not the token block`);
      return;
    }
    if (!inTokenBlock) report(file, line, `custom property ${property} outside the :scope token block; make it a token or an --rd-param-*`);
    else tokens.add(property);
  });

  walkDeclarations(clean, ({ property, value, line, context }) => {
    const inTokenBlock = isTokenBlock(context);
    for (const ref of varRefs(value)) {
      if (inTokenBlock ? !tokens.has(ref) : !tokens.has(ref) && !isParameter(ref)) {
        report(file, line, `${ref} is not an RD token (${property})`);
      }
    }
    if (inTokenBlock) return;
    if (COLOR_LITERAL.test(value) || namedColors(value, context).length) report(file, line, `colour literal (${property}: ${value}); use a token`);
    if (!property.startsWith('--') || isParameter(property)) {
      const literals = literalViolations(property, value, { isParameter });
      if (literals.length) report(file, line, `literal ${literals.join(', ')}; use a token (${property}: ${value})`);
    }
  });
  return tokens;
};

/* ---------- Zero and X surfaces ---------- */

const POOL_SELECTOR = /\.pool-[\w-]+/;
const countSurface = (clean, file, tokens) => {
  const local = new Set();
  walkDeclarations(clean, ({ property }) => { if (property.startsWith('--')) local.add(property); });
  let colors = 0, literals = 0, line = 1;
  // Selectors: no Poolday classes.
  let buffer = '';
  for (const ch of clean) {
    if (ch === '\n') line += 1;
    if (ch === '{') {
      const prelude = buffer.trim();
      for (const selector of prelude.startsWith('@') ? [] : splitSelectors(prelude)) {
        // The exclusion guard of a legacy unscoped sheet names .pool-home only to stay out of it.
        if (POOL_SELECTOR.test(selector.split(POOL_GUARD).join(''))) report(file, line, `selects Poolday markup: ${selector}`);
      }
      buffer = '';
    } else if (ch === '}' || ch === ';') buffer = '';
    else buffer += ch;
  }
  walkDeclarations(clean, ({ property, value, line: at, context }) => {
    for (const ref of varRefs(value)) {
      if (ref.startsWith('--pool-')) report(file, at, `reads Poolday token ${ref}; Zero and X use RD tokens`);
      else if (!tokens.has(ref) && !isParameter(ref) && !local.has(ref)) report(file, at, `${ref} is not an RD token (${property})`);
    }
    if (COLOR_LITERAL.test(value) || namedColors(value, context).length) colors += 1;
    if (!property.startsWith('--') || isParameter(property)) literals += literalViolations(property, value, { isParameter }).length;
  });
  return { colors, literals };
};

/* ---------- Boundary ---------- */

/* Served paths of the frozen legacy capsule files, as repository paths. */
const LEGACY = new Set(Object.keys(JSON.parse(read(MANIFEST_PATH)).legacyCapsuleFiles || {})
  .map((servedPath) => relative(resolveServedFile(servedPath))));

const listFiles = (dir, pattern) => {
  const absolute = path.join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { recursive: true })
    .filter((file) => pattern.test(file))
    .map((file) => path.join(dir, file))
    .filter((file) => !LEGACY.has(file));
};

const checkLegacy = (legacy) => {
  for (const [servedPath, sha256] of Object.entries(legacy)) {
    const absolute = resolveServedFile(servedPath);
    if (!absolute || !existsSync(absolute)) { report('self/styles/rd.json', 1, `legacy capsule file ${servedPath} is missing; saved capsules import it`); continue; }
    const actual = createHash('sha256').update(readFileSync(absolute)).digest('hex');
    if (actual !== sha256) report(relative(absolute), 1, `legacy capsule file changed (sha256 ${actual}); it is frozen for saved capsules`);
  }
};

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const baseRef = () => {
  if (process.env.RD_BASELINE_REF) return process.env.RD_BASELINE_REF;
  try {
    const head = git(['rev-parse', 'HEAD']);
    const base = git(['merge-base', 'HEAD', 'origin/main']);
    return base === head ? 'HEAD~1' : base;
  } catch { return 'HEAD~1'; }
};

/* One-way ratchet: no surface baseline may rise above rd.json at the base revision. */
const checkRatchet = (surfaces) => {
  const ref = baseRef();
  let previous;
  try { previous = JSON.parse(git(['show', `${ref}:self/styles/rd.json`])).surfaces; } catch {
    console.log(`[rd-css] ratchet: no self/styles/rd.json at ${ref}; baseline increases not checked`);
    return;
  }
  for (const [servedPath, baseline] of Object.entries(surfaces)) {
    for (const key of ['colors', 'literals']) {
      const before = previous[servedPath]?.[key] ?? 0, after = baseline[key] ?? 0;
      if (after > before) report('self/styles/rd.json', 1, `surfaces["${servedPath}"].${key} rose from ${before} to ${after} against ${ref}; baselines only fall`);
    }
  }
};

const ZERO_X_SOURCES = [
  ...listFiles('self/zero', /\.(js|html|css)$/),
  ...listFiles('self/ui', /\.(js|css)$/),
  ...listFiles('self/x', /\.html$/),
  'self/host/boot-x.js',
  'self/host/seed-vfs.js',
];
const POOLDAY_SOURCES = [
  ...listFiles('apps/poolday-ui/src', /\.(ts|js)$/),
  ...listFiles('packages/poolday-ui/src', /\.ts$/),
  ...listFiles('apps/poolday/ui/pool-home', /\.js$/),
  ...listFiles('apps/poolday/styles/poolday', /\.css$/),
];
const POOLDAY_REFERENCE = /(?<![\w-])pool-[a-z][\w-]*|--pool-[\w-]+|poolday-(?:primitives|control-contract)|styles\/poolday\//;
const RD_REFERENCE = /rd-components(?:\.js)?['"]|styles\/rd\.css/;

const checkBoundary = () => {
  for (const file of ZERO_X_SOURCES) {
    const lines = read(path.join(ROOT, file)).split('\n');
    lines.forEach((text, index) => {
      // A line documented by an "rd-boundary:" comment just above it names a path for compatibility.
      if (/rd-boundary:/.test(lines[index - 1] || '')) return;
      const match = text.match(POOLDAY_REFERENCE);
      if (match) report(file, index + 1, `Zero/X source references Poolday (${match[0]}); use RD (self/ui/rd-components.js, styles/rd.css)`);
    });
  }
  for (const file of POOLDAY_SOURCES) {
    read(path.join(ROOT, file)).split('\n').forEach((text, index) => {
      const match = text.match(RD_REFERENCE);
      if (match) report(file, index + 1, `Poolday source references RD (${match[0]}); Poolday uses @reploid/poolday-ui`);
    });
  }
};

/* ---------- main ---------- */

const main = () => {
  const manifest = JSON.parse(read(MANIFEST_PATH));
  const tokens = checkBundle(manifest.bundle);

  const listed = new Set([manifest.bundle, ...Object.keys(manifest.surfaces)]);
  const discovered = [
    ...listFiles('self/styles', /\.css$/).map((file) => `styles/${path.relative('self/styles', file)}`),
    ...listFiles('self/zero', /\.css$/).map((file) => `zero/${path.relative('self/zero', file)}`),
    ...listFiles('self/ui', /\.css$/).map((file) => `ui/${path.relative('self/ui', file)}`),
  ];
  for (const servedPath of discovered) {
    if (!listed.has(servedPath)) report('self/styles/rd.json', 1, `${servedPath} is not listed; add it to "surfaces" with zero literals`);
  }

  const counts = {};
  for (const [servedPath, baseline] of Object.entries(manifest.surfaces)) {
    const absolute = resolveServedFile(servedPath);
    const file = relative(absolute);
    const current = countSurface(stripComments(read(absolute)), file, tokens);
    counts[servedPath] = current;
    for (const key of ['colors', 'literals']) {
      const allowed = baseline[key] ?? 0;
      if (current[key] > allowed) report(file, 1, `${current[key]} ${key === 'colors' ? 'colour' : 'length/type/duration'} literals exceed the baseline of ${allowed}; use RD tokens`);
      else if (current[key] < allowed) console.log(`[rd-css] ${file}: ${current[key]} ${key} left; lower surfaces["${servedPath}"].${key} in self/styles/rd.json to ${current[key]}`);
    }
  }
  checkBoundary();
  checkLegacy(manifest.legacyCapsuleFiles || {});
  checkRatchet(manifest.surfaces);

  if (process.argv.includes('--counts')) console.log(JSON.stringify(counts, null, 2));
  if (violations.length === 0) {
    console.log(`[rd-css] OK: ${tokens.size} tokens, ${Object.keys(manifest.surfaces).length} Zero/X stylesheets, Poolday boundary clean`);
    return 0;
  }
  console.error(`[rd-css] ${violations.length} violation(s):`);
  for (const violation of violations) console.error(`  ${violation}`);
  return 1;
};

process.exitCode = main();
