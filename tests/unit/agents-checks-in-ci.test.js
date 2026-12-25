import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const active = (workflow) => workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

// AGENTS.md lists the checks that "stay" for each behavior. Every Vitest file named there must run in CI,
// or the table promises protection nobody enforces.
export function missingFromCi(agents, workflow) {
  const start = agents.indexOf('| Behavior | Checks |');
  if (start < 0) throw new Error('AGENTS.md checks table not found');
  const table = agents.slice(start, agents.indexOf('\n\n', start));
  const missing = [];
  for (const row of table.split('\n').slice(2)) {
    let directory = 'tests/unit/';
    for (const [, name] of row.matchAll(/`((?:tests\/[a-z-]+\/)?[\w*.-]+\.test\.js)`/g)) {
      if (name.includes('/')) directory = name.slice(0, name.lastIndexOf('/') + 1);
      const path = name.includes('/') ? name : directory + name;
      // Opt-in physical runs say so in the table; they are not CI checks.
      if (path === 'tests/integration/privacy-native-webrtc.test.js') continue;
      const pattern = new RegExp(path.replace(/[.]/g, '\\.').replace('*', '[\\w-]+'));
      if (!pattern.test(active(workflow))) missing.push(path);
    }
  }
  return missing;
}

// The npm scripts a workflow runs, with the ones those run in turn.
function scriptsReachedByCi(workflow, scripts) {
  const calls = (text) => [...text.matchAll(/\bnpm run(?:\s+--?[\w-]+)*\s+([\w:.-]+)/g)].map(([, name]) => name);
  const reached = new Set();
  const queue = calls(active(workflow));
  while (queue.length) {
    const name = queue.pop();
    if (reached.has(name) || !scripts[name]) continue;
    reached.add(name);
    queue.push(...calls(scripts[name]));
  }
  return reached;
}

// The table also names npm checks, as `npm run verify:x` or, later in the same list, `verify:y`.
export function checksNotReachedByCi(agents, workflow, scripts) {
  const start = agents.indexOf('| Behavior | Checks |');
  const reached = scriptsReachedByCi(workflow, scripts);
  return [...agents.slice(start, agents.indexOf('\n\n', start)).matchAll(/`(?:npm run )?(verify:[\w:.-]+)`/g)]
    .map(([, name]) => name)
    .filter((name) => !reached.has(name));
}

// AGENTS.md also says "`npm run x` (CI)". Only that form is read; other sentences about CI stay with the reviewer.
export function claimsNotReachedByCi(agents, workflow, scripts) {
  const reached = scriptsReachedByCi(workflow, scripts);
  return [...agents.matchAll(/`npm run ([\w:.-]+)`\s*\(([^)]*\bCI\b[^)]*)\)/g)]
    .filter(([, , note]) => !/\bnot\b/i.test(note))
    .map(([, name]) => name)
    .filter((name) => !reached.has(name));
}

describe('AGENTS.md checks table', () => {
  it('names only test files that CI runs', () => {
    expect(missingFromCi(readFileSync('AGENTS.md', 'utf8'), readFileSync('.github/workflows/test.yml', 'utf8'))).toEqual([]);
  });

  it('names only npm checks that CI reaches', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    const agents = readFileSync('AGENTS.md', 'utf8');
    expect(checksNotReachedByCi(agents, readFileSync('.github/workflows/test.yml', 'utf8'), scripts)).toEqual([]);
    const table = '| Behavior | Checks |\n| --- | --- |\n| Parity | `npm run verify:a`, `verify:b` |\n\n';
    expect(checksNotReachedByCi(table, '- run: npm run verify:a', { 'verify:a': 'x', 'verify:b': 'y' })).toEqual(['verify:b']);
  });

  it('reports a listed test that CI does not run', () => {
    const agents = '| Behavior | Checks |\n| --- | --- |\n| Cancellation | `tests/unit/a.test.js`, `b.test.js` |\n\n';
    expect(missingFromCi(agents, 'npx vitest run tests/unit/a.test.js')).toEqual(['tests/unit/b.test.js']);
  });

  it('reports a listed test whose workflow line is commented out', () => {
    const agents = '| Behavior | Checks |\n| --- | --- |\n| Cancellation | `tests/unit/a.test.js` |\n\n';
    expect(missingFromCi(agents, '  # tests/unit/a.test.js')).toEqual(['tests/unit/a.test.js']);
  });
});

describe('AGENTS.md "npm run ... (CI)" claims', () => {
  it('name only scripts that CI reaches', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    const agents = readFileSync('AGENTS.md', 'utf8');
    expect(agents).toMatch(/`npm run verify:emoji` \(CI\)/);
    expect(claimsNotReachedByCi(agents, readFileSync('.github/workflows/test.yml', 'utf8'), scripts)).toEqual([]);
  });

  it('report a script outside the chain, behind a comment, or missing from package.json', () => {
    const scripts = { lint: 'eslint . && npm run --silent a', a: 'x', b: 'y' };
    const agents = '`npm run a` (CI), `npm run b` (CI Smoke), `npm run gone` (CI), `npm run b` (not in CI)';
    expect(claimsNotReachedByCi(agents, '- run: npm run lint\n- run: npm run gone', scripts)).toEqual(['b', 'gone']);
    expect(claimsNotReachedByCi('`npm run b` (CI)', '# - run: npm run b', scripts)).toEqual(['b']);
  });
});
