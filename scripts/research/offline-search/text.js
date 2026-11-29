/** Words and answer matching for the offline search experiment. Browser-safe. */
const STOP = new Set(('a an and are as at be been being but by can could did do does for from had has have he her his i if in into is it its '
  + 'may me might my of on or our she should so than that the their them then there these they this those to was we were what when where '
  + 'which who whom why will with would you your').split(' '));

export const words = text => String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
export const queryWords = text => { const all = words(text), kept = all.filter(word => !STOP.has(word)); return [...new Set(kept.length ? kept : all)]; };

/** The usual open-question normalization: case, accents, punctuation and articles do not matter. */
export const normalizeAnswer = text => words(text).filter(word => !['a', 'an', 'the'].includes(word)).join(' ');
export const containsAnswer = (text, answers) => {
  const body = ` ${normalizeAnswer(text)} `;
  return answers.some(answer => { const norm = normalizeAnswer(answer); return norm !== '' && body.includes(` ${norm} `); });
};
export const matchesAnswer = (given, answers) => answers.some(answer => normalizeAnswer(answer) !== '' && normalizeAnswer(answer) === normalizeAnswer(given));
