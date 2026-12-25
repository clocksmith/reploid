// @vitest-environment node
// Negative fixtures for the design-system checks: each case breaks one rule in a minimal tree and
// asserts that exactly that rule fires. Adapted from vanilla-web-starter tool/test/check_boundaries.test.mjs.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkArchitecture, inspectSource, loadPolicy } from '../../scripts/check-poolday-ui-boundaries.mjs';
import { legacyUiViolations } from '../../scripts/verify-poolday-ui-ratchet.mjs';

const repo = resolve(import.meta.dirname, '..', '..');
const policy = loadPolicy(repo);

const domPkg = 'packages/poolday-dom/src/index.ts';
const ui = 'packages/poolday-ui/src/index.ts';
const domain = 'apps/poolday-ui/src/features/chat/domain/chat.ts';
const infrastructure = 'apps/poolday-ui/src/features/chat/infrastructure/api.ts';
const presentation = 'apps/poolday-ui/src/features/chat/presentation/Screen.ts';
const app = 'apps/poolday-ui/src/app/App.ts';
const bridge = 'packages/reploid/src/chat/index.js';

/** A minimal imperative DOM tree that satisfies the real policy. Each test breaks exactly one thing. */
const baseline = {
  'packages/poolday-dom/package.json': JSON.stringify({
    name: '@reploid/poolday-dom',
    exports: { '.': './src/index.ts', './testing': './src/testing.ts' },
  }),
  [domPkg]: [
    `export type Child = Node | string | number | boolean | null | undefined;`,
    `export type Scope = { readonly disposed: boolean; onCleanup(fn: () => void): () => void; child(): Scope; dispose(): void };`,
    `export const el = (_tag: string, _props?: unknown, ..._children: Child[]) => null;`,
    `export const setStyle = (_node: unknown, _style: Record<string, string>) => undefined;`,
    `export const createSlot = () => null;`,
    `export const mount = () => ({ unmount: () => undefined });`,
  ].join('\n') + '\n',
  'packages/poolday-ui/package.json': JSON.stringify({
    name: '@reploid/poolday-ui',
    exports: { '.': './src/index.ts' },
    peerDependencies: { '@reploid/poolday-dom': '0.1.0' },
  }),
  [ui]: [
    `import { el, type Child } from '@reploid/poolday-dom';`,
    `export function Box({ children, tone }: { children?: Child; tone: string }) {`,
    `  return el('div', { className: 'pool-stack', style: { '--pool-param-tone': tone } }, children);`,
    `}`,
  ].join('\n') + '\n',
  'apps/poolday-ui/src/l10n/strings.ts': `export const strings = { title: 'Threads' } as const;\n`,
  [domain]: `export type Thread = { id: string; title: string };\n`,
  [infrastructure]: [
    `import type { Thread } from '../domain/chat';`,
    `import { listThreads } from '../../../../../../packages/reploid/src/chat/index.js';`,
    `export const load = async (): Promise<Thread[]> => { void listThreads; return (await fetch('/threads')).json(); };`,
  ].join('\n') + '\n',
  [presentation]: [
    `import { Box } from '@reploid/poolday-ui';`,
    `import { createSlot, type Scope } from '@reploid/poolday-dom';`,
    `import type { Thread } from '../domain/chat';`,
    `import { strings } from '../../../l10n/strings';`,
    `export function Screen(_props: { thread: Thread | null }, _scope: Scope) {`,
    `  void createSlot;`,
    `  return Box({ tone: 'ready', children: strings.title });`,
    `}`,
  ].join('\n') + '\n',
  [app]: [
    `import { mount } from '@reploid/poolday-dom';`,
    `import { load } from '../features/chat/infrastructure/api';`,
    `import { Screen } from '../features/chat/presentation/Screen';`,
    `export function App() {`,
    `  void mount;`,
    `  void load;`,
    `  void Screen;`,
    `  void document.title;`,
    `  return null;`,
    `}`,
  ].join('\n') + '\n',
  'packages/reploid/package.json': JSON.stringify({
    name: '@reploid/core',
    exports: { './chat': { types: './src/chat/index.d.ts', import: './src/chat/index.js' } },
  }),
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

  it('rejects TSX files and inline JSX syntax anywhere under sourceRoots', () => {
    const tsxFile = 'apps/poolday-ui/src/features/chat/presentation/Legacy.tsx';
    expect(rulesFor({ [tsxFile]: `export const Legacy = () => <div>no</div>;\n` }, tsxFile)).toEqual(['jsx']);
    expect(rulesFor({ [presentation]: `export const Screen = () => <div />;\n` }, presentation)).toEqual(['jsx', 'markup']);
    expect(rulesFor({ [app]: `export const App = () => <a />;\n` }, app)).toEqual(['jsx', 'markup']);
  });

  it('keeps imperative markup and styling in the design system', () => {
    const cases = [
      [app, `export const Shell = () => document.createElement('button');`],
      [app, `export const Shell = () => document['createElementNS']('urn:test', 'svg');`],
      [presentation, `export const render = (node: HTMLElement) => { node.className = 'aside'; };`],
      [presentation, `export const render = (node: HTMLElement) => { node['style'].color = 'inherit'; };`],
      [presentation, `export const render = (node: HTMLElement) => { node.innerHTML = '<p>Text</p>'; };`],
      [presentation, `export const render = (node: HTMLElement) => node.setAttribute('class', 'aside');`],
      [app, `import { setAttr as attr } from '@reploid/poolday-dom';\nexport const render = (node: HTMLElement) => attr(node, 'style', 'color: inherit');`],
    ];
    for (const [file, fixture] of cases) {
      expect(rulesFor({ [file]: fixture }, file), fixture).toEqual(['markup']);
    }
    expect(rulesFor({ [app]: `export const focus = () => document.querySelector('main')?.focus();` }, app)).toEqual([]);
  });

  it('rejects literal colours, sizes and durations in any layer', () => {
    const literals = ['#38bdf8', 'rgb(0 0 0)', 'color-mix(in srgb, red, blue)', '12px', '1.5rem', '200ms'];
    for (const value of literals) {
      expect(
        rulesFor({ 'apps/poolday-ui/src/l10n/strings.ts': `export const strings = { title: '${value}' } as const;\n` }, 'apps/poolday-ui/src/l10n/strings.ts'),
        value,
      ).toEqual(['style-literal']);
      expect(
        rulesFor({ [ui]: `import { el } from '@reploid/poolday-dom';\nexport const Box = () => el('div', { className: 'pool-stack', title: '${value}' });\n` }, ui),
        value,
      ).toEqual(['style-literal']);
    }
  });

  it('lets the ui package set only --pool-param-* style parameters', () => {
    expect(rulesFor({ [ui]: `import { el } from '@reploid/poolday-dom';\nexport const Box = () => el('div', { style: { color: 'inherit' } });\n` }, ui)).toEqual(['style-param']);
    expect(rulesFor({ [ui]: `import { setStyle } from '@reploid/poolday-dom';\nexport const Box = (n: HTMLElement, s: Record<string, string>) => setStyle(n, s);\n` }, ui)).toEqual(['style-param']);
    expect(rulesFor({ [ui]: `import { el } from '@reploid/poolday-dom';\nexport const Box = () => el('div', { style: { '--pool-param-share': '1' } });\n` }, ui)).toEqual([]);
    expect(rulesFor({ [ui]: `export const setTone = (node: HTMLElement) => node.style.setProperty('color', 'inherit');` }, ui)).toEqual(['style-param']);
    expect(rulesFor({ [ui]: `export const setTone = (node: HTMLElement) => { node.style.color = 'inherit'; };` }, ui)).toEqual(['style-param']);
    expect(rulesFor({ [ui]: `export const setTone = (node: HTMLElement) => node.style.setProperty('--pool-param-tone', 'inherit');` }, ui)).toEqual([]);
  });

  it('rejects forbidden imports: layers, packages, internals, features and the bridge', () => {
    expect(rulesFor({ [presentation]: `import { load } from '../infrastructure/api';\nexport const x = load;\n` }, presentation)).toEqual(['layer']);
    expect(rulesFor({ [domain]: `import { useState } from 'react';\nexport type Thread = { s: typeof useState };\n` }, domain)).toEqual(['external-package']);
    expect(rulesFor({ [presentation]: `import { createRoot } from 'react-dom/client';\nexport const x = createRoot;\n` }, presentation)).toEqual(['external-package']);
    expect(rulesFor({ [presentation]: `import { Box } from '@reploid/poolday-ui/src/index';\nexport const x = Box;\n` }, presentation)).toEqual(['internal-access']);
    expect(rulesFor({ [presentation]: `import { Box } from '../../../../../../packages/poolday-ui/src/index';\nexport const x = Box;\n` }, presentation)).toEqual(['cross-package']);
    const other = 'apps/poolday-ui/src/features/settings/domain/settings.ts';
    expect(rulesFor({ [other]: `import type { Thread } from '../../chat/domain/chat';\nexport type S = { t: Thread };\n` }, other)).toEqual(['cross-feature']);
    expect(rulesFor({ [presentation]: `import { listThreads } from '../../../../../../packages/reploid/src/chat/index.js';\nexport const x = listThreads;\n` }, presentation)).toEqual(['bridge-access']);
    expect(rulesFor({ [infrastructure]: `import { x } from '../../../../../../packages/reploid/src/chat/thread-grants.js';\nexport const y = x;\n`, 'packages/reploid/src/chat/thread-grants.js': `export const x = 1;\n` }, infrastructure)).toEqual(['internal-access']);
  });

  it('rejects platform globals outside infrastructure and composition, and presentation @reploid/poolday-dom beyond lifecycle/slots', () => {
    expect(rulesFor({ [presentation]: `export const where = () => window.location.href;\n` }, presentation)).toEqual(['platform']);
    expect(rulesFor({ [domain]: `export type Thread = { id: string; title: string; at: (location: string) => string };\n` }, domain)).toEqual([]);
    expect(rulesFor({ [presentation]: `import { el } from '@reploid/poolday-dom';\nexport const S = () => el('div');\n` }, presentation)).toEqual(['dom-symbol']);
  });

  it('keeps the API bridge framework-free and typed', () => {
    expect(rulesFor({ [bridge]: `import { useState } from 'react';\nexport const listThreads = () => useState;\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ [bridge]: `export const listThreads = () => <div />;\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ [bridge]: `export const listThreads = (node) => { node.innerHTML = '<b>x</b>'; };\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ [bridge]: `export const listThreads = () => document.createElement('div');\n` }, bridge)).toEqual(['bridge']);
    expect(rulesFor({ 'packages/reploid/package.json': JSON.stringify({ name: '@reploid/core', exports: { './chat': { import: './src/chat/index.js' } } }) }, 'packages/reploid/package.json')).toEqual(['bridge-types']);
  });

  it('rejects unclassified files, cycles, symlinks and manifest drift', () => {
    const stray = 'apps/poolday-ui/src/misc/helper.ts';
    expect(rulesFor({ [stray]: `export const x = 1;\n` }, stray)).toEqual(['unclassified']);
    const status = 'apps/poolday-ui/src/features/chat/domain/status.ts';
    expect(rulesFor({
      [domain]: `import type { Status } from './status';\nexport type Thread = { id: string; title: string; s: Status };\n`,
      [status]: `import type { Thread } from './chat';\nexport type Status = { of: Thread };\n`,
    })).toEqual(['cycle']);
    const root = tree();
    symlinkSync(join(root, domain), join(root, 'apps/poolday-ui/src/features/chat/domain/linked.ts'));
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

  it('looks inside subfolders, and allows only the named script', () => {
    const link = "export const save = () => document.createElement('a').click();\n";
    const root = tree({
      'apps/poolday/host/decisions/browser-utils.js': link,
      'apps/poolday/host/credits/view.js': link,
    });
    expect(legacyUiViolations(root)).toEqual([expect.stringContaining('rawControls: 1')]);
  });

  it('rejects hand-written controls in HTML entries except noscript fallbacks and named exceptions', () => {
    const root = tree({
      'apps/poolday/index.html': '<noscript><a href="/docs">Docs</a></noscript><div id="app"></div>\n',
      'apps/poolday/document-study.html': '<form><input name="x"><button>Go</button></form>\n',
      'apps/poolday/survey.html': '<form><input name="x"><button>Go</button></form>\n',
    });
    expect(legacyUiViolations(root)).toEqual([expect.stringContaining('entryControls: 2')]);
  });
});
