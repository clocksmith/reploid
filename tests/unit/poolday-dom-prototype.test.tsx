import { cleanup, fireEvent, render, screen, waitFor, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  component,
  createSignal,
  defineLightElement,
  flush,
  h,
  HTML_NS,
  mount,
  SVG_NS,
} from '../../packages/poolday-dom/src/index';

let activeUnmount: (() => void) | null = null;

afterEach(() => {
  activeUnmount?.();
  activeUnmount = null;
  cleanup();
  document.body.innerHTML = '';
});

describe('@reploid/poolday-dom core runtime', () => {
  it('reconciles keyed lists with LIS moves, preserves stateful DOM/dialogs, and fires cleanup on key change', () => {
    const cleanups: string[] = [];
    const refEvents: Array<[string, boolean]> = [];

    const StatefulItem = component<{ readonly id: string }>((ctx) => {
      let clicks = 0;
      let currentId = '';
      ctx.onCleanup(() => cleanups.push(currentId));
      return ({ id }) => {
        currentId = id;
        return h(
          'div',
          {
            'data-item': id,
            ref: (el: Element | null) => refEvents.push([id, el !== null]),
          },
          h('button', { type: 'button', onClick: () => { clicks += 1; ctx.invalidate(); } }, `${id}:${clicks}`),
          h('details', { 'data-item-details': id }, h('summary', null, id), 'body'),
        );
      };
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const renderIds = (ids: string[]) => ids.map((id) => StatefulItem({ key: id, id }));

    const handle = mount(container, h('div', null, ...renderIds(['a', 'b', 'c'])));
    activeUnmount = handle.unmount;

    const nodeA = container.querySelector('[data-item="a"]');
    const nodeB = container.querySelector('[data-item="b"]');
    const detailsB = container.querySelector('[data-item-details="b"]') as HTMLDetailsElement;
    detailsB.open = true;

    handle.update(h('div', null, ...renderIds(['c', 'a', 'b'])));
    expect([...container.querySelectorAll('[data-item]')].map((el) => el.getAttribute('data-item'))).toEqual(['c', 'a', 'b']);
    expect(container.querySelector('[data-item="a"]')).toBe(nodeA);
    expect(container.querySelector('[data-item="b"]')).toBe(nodeB);
    expect((container.querySelector('[data-item-details="b"]') as HTMLDetailsElement).open).toBe(true);

    handle.update(h('div', null, ...renderIds(['c', 'a'])));
    expect(cleanups).toEqual(['b']);
    expect(refEvents).toContainEqual(['b', false]);
  });

  it('preserves caret selection inside controlled inputs and textareas across re-renders', () => {
    const valueSignal = createSignal('hello world');
    const noteSignal = createSignal('idle');

    const ControlledView = component((ctx) => {
      ctx.subscribe(valueSignal.subscribe);
      ctx.subscribe(noteSignal.subscribe);
      return () =>
        h(
          'div',
          null,
          h('input', {
            'data-controlled-input': true,
            value: valueSignal.get(),
            onInput: (e: Event) => valueSignal.set((e.currentTarget as HTMLInputElement).value),
          }),
          h('textarea', {
            'data-controlled-textarea': true,
            value: valueSignal.get(),
            onInput: (e: Event) => valueSignal.set((e.currentTarget as HTMLTextAreaElement).value),
          }),
          h('span', { 'data-sibling': true }, noteSignal.get()),
        );
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const handle = mount(container, ControlledView({}));
    activeUnmount = handle.unmount;

    const input = container.querySelector('[data-controlled-input]') as HTMLInputElement;
    input.focus();
    input.value = 'hello! world';
    input.setSelectionRange(6, 6);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    noteSignal.set('updated');
    flush();

    expect(input.value).toBe('hello! world');
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(6);
    expect(input.selectionEnd).toBe(6);

    const textarea = container.querySelector('[data-controlled-textarea]') as HTMLTextAreaElement;
    textarea.focus();
    textarea.value = 'hello!! world';
    textarea.setSelectionRange(7, 7);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    flush();
    expect(textarea.selectionStart).toBe(7);
  });

  it('creates SVG elements in SVG_NS, maps SVG attributes, and resets foreignObject children to HTML_NS', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const handle = mount(
      container,
      h(
        'svg',
        { viewBox: '0 0 24 24', strokeWidth: '1.15', 'data-fo-svg': true },
        h('path', { d: 'm10 8 4 4-4 4' }),
        h('foreignObject', { width: 10, height: 10 }, h('div', { 'data-inner-html': true }, 'hi')),
      ),
    );
    activeUnmount = handle.unmount;

    const svg = container.querySelector('svg');
    expect(svg?.namespaceURI).toBe(SVG_NS);
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.getAttribute('stroke-width')).toBe('1.15');
    expect(svg?.querySelector('path')?.namespaceURI).toBe(SVG_NS);
    expect(container.querySelector('[data-inner-html]')?.namespaceURI).toBe(HTML_NS);
  });

  it('hosts stateful JSX/component trees inside a Light-DOM custom element with clean disposal', async () => {
    const count = createSignal(1);
    const disposed = vi.fn();
    const Widget = component<{ readonly label: string }>((ctx) => {
      ctx.subscribe(count.subscribe);
      ctx.onCleanup(disposed);
      return ({ label }) =>
        h(
          'div',
          { 'data-widget': true },
          h('span', null, `${label}:${count.get()}`),
          h('button', { type: 'button', onClick: () => count.set((v) => v + 1) }, 'Bump'),
        );
    });

    defineLightElement<{ readonly label: string }>('poolday-dom-widget-test', ({ label }) => Widget({ label }));
    const el = document.createElement('poolday-dom-widget-test') as HTMLElement & { props: { readonly label: string } };
    el.props = { label: 'Count' };
    document.body.appendChild(el);
    expect(within(el).getByText('Count:1')).toBeTruthy();

    await userEvent.click(within(el).getByRole('button', { name: 'Bump' }));
    await waitFor(() => expect(within(el).getByText('Count:2')).toBeTruthy());

    el.remove();
    expect(disposed).toHaveBeenCalledOnce();
    void render;
    void fireEvent;
    void screen;
  });
});
