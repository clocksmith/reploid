import { el } from '@reploid/poolday-dom';

/** How a token's value is previewed on the design page. */
export type SwatchKind =
  | 'color'
  | 'image'
  | 'shadow'
  | 'length'
  | 'radius'
  | 'border'
  | 'text'
  | 'weight'
  | 'family'
  | 'none';

export type TokenSwatchProps = {
  readonly name: string;
  readonly kind: SwatchKind;
};

const TOKEN_NAME = /^--pool-[a-z0-9-]+$/;

/**
 * A live preview of one token: the swatch reads the token itself through a parameter, so it
 * always shows the value the current theme resolves, never a copy.
 */
export function TokenSwatch({ name, kind }: TokenSwatchProps): HTMLSpanElement {
  if (kind === 'none' || !TOKEN_NAME.test(name)) {
    return el('span', {
      className: 'pool-swatch pool-swatch-none',
      attrs: { 'aria-hidden': 'true' },
    });
  }
  const sample = kind === 'text' || kind === 'weight' || kind === 'family';
  return el(
    'span',
    {
      className: `pool-swatch pool-swatch-${kind}`,
      style: { '--pool-param-swatch': `var(${name})` },
      attrs: { 'aria-hidden': 'true' },
    },
    sample ? 'Aa' : null,
  );
}
