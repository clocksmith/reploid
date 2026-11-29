/** Coverage, paired differences and the contract's gates (docs/research/offline-wikipedia-leads-search.md). */
import { createHash } from 'node:crypto';
import { containsAnswer, matchesAnswer, normalizeAnswer } from './text.js';

const assert = (ok, message) => { if (!ok) throw new Error(message); };
const hash = text => createHash('sha256').update(text).digest('hex');
export const CONTRACT = Object.freeze({ heldOut: 1000, accuracyGain: 0.05, wrongIncrease: 0.02, support: 0.9, coverage: 0.3, milliseconds: 300, bytes: 150e6 });

/** Random but reproducible: shard and split follow a seeded hash, never a topic or a question. */
export const shardOf = (id, count, seed) => parseInt(hash(`${seed}/shard/${id}`).slice(0, 8), 16) % count;
export function splitQuestions(questions, { heldOut = CONTRACT.heldOut, tuning, seed }) {
  const unique = [...new Map(questions.map(row => [normalizeAnswer(row.question), row])).values()];
  assert(unique.length >= heldOut + tuning, 'Not enough distinct questions');
  const ordered = unique.map(row => [hash(`${seed}/question/${normalizeAnswer(row.question)}`), row]).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([, row]) => row);
  return { heldOut: ordered.slice(0, heldOut), tuning: ordered.slice(heldOut, heldOut + tuning) };
}

/** An upper bound on answerability: some shipped lead holds the answer string. Labelling decides whether it answers. */
export const isCovered = (texts, answers) => texts.some(text => containsAnswer(text, answers));

const ABSTAIN = /^(i (do not|don t) know|unknown|i m not sure)\b/;
export function gradeAnswer(answer, answers) {
  const given = normalizeAnswer(answer);
  if (!given || ABSTAIN.test(given)) return 'abstained';
  return matchesAnswer(answer, answers) ? 'correct' : 'review';
}

/** Difference in proportions for the same questions, with its 95% interval (paired Wald). */
export function pairedDifference(first, second) {
  assert(first.length === second.length && first.length > 1, 'Paired results need the same questions');
  const n = first.length;
  let gained = 0, lost = 0;
  for (let index = 0; index < n; index++) { if (second[index] && !first[index]) gained++; if (first[index] && !second[index]) lost++; }
  const difference = (gained - lost) / n, error = Math.sqrt(((gained + lost) / n - difference ** 2) / n);
  return { n, gained, lost, difference, low: difference - 1.959964 * error, high: difference + 1.959964 * error };
}

/** Arms are lists of { correct, wrong, supported } in question order; wrong excludes "I don't know". */
export function judge({ none, arm, milliseconds95, bytes, requests }, limits = CONTRACT) {
  assert(none.length === limits.heldOut && arm.length === limits.heldOut, 'Score exactly the held-out questions');
  const accuracy = pairedDifference(none.map(row => row.correct), arm.map(row => row.correct));
  const wrong = pairedDifference(none.map(row => row.wrong), arm.map(row => row.wrong));
  const right = arm.filter(row => row.correct), support = right.length ? right.filter(row => row.supported).length / right.length : 0;
  const gates = { accuracy: accuracy.difference >= limits.accuracyGain && accuracy.low > 0, wrong: wrong.difference <= limits.wrongIncrease,
    support: support >= limits.support, speed: milliseconds95 <= limits.milliseconds, size: bytes <= limits.bytes, privacy: requests === 0 };
  return { pass: Object.values(gates).every(Boolean), gates, accuracy, wrong, support };
}
export const beatsBaseline = (baseline, proposed) => pairedDifference(baseline.map(row => row.correct), proposed.map(row => row.correct)).low > 0;
