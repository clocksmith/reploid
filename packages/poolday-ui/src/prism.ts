import { el, nextId, svg, type Scope } from '@reploid/poolday-dom';
import { syncDataAttrs, type ControlHandle, type DataAttributes } from './internal.js';

export type PrismProps = {
  readonly enhance?: (shell: HTMLElement) => () => void;
  readonly data?: DataAttributes;
};

function buildPrismSvg(id: string): SVGSVGElement {
  return svg(
    'svg',
    { className: 'pool-prism-still', attrs: { viewBox: '0 0 480 420', focusable: 'false' } },
    svg(
      'defs',
      null,
      svg(
        'linearGradient',
        { id: `${id}-glass`, attrs: { x1: '0', y1: '0', x2: '1', y2: '1' } },
        svg('stop', { className: 'pool-prism-stop-light' }),
        svg('stop', { className: 'pool-prism-stop-mid', attrs: { offset: '.45' } }),
        svg('stop', { className: 'pool-prism-stop-cool', attrs: { offset: '.7' } }),
        svg('stop', { className: 'pool-prism-stop-warm', attrs: { offset: '1' } }),
      ),
      svg(
        'linearGradient',
        { id: `${id}-edge`, attrs: { x1: '0', y1: '0', x2: '1', y2: '1' } },
        svg('stop', { className: 'pool-prism-stop-green' }),
        svg('stop', { className: 'pool-prism-stop-light', attrs: { offset: '.4' } }),
        svg('stop', { className: 'pool-prism-stop-cyan', attrs: { offset: '.65' } }),
        svg('stop', { className: 'pool-prism-stop-violet', attrs: { offset: '1' } }),
      ),
    ),
    svg('ellipse', { className: 'pool-prism-shadow', attrs: { cx: '240', cy: '344', rx: '154', ry: '39' } }),
    svg(
      'g',
      { className: 'pool-prism-facets', attrs: { stroke: `url(#${id}-edge)` } },
      svg('path', { attrs: { d: 'M239 55 373 167 270 304 116 200Z', fill: `url(#${id}-glass)` } }),
      svg('path', { className: 'pool-prism-facet-light', attrs: { d: 'M239 55 244 186 116 200Z' } }),
      svg('path', { className: 'pool-prism-facet-mid', attrs: { d: 'M239 55 373 167 244 186Z' } }),
      svg('path', { className: 'pool-prism-facet-cool', attrs: { d: 'M244 186 373 167 270 304Z' } }),
      svg('path', { className: 'pool-prism-facet-warm', attrs: { d: 'M116 200 244 186 270 304Z' } }),
    ),
  );
}

/**
 * The decorative prism: glass artwork beside a page's title. It is artwork only: it never signals execution and is
 * hidden from assistive technology. The still drawing takes the prism tokens; `enhance`, when given, may draw a
 * light effect on the prism's canvas and returns its cleanup. The enhancer marks the prism
 * `data-prism-state="ready"` once it draws and must not animate under reduced motion; until then, and under forced
 * colours, the still shows.
 */
export function createPrism(
  scope: Scope | undefined,
  props: PrismProps = {},
): ControlHandle<HTMLSpanElement, PrismProps> {
  const id = nextId('prism').replace(/[^a-zA-Z0-9_-]/g, '');
  const element = el(
    'span',
    {
      className: 'pool-prism-art',
      attrs: { 'aria-hidden': 'true', 'data-pool-prism': '' },
    },
    buildPrismSvg(id),
    el('canvas', { className: 'pool-prism-canvas', attrs: { 'data-pool-prism-canvas': '' } }),
  );
  let prevData: DataAttributes | undefined;
  let currentEnhance: PrismProps['enhance'] = undefined;
  let cleanup: (() => void) | undefined;

  const disposeEnhancer = (): void => {
    cleanup?.();
    cleanup = undefined;
  };

  scope?.onCleanup(disposeEnhancer);

  const update = (next: PrismProps): void => {
    syncDataAttrs(element, prevData, next.data);
    prevData = next.data;
    if (next.enhance !== currentEnhance) {
      disposeEnhancer();
      currentEnhance = next.enhance;
      if (currentEnhance && !scope?.disposed) {
        cleanup = currentEnhance(element);
      }
    }
  };

  update(props);
  return { element, update };
}

/**
 * The decorative prism: glass artwork beside a page's title. It is artwork only: it never signals execution and is
 * hidden from assistive technology.
 */
export function Prism(props: PrismProps = {}, scope?: Scope): HTMLSpanElement {
  return createPrism(scope, props).element;
}
