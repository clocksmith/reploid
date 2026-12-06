// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor, within } from '@reploid/poolday-dom/testing';
import {
  SVG_NS,
  batch,
  createScope,
  createSignal,
  el,
  keyedList,
  mount,
  setAttr,
  setInputValue,
  svg,
  type KeyedRow,
} from '../../packages/poolday-dom/src/index.mjs';
import { cleanup as cleanupDirect, render as renderDirect } from '../../packages/poolday-dom/src/testing.mjs';
import { cleanup as cleanupFixture, render as renderFixture } from '@reploid/poolday-dom/testing';

const HTML_NS = 'http://www.w3.org/1999/xhtml';

afterEach(() => {
  cleanupDirect();
  cleanupFixture();
  document.body.innerHTML = '';
});

describe('@reploid/poolday-dom imperative runtime', () => {
  it('creates HTML elements with el, applies props/events/refs, and skips falsy children', () => {
    const clicks = vi.fn();
    let captured: HTMLButtonElement | null = null;
    const button = el(
      'button',
      {
        type: 'button',
        className: 'pool-btn',
        dataset: { testRole: 'action' },
        attrs: { 'aria-label': 'Run task' },
        style: { '--ui-seed': '4', color: 'red' },
        on: { click: clicks },
        ref: (node) => {
          captured = node;
        },
      },
      'Run',
      null,
      false,
      undefined,
      42,
    );

    expect(captured).toBe(button);
    expect(button.tagName).toBe('BUTTON');
    expect(button.type).toBe('button');
    expect(button.className).toBe('pool-btn');
    expect(button.dataset.testRole).toBe('action');
    expect(button.getAttribute('aria-label')).toBe('Run task');
    expect(button.style.getPropertyValue('--ui-seed')).toBe('4');
    expect(button.textContent).toBe('Run42');

    button.click();
    expect(clicks).toHaveBeenCalledOnce();
  });

  it('preserves aria-*="false" in setAttr while removing non-aria false and nullish attrs', () => {
    const node = el('button', { type: 'button' });
    setAttr(node, 'aria-pressed', false);
    setAttr(node, 'aria-expanded', true);
    setAttr(node, 'disabled', true);
    expect(node.getAttribute('aria-pressed')).toBe('false');
    expect(node.getAttribute('aria-expanded')).toBe('true');
    expect(node.getAttribute('disabled')).toBe('true');

    setAttr(node, 'disabled', false);
    setAttr(node, 'aria-expanded', null);
    expect(node.hasAttribute('disabled')).toBe(false);
    expect(node.hasAttribute('aria-expanded')).toBe(false);
    expect(node.getAttribute('aria-pressed')).toBe('false');
  });

  it('creates SVG elements in SVG_NS and keeps foreignObject HTML children in HTML_NS', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const handle = mount(container, () =>
      svg(
        'svg',
        { attrs: { viewBox: '0 0 24 24', 'stroke-width': '1.15' }, dataset: { foSvg: 'true' } },
        svg('path', { attrs: { d: 'm10 8 4 4-4 4' } }),
        svg(
          'foreignObject',
          { attrs: { width: '10', height: '10' } },
          el('div', { dataset: { innerHtml: 'true' } }, 'hi'),
        ),
      ),
    );

    const svgNode = container.querySelector('svg');
    expect(svgNode?.namespaceURI).toBe(SVG_NS);
    expect(svgNode?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svgNode?.getAttribute('stroke-width')).toBe('1.15');
    expect(svgNode?.querySelector('path')?.namespaceURI).toBe(SVG_NS);
    expect(container.querySelector('[data-inner-html]')?.namespaceURI).toBe(HTML_NS);
    handle.unmount();
  });

  it('disposes Scope cleanups in LIFO order, disposes children on parent dispose, and detaches disposed children', () => {
    const events: string[] = [];
    const parent = createScope();
    const childA = parent.child();
    const childB = parent.child();
    const target = new EventTarget();
    const listener = vi.fn();
    const unsub = vi.fn();

    parent.onCleanup(() => events.push('parent-1'));
    parent.onCleanup(() => events.push('parent-2'));
    childA.onCleanup(() => events.push('childA'));
    childB.onCleanup(() => events.push('childB-1'));
    childB.onCleanup(() => events.push('childB-2'));
    childB.listen(target, 'ping', listener);
    childB.subscribe(() => unsub, () => undefined);

    childA.dispose();
    expect(childA.disposed).toBe(true);
    expect(events).toEqual(['childA']);

    target.dispatchEvent(new Event('ping'));
    expect(listener).toHaveBeenCalledOnce();

    parent.dispose();
    expect(parent.disposed).toBe(true);
    expect(childB.disposed).toBe(true);
    expect(unsub).toHaveBeenCalledOnce();
    expect(events).toEqual(['childA', 'parent-2', 'parent-1', 'childB-2', 'childB-1']);

    target.dispatchEvent(new Event('ping'));
    expect(listener).toHaveBeenCalledOnce();

    parent.dispose();
    expect(events).toHaveLength(5);
  });

  it('reconciles keyedList with LIS moves, preserves DOM state, and disposes removed keys', () => {
    const cleanups: string[] = [];
    const listContainer = el('div');
    document.body.appendChild(listContainer);

    const createItemRow = (id: string): KeyedRow<string> => {
      let currentId = id;
      const label = el('span', null, id);
      const details = el('details', { dataset: { itemDetails: id } }, el('summary', null, id), 'body');
      const element = el('div', { dataset: { item: id } }, label, details);
      return {
        element,
        update(nextId) {
          currentId = nextId;
          label.textContent = nextId;
        },
        dispose() {
          cleanups.push(currentId);
        },
      };
    };

    const list = keyedList(listContainer, (id) => id, createItemRow);
    list.update(['a', 'b', 'c']);

    const nodeA = listContainer.querySelector('[data-item="a"]');
    const nodeB = listContainer.querySelector('[data-item="b"]');
    const detailsB = listContainer.querySelector('[data-item-details="b"]') as HTMLDetailsElement;
    detailsB.open = true;

    list.update(['c', 'a', 'b']);
    expect([...listContainer.querySelectorAll('[data-item]')].map((node) => node.getAttribute('data-item'))).toEqual([
      'c',
      'a',
      'b',
    ]);
    expect(listContainer.querySelector('[data-item="a"]')).toBe(nodeA);
    expect(listContainer.querySelector('[data-item="b"]')).toBe(nodeB);
    expect((listContainer.querySelector('[data-item-details="b"]') as HTMLDetailsElement).open).toBe(true);

    list.update(['c', 'a']);
    expect(cleanups).toEqual(['b']);
    expect(listContainer.querySelector('[data-item="b"]')).toBeNull();

    list.dispose();
    expect(cleanups).toEqual(['b', 'a', 'c']);
    expect(listContainer.children.length).toBe(0);
  });

  it('batches createSignal updates so subscribers run once per signal at outermost batch exit', () => {
    const count = createSignal(1);
    const label = createSignal('a');
    const seenCounts: number[] = [];
    const seenLabels: string[] = [];

    const offCount = count.subscribe((v) => seenCounts.push(v));
    const offLabel = label.subscribe((v) => seenLabels.push(v));

    count.set(1);
    expect(seenCounts).toEqual([]);

    batch(() => {
      count.set((prev) => prev + 1);
      count.set((prev) => prev + 1);
      label.set('b');
      label.set('c');
      expect(seenCounts).toEqual([]);
      expect(seenLabels).toEqual([]);
    });

    expect(count.get()).toBe(3);
    expect(seenCounts).toEqual([3]);
    expect(seenLabels).toEqual(['c']);

    offCount();
    offLabel();
  });

  it('preserves caret selection in setInputValue for focused inputs and textareas', () => {
    const input = el('input', { value: 'hello world' });
    const textarea = el('textarea', { value: 'hello world' });
    document.body.append(input, textarea);

    input.focus();
    input.setSelectionRange(5, 5, 'forward');
    setInputValue(input, 'hello! world');
    expect(input.value).toBe('hello! world');
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(5);
    expect(input.selectionEnd).toBe(5);

    textarea.focus();
    textarea.setSelectionRange(6, 9, 'backward');
    setInputValue(textarea, 'hello!! world');
    expect(textarea.value).toBe('hello!! world');
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(6);
    expect(textarea.selectionEnd).toBe(9);
  });

  it('mounts and unmounts via mount(), disposing scope and clearing container on error or unmount', () => {
    const container = el('div');
    const cleanupSpy = vi.fn();

    const handle = mount(container, (scope) => {
      scope.onCleanup(cleanupSpy);
      return el('span', { dataset: { mounted: 'true' } }, 'ready');
    });
    expect(container.querySelector('[data-mounted="true"]')?.textContent).toBe('ready');

    handle.unmount();
    expect(cleanupSpy).toHaveBeenCalledOnce();
    expect(container.children.length).toBe(0);

    const failSpy = vi.fn();
    expect(() =>
      mount(container, (scope) => {
        scope.onCleanup(failSpy);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(failSpy).toHaveBeenCalledOnce();
    expect(container.children.length).toBe(0);
  });

  it('renders, rerenders, and cleans up via testing.ts and poolday-dom-testing.ts', async () => {
    const disposedDirect = vi.fn();
    const count = createSignal(1);

    const directView = renderDirect((scope) => {
      scope.onCleanup(disposedDirect);
      const label = el('span', null, `Count:${count.get()}`);
      scope.subscribe(count.subscribe, () => {
        label.textContent = `Count:${count.get()}`;
      });
      return el(
        'div',
        null,
        label,
        el('button', { type: 'button', on: { click: () => count.set((v) => v + 1) } }, 'Bump'),
      );
    });

    expect(within(directView.container).getByText('Count:1')).toBeTruthy();
    within(directView.container).getByRole('button', { name: 'Bump' }).click();
    await waitFor(() => expect(within(directView.container).getByText('Count:2')).toBeTruthy());

    cleanupDirect();
    expect(disposedDirect).toHaveBeenCalledOnce();
    expect(directView.container.isConnected).toBe(false);

    const firstScopeDisposed = vi.fn();
    const secondScopeDisposed = vi.fn();
    const fixtureView = renderFixture((scope) => {
      scope.onCleanup(firstScopeDisposed);
      return el('span', null, 'v1');
    });
    expect(fixtureView.getByText('v1')).toBeTruthy();

    fixtureView.rerender((scope) => {
      scope.onCleanup(secondScopeDisposed);
      return el('span', null, 'v2');
    });
    expect(firstScopeDisposed).toHaveBeenCalledOnce();
    expect(fixtureView.getByText('v2')).toBeTruthy();

    cleanupFixture();
    expect(secondScopeDisposed).toHaveBeenCalledOnce();
    expect(fixtureView.container.isConnected).toBe(false);
  });
});
