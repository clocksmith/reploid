// @vitest-environment node
// Negative fixtures for the design-system checks: each case breaks one rule in a minimal tree and
// asserts that exactly that rule fires. Adapted from clocksmith/react-starter
// tool/test/check_boundaries.test.mjs (commit cd07713).
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkArchitecture, inspectSource, loadPolicy } from '../../scripts/check-poolday-ui-boundaries.mjs';
import { legacyUiViolations } from '../../scripts/verify-poolday-ui-ratchet.mjs';

const repo = resolve(import.meta.dirname, '..', '..');
const policy = loadPolicy(repo);

const domPkg = 'packages/poolday-dom/src/index.ts';
const ui = 'packages/poolday-ui/src/index.tsx';
const domain = 'apps/poolday-react/src/features/chat/domain/chat.ts';
const infrastructure = 'apps/poolday-react/src/features/chat/infrastructure/api.ts';
const presentation = 'apps/poolday-react/src/features/chat/presentation/Screen.tsx';
const app = 'apps/poolday-react/src/app/App.tsx';
const bridge = 'packages/reploid/src/chat/index.js';

/** A minimal tree that satisfies the real policy. Each test breaks exactly one thing. */
const baseline = {
  'packages/poolday-dom/package.json': JSON.stringify({ name: '@reploid/poolday-dom', exports: { '.': './src/index.ts', './jsx-runtime': './src/jsx-runtime.ts', './jsx-dev-runtime': './src/jsx-dev-runtime.ts', './client': './src/client.ts', './testing': './src/testing.ts' } }),
  [domPkg]: `export type ReactNode = unknown; export type CSSProperties = Record<string, string>; export const StrictMode = ({ children }: { children?: ReactNode }) => children; export const useState = <T,>(v: T): [T, (n: T) => void] => [v, () => undefined]; export const createElement = (..._args: unknown[]) => null;\n`,
  'packages/poolday-dom/src/jsx-runtime.ts': `export const Fragment = Symbol('Fragment'); export const jsx = () => null; export const jsxs = jsx;\n`,
  'packages/poolday-dom/src/jsx-dev-runtime.ts': `export { Fragment, jsx as jsxDEV } from './jsx-runtime';\n`,
  'packages/poolday-dom/src/client.ts': `export const createRoot = () => ({ render: () => undefined, unmount: () => undefined });\n`,
  'packages/poolday-ui/package.json': JSON.stringify({ name: '@reploid/poolday-ui', exports: { '.': './src/index.ts' }, peerDependencies: { '@reploid/poolday-dom': '0.1.0' } }),
  [ui]: `import type { ReactNode, CSSProperties } from '@reploid/poolday-dom';\nexport function Box({ children, tone }: { children?: ReactNode; tone: string }) {\n  const style = { '--pool-param-tone': tone } as CSSProperties;\n  return <div className="pool-stack" style={style}>{children}</div>;\n}\n`,
  'apps/poolday-react/src/l10n/strings.ts': `export const strings = { title: 'Threads' } as const;\n`,
  [domain]: `export type Thread = { id: string; title: string };\n`,
  [infrastructure]: `import type { Thread } from '../domain/chat';\nimport { listThreads } from '../../../../../../packages/reploid/src/chat/index.js';\nexport const load = async (): Promise<Thread[]> => { void listThreads; return (await fetch('/threads')).json(); };\n`,
  [presentation]: `import { Box } from '@reploid/poolday-ui';\nimport { useState } from '@reploid/poolday-dom';\nimport type { Thread } from '../domain/chat';\nimport { strings } from '../../../l10n/strings';\nexport function Screen() {\n  const [thread] = useState<Thread | null>(null);\n  return <Box tone="ready">{thread ? thread.title : strings.title}</Box>;\n}\n`,
  [app]: `import { StrictMode } from '@reploid/poolday-dom';\nimport { load } from '../features/chat/infrastructure/api';\nimport { Screen } from '../features/chat/presentation/Screen';\nexport function App() {\n  void load;\n  void document.title;\n  return (\n    <StrictMode>\n      <Screen />\n    </StrictMode>\n  );\n}\n`,
  'packages/reploid/package.json': JSON.stringify({ name: 'reploid', exports: { './chat': { types: './src/chat/index.d.ts', import: './src/chat/index.js' } } }),
  [bridge]: `export function listThreads(store) { return store.threads.map(thread => ({ id: thread.id })); }\n`,
  'packages/reploid/src/chat/index.d.ts': `export declare function listThreads(store: unknown): Array<{ id: string }>;\n`,
};

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tree(changes = {}) {
  const root = mkdtempSync(join(tmpdir(), 'poolday-ui-'));
  roots.push(root);
  for (const [path, content] of Object.entries({ ...baseline, ...changes })) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const rulesFor = (changes, file) =>
  checkArchitecture({ root: tree(changes), policy })
    .filter((violation) => !file || violation.file === file)
    .map((violation) => violation.rule);

describe('poolday-ui boundaries', () => {
  it('accepts the baseline tree and the real repository', () => {
    expect(checkArchitecture({ root: tree(), policy })).toEqual([]);
    expect(checkArchitecture({ root: repo, policy })).toEqual([]);
  });

  it('rejects raw elements, including interactive ones, outside the design system', () => {
    for (const element of ['div', 'button', 'input', 'select', 'textarea', 'a']) {
      expect(rulesFor({ [presentation]: `export const Screen = () => <${element} />;\n` }, presentation), element).toEqual(['markup']);
    }
    expect(rulesFor({ [app]: `export const App = () => <a onClick={() => undefined}>Open</a>;\n` }, app)).toEqual(['markup']);
  });

  it('rejects ad hoc styling: className, style and injected markup', () => {
    for (const attribute of ['className="x"', 'style={{ margin: 0 }}', "dangerouslySetInnerHTML={{ __html: '' }}"]) {
      const source = `import { Box } from '@reploid/poolday-ui';\nexport const Screen = () => <Box tone="ready" ${attribute} />;\n`;
      expect(rulesFor({ [presentation]: source }, presentation), attribute).toEqual(['markup']);
    }
  });

  it('rejects literal colours, sizes and durations in any layer', () => {
    const literals = ['#38bdf8', 'rgb(0 0 0)', 'color-mix(in srgb, red, blue)', '12px', '1.5rem', '200ms'];
    for (const value of literals) {
      expect(rulesFor({ 'apps/poolday-react/src/l10n/strings.ts': `export const strings = { title: '${value}' } as const;\n` }, 'apps/poolday-react/src/l10n/strings.ts'), value).toEqual(['style-literal']);
      expect(rulesFor({ [ui]: `export const Box = () => <div className="pool-stack" title="${value}" />;\n` }, ui), value).toEqual(['style-literal']);
    }
  });

  it('lets the ui package set only --pool-param-* style parameters', () => {
    expect(rulesFor({ [ui]: `export const Box = () => <div style={{ color: 'inherit' }} />;\n` }, ui)).toEqual(['style-param']);
    expect(rulesFor({ [ui]: `export const Box = ({ s }: { s: object }) => <div style={s} />;\n` }, ui)).toEqual(['style-param']);
    expect(rulesFor({ [ui]: `export const Box = () => <div style={{ '--pool-param-share': 1 }} />;\n` }, ui)).toEqual([]);
  });

  it('rejects forbidden imports: layers, packages, internals, features and the bridge', () => {
    expect(rulesFor({ [presentation]: `import { load } from '../infrastructure/api';\nexport const x = load;\n` }, presentation)).toEqual(['layer']);
    expect(rulesFor({ [domain]: `import { useState } from 'react';\nexport type Thread = { s: typeof useState };\n` }, domain)).toEqual(['external-package']);
    expect(rulesFor({ [presentation]: `import { createRoot } from 'react-dom/client';\nexport const x = createRoot;\n` }, presentation)).toEqual(['external-package']);
    expect(rulesFor({ [presentation]: `import { Box } from '@reploid/poolday-ui/src/index';\nexport const x = Box;\n` }, presentation)).toEqual(['internal-access']);
    expect(rulesFor({ [presentation]: `import { Box } from '../../../../../../packages/poolday-ui/src/index';\nexport const x = Box;\n` }, presentation)).toEqual(['cross-package']);
    const other = 'apps/poolday-react/src/features/settings/domain/settings.ts';
    expect(rulesFor({ [other]: `import type { Thread } from '../../chat/domain/chat';\nexport type S = { t: Thread };\n` }, other)).toEqual(['cross-feature']);
    expect(rulesFor({ [presentation]: `import { listThreads } from '../../../../../../packages/reploid/src/chat/index.js';\nexport const x = listThreads;\n` }, presentation)).toEqual(['bridge-access']);
    expect(rulesFor({ [infrastructure]: `import { x } from '../../../../../../packages/reploid/src/chat/thread-grants.js';\nexport const y = x;\n`, 'packages/reploid/src/chat/thread-grants.js': `export const x = 1;\n` }, infrastructure)).toEqual(['internal-access']);
  });

  it('rejects platform globals outside infrastructure and composition, and presentation @reploid/poolday-dom beyond hooks', () => {
    expect(rulesFor({ [presentation]: `export const where = () => window.location.href;\n` }, presentation)).toEqual(['platform']);
    expect(rulesFor({ [domain]: `export type Thread = { id: string; title: string; at: (location: string) => string };\n` }, domain)).toEqual([]);
    expect(rulesFor({ [presentation]: `import { createElement } from '@reploid/poolday-dom';\nexport const S = () => createElement('div');\n` }, presentation)).toEqual(['dom-symbol']);
  });

  it('keeps the API bridge framework-free and typed', () => {
    expect(rulesFor({ [bridge]: `import { useState } from 'react';\nexport const listThreads = () => useState;\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ [bridge]: `export const listThreads = () => <div />;\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ [bridge]: `export const listThreads = (node) => { node.innerHTML = '<b>x</b>'; };\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ [bridge]: `export const listThreads = () => document.createElement('div');\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ 'packages/reploid/package.json': JSON.stringify({ name: 'reploid', exports: { './chat': { import: './src/chat/index.js' } } }) }, 'packages/reploid/package.json')).toEqual(['bridge-types']);
  });

  it('rejects unclassified files, cycles, symlinks and manifest drift', () => {
    const stray = 'apps/poolday-react/src/misc/helper.ts';
    expect(rulesFor({ [stray]: `export const x = 1;\n` }, stray)).toEqual(['unclassified']);
    const status = 'apps/poolday-react/src/features/chat/domain/status.ts';
    expect(rulesFor({
      [domain]: `import type { Status } from './status';\nexport type Thread = { id: string; title: string; s: Status };\n`,
      [status]: `import type { Thread } from './chat';\nexport type Status = { of: Thread };\n`,
    })).toEqual(['cycle']);
    const root = tree();
    symlinkSync(join(root, domain), join(root, 'apps/poolday-react/src/features/chat/domain/linked.ts'));
    expect(checkArchitecture({ root, policy }).map((violation) => violation.rule)).toEqual(['symlink']);
    expect(rulesFor({ 'packages/poolday-ui/package.json': JSON.stringify({ name: '@reploid/poolday-ui', exports: { '.': './src/index.ts' }, peerDependencies: { '@reploid/poolday-dom': '0.1.0' }, dependencies: { clsx: '^2' } }) })).toEqual(['manifest']);
  });

  it('collects every form of module reference', () => {
    const facts = inspectSource(`import a from 'a';\nimport type { B } from 'b';\nexport { c } from 'c';\nexport * from 'd';\nconst e = import('e');\nconst f = require('f');\ntype G = import('g').G;\n`, 'x.ts');
    expect(facts.specifiers.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });
});

describe('legacy UI guard', () => {
  it('accepts framework-free code', () => {
    const root = tree({
      'apps/poolday/host/projection.js': 'export const view = ({ id }) => ({ id });\n',
      'apps/poolday/styles/poolday/compositions/empty.css': '/* No composition styles. */\n',
    });
    expect(legacyUiViolations(root)).toEqual([]);
  });

  it('rejects hand-written controls, class attributes and composition styles in the former vanilla UI', () => {
    const root = tree({
      'apps/poolday/ui/pool-home/view.js': "export const view = '<button class=\"pool-button\">Go</button>';\n",
      'apps/poolday/styles/poolday/compositions/screens.css': '.pool-home .chat-row { display: grid; }\n',
    });
    expect(legacyUiViolations(root)).toEqual([
      expect.stringContaining('rawControls: 1'),
      expect.stringContaining('classAttributes: 1'),
      expect.stringContaining('compositionClasses: 2'),
      expect.stringContaining('compositionRules: 1'),
    ]);
  });
});
