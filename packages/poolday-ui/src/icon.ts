import { el, svg } from '@reploid/poolday-dom';
import { cx } from './internal.js';

type SvgShape =
  | readonly ['path', string]
  | readonly ['circle', number, number, number]
  | readonly ['rect', number, number, number, number, number?];

// Line icons on a 24-unit grid; size and colour come from the icon box primitive (20px, `currentColor`).
const PATHS = {
  menu: [['path', 'M4 6h16M4 12h16M4 18h16']],
  privacy: [['path', 'm12 3 8 3v5c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6l8-3Z']],
  // Readable by another computer. The shield (`privacy`) is kept for content that stays on this computer.
  exposed: [
    ['path', 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z'],
    ['circle', 12, 12, 3],
  ],
  help: [
    ['circle', 12, 12, 9],
    ['path', 'M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2m0 3v.1'],
  ],
  docs: [['path', 'M4 5.5A2.5 2.5 0 0 1 6.5 3H12v17H6.5A2.5 2.5 0 0 0 4 22V5.5ZM20 5.5A2.5 2.5 0 0 0 17.5 3H12v17h5.5a2.5 2.5 0 0 1 2.5 2V5.5Z']],
  chevron: [['path', 'm7 10 5 5 5-5']],
  next: [['path', 'm10 8 4 4-4 4']],
  back: [['path', 'M19 12H5m6-6-6 6 6 6']],
  compose: [['path', 'M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M17.5 3.5a2 2 0 0 1 3 3L13 14l-4 1 1-4 7.5-7.5Z']],
  download: [['path', 'M12 4v11m-5-5 5 5 5-5M5 20h14']],
  upload: [['path', 'M12 16V5m-5 5 5-5 5 5M5 20h14']],
  link: [['path', 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1m2 4a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1']],
  plus: [['path', 'M12 5v14M5 12h14']],
  attach: [['path', 'm8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2m-7 13 8-8']],
  search: [
    ['circle', 11, 11, 6],
    ['path', 'm16 16 5 5'],
  ],
  send: [['path', 'M12 20V4m-6 6 6-6 6 6']],
  stop: [['rect', 6, 6, 12, 12, 2]],
  more: [
    ['circle', 5, 12, 1],
    ['circle', 12, 12, 1],
    ['circle', 19, 12, 1],
  ],
  threads: [
    ['circle', 5, 6, 1],
    ['circle', 5, 12, 1],
    ['circle', 5, 18, 1],
    ['path', 'M10 6h10M10 12h10M10 18h10'],
  ],
  model: [['path', 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 10v8M3 8l9 5 9-5M7.5 5.5l9 5']],
  check: [['path', 'm5 12 4 4L19 6']],
  retry: [['path', 'M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1']],
  clock: [
    ['circle', 12, 12, 9],
    ['path', 'M12 7v5l3 2'],
  ],
  copy: [
    ['rect', 8, 8, 12, 13, 2],
    ['path', 'M16 8V3H3v13h5'],
  ],
  close: [['path', 'm6 6 12 12M18 6 6 18']],
  tokens: [['path', 'M8 4 6 20M18 4l-2 16M3 9h18M2 15h18']],
  chat: [['path', 'M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4 3v-3H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z']],
  account: [
    ['circle', 12, 8, 4],
    ['path', 'M4 21a8 8 0 0 1 16 0'],
  ],
  activity: [['path', 'M3 12h4l3-7 4 14 3-7h4']],
  peers: [
    ['rect', 8, 2, 8, 6, 1],
    ['rect', 1, 15, 8, 6, 1],
    ['rect', 15, 15, 8, 6, 1],
    ['path', 'M12 8v4M5 15v-3h14v3'],
  ],
  device: [
    ['rect', 3, 4, 18, 13, 2],
    ['path', 'M8 21h8m-4-4v4'],
  ],
  settings: [
    ['circle', 12, 12, 3],
    [
      'path',
      'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
    ],
  ],
} satisfies Record<string, readonly SvgShape[]>;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as readonly IconName[];

function renderShape(shape: SvgShape): SVGElement {
  if (shape[0] === 'path') return svg('path', { attrs: { d: shape[1] } });
  if (shape[0] === 'circle') return svg('circle', { attrs: { cx: shape[1], cy: shape[2], r: shape[3] } });
  return svg('rect', {
    attrs: {
      x: shape[1],
      y: shape[2],
      width: shape[3],
      height: shape[4],
      ...(shape[5] !== undefined ? { rx: shape[5] } : {}),
    },
  });
}

/** A line icon centred in its box; decorative, so the control carrying it owns the name. */
export function Icon({ name, size = 'md' }: { readonly name: IconName; readonly size?: 'sm' | 'md' }): HTMLSpanElement {
  return el(
    'span',
    {
      className: cx('pool-icon-box', size === 'sm' && 'pool-icon-box-sm'),
      attrs: { 'aria-hidden': 'true' },
    },
    IconGlyph({ name }),
  );
}

/** The bare glyph, for controls whose own box centres it (icon buttons, the option mark). */
export function IconGlyph({ name }: { readonly name: IconName }): SVGSVGElement {
  return svg(
    'svg',
    {
      attrs: {
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': name === 'next' ? '1.15' : '1.5',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
    },
    ...PATHS[name].map(renderShape),
  );
}
