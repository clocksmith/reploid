/**
 * CSS parsing and literal policy shared by the design-system checkers:
 * scripts/verify-poolday-css-layers.js (Poolday) and scripts/verify-rd-css.js (RD, Zero and X).
 * Both systems follow one rule set: lengths, durations, colours and type values come from
 * tokens; a value that belongs to one primitive (stacking order, angle, count) is written there.
 */

export const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|%23[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|hsl|oklch|oklab|lab|lch)\(\s*\d/;
const NAMED_COLORS = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown '
  + 'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray '
  + 'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue '
  + 'darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite '
  + 'forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory '
  + 'khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen '
  + 'lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime '
  + 'limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue '
  + 'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive '
  + 'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum '
  + 'powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue '
  + 'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke '
  + 'yellow yellowgreen').split(' '));
const SYSTEM_COLORS = new Set(('accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field '
  + 'fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext').split(' '));
/* Named and system colors in a value, ignoring var() names, strings and url() payloads.
   System colors are legitimate only where forced colors replace the palette. */
export const namedColors = (value, context) => {
  const bare = value.replace(/var\([^)]*\)/g, ' ').replace(/url\([^)]*\)/g, ' ').replace(/(["'])(?:\\.|(?!\1).)*\1/g, ' ');
  const forced = context.some((c) => /forced-colors\s*:\s*active/.test(c));
  return [...bare.matchAll(/(?<![\w-])([a-zA-Z]+)(?![\w-])/g)].map((m) => m[1].toLowerCase())
    .filter((word) => NAMED_COLORS.has(word) || (SYSTEM_COLORS.has(word) && !forced));
};

/* Literal policy. Lengths, durations, colours and type values come from tokens. A value that
   belongs to one primitive is written there: unitless numbers (stacking order, scale, counts,
   dash lengths), angles, and percentages outside opacity and colour mixing. */
const TYPE_PROPERTIES = new Set(['font-size', 'font-weight', 'line-height', 'letter-spacing', 'font', 'word-spacing']);
const STRUCTURAL_PROPERTIES = new Set(['grid-column', 'grid-row', 'grid-area', 'grid-column-start', 'grid-column-end',
  'grid-row-start', 'grid-row-end', 'order', 'flex', 'flex-grow', 'flex-shrink', 'aspect-ratio', 'grid-template-columns',
  'grid-template-rows', 'grid-auto-columns', 'grid-auto-rows', 'animation-iteration-count', '-webkit-line-clamp',
  'line-clamp', 'column-count', 'columns']);
const GEOMETRY_PROPERTIES = new Set(['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'inline-size',
  'block-size', 'min-inline-size', 'max-inline-size', 'min-block-size', 'max-block-size', 'top', 'right', 'bottom', 'left',
  'inset', 'inset-inline', 'inset-block', 'inset-inline-start', 'inset-inline-end', 'inset-block-start', 'inset-block-end',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'margin-inline', 'margin-block',
  'margin-inline-start', 'margin-inline-end', 'margin-block-start', 'margin-block-end', 'padding', 'padding-top',
  'padding-right', 'padding-bottom', 'padding-left', 'padding-inline', 'padding-block', 'padding-inline-start',
  'padding-inline-end', 'padding-block-start', 'padding-block-end', 'gap', 'row-gap', 'column-gap', 'translate',
  'transform', 'transform-origin', 'flex', 'flex-basis', 'background-size', 'background-position', 'background-position-x',
  'background-position-y', 'mask-size', 'mask-position', '-webkit-mask-size', '-webkit-mask-position', 'clip-path',
  'object-position', 'grid-template-columns', 'grid-template-rows', 'grid-auto-columns', 'grid-auto-rows']);
const VIEWPORT_UNITS = new Set(['vw', 'vh', 'dvh', 'svh', 'lvh', 'dvw', 'svw', 'lvw', 'vmin', 'vmax']);
const NUMERIC_LITERAL = /(?<![\w.#-])(-?(?:\d*\.\d+|\d+))(%|[a-zA-Z]+)?(?![\w.])/g;
const opaqueValue = (value) => {
  let bare = value, previous;
  do { previous = bare; bare = bare.replace(/var\(\s*--[\w-]+\s*(?:,[^()]*)?\)/g, ' '); } while (bare !== previous);
  return bare.replace(/url\([^)]*\)/g, ' ').replace(/(["'])(?:\\.|(?!\1).)*\1/g, ' ');
};
const ANGLE_UNITS = new Set(['deg', 'turn', 'rad', 'grad']);
const allowedLiteral = (property, number, unit, multiplier, value, isParameter) => {
  if (number === 0) return true;
  if (unit === '') {
    if (multiplier || STRUCTURAL_PROPERTIES.has(property)) return true;
    return !TYPE_PROPERTIES.has(property) && (property !== 'opacity' || number === 1);
  }
  if (unit === 'fr') return /^grid-(template|auto)-/.test(property);
  if (ANGLE_UNITS.has(unit)) return true;
  if (unit === '%') return property !== 'opacity' && !/color-mix\(/.test(value);
  if (VIEWPORT_UNITS.has(unit)) return GEOMETRY_PROPERTIES.has(property) || isParameter(property);
  return false;
};
export const literalViolations = (property, value, { isParameter = () => false } = {}) => {
  const bare = opaqueValue(value);
  return [...bare.matchAll(NUMERIC_LITERAL)].filter((match) => {
    const before = bare.slice(0, match.index).trimEnd().slice(-1);
    const after = bare.slice(match.index + match[0].length).trimStart()[0];
    const multiplier = before === '*' || before === '/' || after === '*';
    return !allowedLiteral(property, Number(match[1]), (match[2] || '').toLowerCase(), multiplier, value, isParameter);
  }).map((match) => match[0]);
};

export const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

/** Walk declarations with selector + at-rule context. */
export const walkDeclarations = (clean, visit) => {
  const contextStack = [];
  let buffer = '';
  let line = 1;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '\n') line += 1;
    if (ch === '{') {
      contextStack.push(buffer.trim());
      buffer = '';
    } else if (ch === '}') {
      contextStack.pop();
      buffer = '';
    } else if (ch === ';') {
      const declaration = buffer.trim();
      buffer = '';
      const colon = declaration.indexOf(':');
      if (colon > 0 && contextStack.length > 0) {
        const property = declaration.slice(0, colon).trim();
        const value = declaration.slice(colon + 1).trim();
        visit({ property, value, line, context: [...contextStack] });
      }
    } else {
      buffer += ch;
    }
  }
};

export const inKeyframes = (context) => context.some((c) => c.startsWith('@keyframes'));

/* Split a selector list on top-level commas. */
export const splitSelectors = (text) => {
  const parts = []; let depth = 0, start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
};

export const VISUAL_PROPERTY = /^(color|background(-color|-image)?|border(-(top|bottom|left|right|block|inline))?(-color|-style)?|border-radius|box-shadow|font(-size|-weight|-family)?|line-height|letter-spacing|text-transform|opacity|filter|backdrop-filter|-webkit-backdrop-filter|outline(-color)?|text-decoration|text-shadow|mask-image|-webkit-mask-image)$/;

export const varRefs = (value) => [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
