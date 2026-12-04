import { el, setAttr, type Scope } from '@reploid/poolday-dom';
import { type ControlHandle } from './internal.js';

// Bounded Markdown presentation, ported from apps/poolday/ui/components/message-markdown.js: the
// same grammar and limits, rendered as DOM elements. No HTML is evaluated; links open only
// http(s) URLs without credentials; numbered citations link only to sources the caller names.
type MdNode =
  | { readonly text: string }
  | { readonly tag: string; readonly children: MdNode[]; readonly attrs: Record<string, string> };

export type ProseCopyLabels = { readonly copy: string; readonly copied: string };

export type ProseProps = {
  readonly markdown: string;
  /** Citation markers that link: marker text ("1" or "D1:P2") to the id of its source element. */
  readonly sources?: ReadonlyMap<string, string>;
  readonly label?: string;
  /** With labels, each code block offers Copy. */
  readonly copyLabels?: ProseCopyLabels | null;
};

const mdText = (value: string): MdNode => ({ text: value });
const mdElement = (tag: string, children: MdNode[], attrs: Record<string, string> = {}): MdNode => ({ tag, children, attrs });
const MAX_FORMATTED_CHARACTERS = 100000;
const MAX_BLOCKS = 2000;

function safeHttpUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

function inlineMatchToNode(match: RegExpMatchArray, targets: ReadonlyMap<string, string>, depth: number): MdNode {
  if (match[6]) {
    const target = targets.get(match[6]);
    return target ? mdElement('a', [mdText(match[0])], { href: `#${target}`, 'data-source-reference': '' }) : mdText(match[0]);
  }
  if (/^\[D\d+:P\d+\]$/.test(match[0])) {
    const target = targets.get(match[0].slice(1, -1));
    return target
      ? mdElement('a', [mdText(match[0])], { href: `#${target}`, 'data-source-reference': '' })
      : mdElement('span', [mdText(match[0])], { title: 'No supplied passage has this reference' });
  }
  if (match[1]) return mdElement('code', [mdText(match[1])]);
  if (match[2] || match[3]) return mdElement(match[2] ? 'strong' : 'em', inline(match[2] || match[3] || '', targets, depth + 1));
  const href = safeHttpUrl(match[5] ?? '');
  return href
    ? mdElement('a', inline(match[4] ?? '', targets, depth + 1), { href, target: '_blank', rel: 'noopener noreferrer' })
    : mdText(match[0]);
}

function inline(value: string, targets: ReadonlyMap<string, string>, depth = 0): MdNode[] {
  if (depth > 4) return [mdText(value)];
  const pattern = /\[D\d+:P\d+\]|`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\]\n]+)\]\(([^\s)]+)\)|\[(\d{1,3})\]/g;
  const nodes: MdNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    if (nodes.length > 2000) break;
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(mdText(value.slice(cursor, index)));
    nodes.push(inlineMatchToNode(match, targets, depth));
    cursor = index + match[0].length;
  }
  if (cursor < value.length || !nodes.length) nodes.push(mdText(value.slice(cursor)));
  return nodes;
}

const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
const tableRule = (line: string | undefined): boolean => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line || '');

function parseCodeBlock(lines: readonly string[], start: number): [MdNode, number] {
  const code: string[] = [];
  let i = start + 1;
  while (i < lines.length && !/^```/.test(lines[i] ?? '')) code.push(lines[i++] ?? '');
  if (i < lines.length) i++;
  return [mdElement('pre', [mdElement('code', [mdText(code.join('\n'))])]), i];
}

function parseTable(lines: readonly string[], start: number, targets: ReadonlyMap<string, string>): [MdNode, number] {
  const headings = cells(lines[start] ?? '');
  let i = start + 2;
  const rows: MdNode[] = [];
  while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
    rows.push(mdElement('tr', cells(lines[i++] ?? '').slice(0, headings.length).map((cell) => mdElement('td', inline(cell, targets)))));
  }
  const headRow = mdElement('tr', headings.map((cell) => mdElement('th', inline(cell, targets), { scope: 'col' })));
  return [mdElement('table', [mdElement('thead', [headRow]), mdElement('tbody', rows)]), i];
}

function parseList(lines: readonly string[], start: number, targets: ReadonlyMap<string, string>): [MdNode, number] {
  const firstLine = lines[start] ?? '';
  const ordered = /^\s*\d+\. /.test(firstLine);
  const items: MdNode[] = [];
  const itemPattern = ordered ? /^\s*\d+\. (.*)$/ : /^\s*[-*+] (.*)$/;
  let i = start;
  while (i < lines.length && itemPattern.test(lines[i] ?? '')) {
    items.push(mdElement('li', inline((lines[i++] ?? '').match(itemPattern)?.[1] ?? '', targets)));
  }
  return [mdElement(ordered ? 'ol' : 'ul', items, ordered ? { start: firstLine.match(/\d+/)?.[0] ?? '1' } : {}), i];
}

function parseParagraph(lines: readonly string[], start: number, targets: ReadonlyMap<string, string>): [MdNode | null, number] {
  const prose = [lines[start] ?? ''];
  let i = start + 1;
  while (
    i < lines.length &&
    (lines[i] ?? '').trim() &&
    !/^(?:```|#{1,6}\s)|^\s*(?:[-*+] |\d+\. )/.test(lines[i] ?? '') &&
    !tableRule(lines[i + 1])
  ) {
    prose.push(lines[i++] ?? '');
  }
  return [prose.join('').trim() ? mdElement('p', inline(prose.join('\n'), targets)) : null, i];
}

function parse(value: string, targets: ReadonlyMap<string, string>): MdNode[] {
  if (value.length > MAX_FORMATTED_CHARACTERS) return [mdElement('p', [mdText(value)])];
  const lines = value.split('\n');
  const blocks: MdNode[] = [];
  for (let i = 0; i < lines.length; ) {
    if (blocks.length >= MAX_BLOCKS) {
      blocks.push(mdElement('p', [mdText(lines.slice(i).join('\n'))]));
      break;
    }
    const line = lines[i] ?? '';
    if (/^```/.test(line)) {
      const [block, next] = parseCodeBlock(lines, i);
      blocks.push(block);
      i = next;
    } else if (/^#{1,6}\s+/.test(line)) {
      const [, marks = '#', content = ''] = line.match(/^(#{1,6})\s+(.*)$/) ?? [];
      blocks.push(mdElement(`h${Math.min(marks.length + 2, 6)}`, inline(content, targets)));
      i++;
    } else if (tableRule(lines[i + 1])) {
      const [block, next] = parseTable(lines, i, targets);
      blocks.push(block);
      i = next;
    } else if (/^\s*(?:[-*+] |\d+\. )/.test(line)) {
      const [block, next] = parseList(lines, i, targets);
      blocks.push(block);
      i = next;
    } else {
      const [block, next] = parseParagraph(lines, i, targets);
      if (block) blocks.push(block);
      i = next;
    }
  }
  return blocks;
}

type AllowedTag =
  | 'p'
  | 'pre'
  | 'code'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'table'
  | 'thead'
  | 'tbody'
  | 'tr'
  | 'th'
  | 'td'
  | 'ul'
  | 'ol'
  | 'li'
  | 'a'
  | 'strong'
  | 'em'
  | 'span';

const ALLOWED = new Set<string>([
  'p',
  'pre',
  'code',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'ul',
  'ol',
  'li',
  'a',
  'strong',
  'em',
  'span',
]);

type CopyLabels = ProseCopyLabels | null;
const plainText = (nodes: readonly MdNode[]): string =>
  nodes.map((node) => ('text' in node ? node.text : plainText(node.children))).join('');

const PROSE_ATTRS = ['scope', 'start', 'href', 'target', 'rel', 'title', 'data-source-reference'] as const;
const textCache = new WeakMap<HTMLSpanElement, string>();
const codeBlockCache = new WeakMap<
  HTMLPreElement,
  { code: string; labels: ProseCopyLabels; button: HTMLButtonElement; copied: boolean }
>();

function flattenAllowed(nodes: readonly MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  for (const node of nodes) {
    if ('text' in node || ALLOWED.has(node.tag)) out.push(node);
    else if (node.children.length) out.push(...flattenAllowed(node.children));
  }
  return out;
}

/**
 * A run of text that grows in place: while an answer streams, new text is appended to the same text node, so a
 * reader's selection and the node itself survive each update. Other changes replace the text.
 */
function reconcileTextSpan(existing: Element | undefined, value: string): HTMLSpanElement {
  const span =
    existing instanceof HTMLSpanElement && existing.hasAttribute('data-text-block')
      ? existing
      : el('span', { attrs: { 'data-text-block': '' } });
  const shown = textCache.get(span) ?? '';
  if (!textCache.has(span) || shown !== value) {
    const leaf = span.firstChild;
    if (leaf instanceof Text && shown && value.startsWith(shown)) leaf.appendData(value.slice(shown.length));
    else span.textContent = value;
    textCache.set(span, value);
  }
  return span;
}

function reconcileCodeBlock(
  existing: Element | undefined,
  children: readonly MdNode[],
  labels: ProseCopyLabels,
  scope: Scope | undefined,
): HTMLPreElement {
  const code = plainText(children);
  const cached = existing instanceof HTMLPreElement ? codeBlockCache.get(existing) : undefined;
  let pre: HTMLPreElement;
  if (cached && existing instanceof HTMLPreElement) {
    pre = existing;
    cached.code = code;
    cached.labels = labels;
    cached.button.textContent = cached.copied ? labels.copied : labels.copy;
  } else {
    pre = el('pre');
    const button = el(
      'button',
      {
        type: 'button',
        className: 'pool-button btn-ghost pool-caption',
        attrs: { 'data-copy-code': '' },
      },
      labels.copy,
    );
    const state = { code, labels, button, copied: false };
    codeBlockCache.set(pre, state);
    button.addEventListener('click', () => {
      void navigator.clipboard?.writeText(state.code).then(
        () => {
          if (scope?.disposed) return;
          state.copied = true;
          button.textContent = state.labels.copied;
        },
        () => undefined,
      );
    });
    pre.appendChild(button);
  }
  reconcileChildren(pre, children, null, scope, 1);
  return pre;
}

function reconcileNode(
  existing: Element | undefined,
  node: MdNode,
  labels: CopyLabels,
  scope: Scope | undefined,
): Element {
  if ('text' in node) return reconcileTextSpan(existing, node.text);
  if (node.tag === 'pre' && labels) return reconcileCodeBlock(existing, node.children, labels, scope);
  const reusable =
    existing !== undefined &&
    existing.tagName.toLowerCase() === node.tag &&
    !existing.hasAttribute('data-text-block') &&
    !codeBlockCache.has(existing as HTMLPreElement);
  const target = reusable ? existing : el(node.tag as AllowedTag);
  for (const key of PROSE_ATTRS) {
    setAttr(target, key, key in node.attrs ? (node.attrs[key] ?? '') : undefined);
  }
  reconcileChildren(target, node.children, labels, scope, 0);
  return target;
}

function reconcileChildren(
  parent: Element,
  nodes: readonly MdNode[],
  labels: CopyLabels,
  scope: Scope | undefined,
  offset: number,
): void {
  const flatNodes = flattenAllowed(nodes);
  for (let i = 0; i < flatNodes.length; i += 1) {
    const existing = parent.children[offset + i];
    const nextEl = reconcileNode(existing, flatNodes[i]!, labels, scope);
    if (nextEl !== existing) {
      if (existing) parent.replaceChild(nextEl, existing);
      else parent.appendChild(nextEl);
    }
  }
  while (parent.children.length > offset + flatNodes.length) {
    parent.lastElementChild?.remove();
  }
}

function handleCitationClick(event: Event): void {
  const link = (event.target as Element).closest?.('[data-source-reference]');
  const id = link?.getAttribute('href')?.slice(1);
  const passage = id ? link?.ownerDocument.getElementById(id) : null;
  if (!passage) return;
  event.preventDefault();
  const folded = passage.closest('details');
  if (folded) folded.open = true;
  if (!passage.hasAttribute('tabindex')) passage.setAttribute('tabindex', '-1');
  passage.focus({ preventScroll: true });
  passage.scrollIntoView({ block: 'nearest' });
}

function sourcesEqual(
  a: ReadonlyMap<string, string> | undefined,
  b: ReadonlyMap<string, string> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}

function copyLabelsEqual(a: CopyLabels | undefined, b: CopyLabels | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.copy === b.copy && a.copied === b.copied;
}

/** Model output or a message, rendered from bounded Markdown into the prose primitive. */
export function createProse(
  scope: Scope | undefined,
  props: ProseProps,
): ControlHandle<HTMLDivElement, ProseProps> {
  const element = el('div', { className: 'pool-prose pool-prose-blocks pool-body' });
  // A citation opens and focuses the passage it names, inside its folded document, without leaving the page.
  element.addEventListener('click', handleCitationClick);
  let hasRendered = false;
  let prevMarkdown: string | undefined;
  let prevSources: ReadonlyMap<string, string> | undefined;
  let prevCopyLabels: CopyLabels | undefined;
  let prevLabel: string | undefined;

  const update = (next: ProseProps): void => {
    if (!hasRendered || next.label !== prevLabel) {
      setAttr(element, 'aria-label', next.label);
      prevLabel = next.label;
    }
    const nextSources = next.sources;
    const nextLabels = next.copyLabels ?? null;
    if (
      hasRendered &&
      next.markdown === prevMarkdown &&
      sourcesEqual(nextSources, prevSources) &&
      copyLabelsEqual(nextLabels, prevCopyLabels)
    ) {
      return;
    }
    prevMarkdown = next.markdown;
    prevSources = nextSources;
    prevCopyLabels = nextLabels;
    hasRendered = true;
    const blocks = parse(next.markdown, nextSources ?? new Map());
    reconcileChildren(element, blocks, nextLabels, scope, 0);
  };

  update(props);
  return { element, update };
}

/** Model output or a message, rendered from bounded Markdown into the prose primitive. */
export function Prose(props: ProseProps, scope?: Scope): HTMLDivElement {
  return createProse(scope, props).element;
}
