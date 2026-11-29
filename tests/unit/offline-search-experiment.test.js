// The offline search experiment's tooling on synthetic text. No real corpus, question or model is read.
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildCorpus, largestFitting } from '../../scripts/research/offline-search/build-corpus.js';
import { bm25, openShard } from '../../scripts/research/offline-search/search-index.js';
import { beatsBaseline, gradeAnswer, isCovered, judge, pairedDifference, shardOf, splitQuestions } from '../../scripts/research/offline-search/evaluation.js';
import { createLinkCounter, pagesOf, plainLead, rankByLinks, readPage } from '../../scripts/research/offline-search/wiki-leads.js';

const article = (id, title, text) => ({ id: String(id), revision: '9', title, text });
const many = Array.from({ length: 300 }, (_, n) => article(n + 1, `Article ${n + 1}`, `Filler text about subject ${n % 17} and place ${n % 29}. Café number ${n}.`));
const corpus = [...many, article(900, 'Ocean tide', 'Tides are the rise and fall of sea levels caused by the Moon.'), article(901, 'Moon', 'The Moon orbits the Earth.'),
  article(902, 'Éclair', 'A French pastry.')];
const open = built => built.files.map(file => openShard(new Uint8Array(file), { decompress: bytes => gunzipSync(bytes) }));

describe('search index', () => {
  it('finds the document, reads its text back exactly, and folds accents and case', async () => {
    const shards = open(buildCorpus(corpus, { shards: 1, seed: 's' }));
    const [first] = await bm25(shards, 'What causes the ocean TIDE to rise and fall?');
    expect(first).toMatchObject({ id: '900', title: 'Ocean tide', text: corpus[300].text, revision: '9' });
    expect((await bm25(shards, 'eclair'))[0].id).toBe('902');
    expect(await bm25(shards, 'zzzz qqqq')).toEqual([]);
  });

  it('matches a direct BM25 calculation, and ranks the same however many shards there are', async () => {
    const docs = corpus.map(doc => ({ doc, tokens: `${doc.title} ${doc.text}`.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) }));
    const average = docs.reduce((sum, row) => sum + row.tokens.length, 0) / docs.length;
    const terms = ['moon', 'earth', 'filler'];
    const direct = docs.map(({ doc, tokens }) => ({ id: doc.id, score: terms.reduce((sum, term) => {
      const times = tokens.filter(token => token === term).length, df = docs.filter(row => row.tokens.includes(term)).length;
      return times ? sum + Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)) * times * 2.2 / (times + 1.2 * (0.25 + 0.75 * tokens.length / average)) : sum;
    }, 0) })).sort((x, y) => y.score - x.score);
    for (const shards of [1, 4]) {
      const rows = await bm25(open(buildCorpus(corpus, { shards, seed: 's' })), 'moon earth filler', { limit: 2 });
      expect(rows.map(row => row.id)).toEqual(direct.slice(0, 2).map(row => row.id));
      rows.forEach((row, index) => expect(row.score).toBeCloseTo(direct[index].score, 9));
    }
  });

  it('builds the same bytes twice, refuses other data and truncation, and spreads pages by seed only', () => {
    const [a, b] = [1, 2].map(() => buildCorpus(corpus, { shards: 3, seed: 's' }));
    a.files.forEach((file, index) => expect(Buffer.compare(Buffer.from(file), Buffer.from(b.files[index]))).toBe(0));
    expect(() => openShard(new Uint8Array(64), { decompress: () => {} })).toThrow('Not a search shard');
    expect(() => openShard(a.files[0].slice(0, a.files[0].length - 500), { decompress: () => {} })).toThrow('Truncated');
    expect(shardOf('12', 8, 's')).toBe(shardOf('12', 8, 's'));
    expect(new Set(many.map(doc => shardOf(doc.id, 8, 's'))).size).toBe(8);
  });

  it('takes the longest ranked prefix that fits the size limit', () => {
    const limit = buildCorpus(corpus.slice(0, 120), { shards: 2, seed: 's' }).bytes;
    const fit = largestFitting(count => corpus.slice(0, count), corpus.length, { limit, first: 20, shards: 2, seed: 's' });
    expect(largestFitting(count => corpus.slice(0, count), corpus.length, { limit: 1e9, first: 20, shards: 2, seed: 's' }).count).toBe(corpus.length);
    expect(fit.bytes).toBeLessThanOrEqual(limit);
    expect(buildCorpus(corpus.slice(0, fit.count + 1), { shards: 2, seed: 's' }).bytes).toBeGreaterThan(limit);
  });
});

describe('Wikipedia leads', () => {
  const page = (title, text, extra = '') => `<page><title>${title}</title><ns>0</ns><id>5</id>${extra}<revision><id>77</id><text xml:space="preserve">${text}</text></revision></page>`;
  it('keeps the lead prose and drops templates, tables, references, files and later sections', () => {
    const lead = plainLead("{{Infobox|a={{b|c}}}}\n[[File:X.jpg|thumb|A [[link]] here]]\n'''Tide''' is the [[sea level|rise]] of water.<ref name=\"a\">x</ref> It follows the [[Moon]].\n{| class=x\n|row\n|}\n== History ==\nOld text.");
    expect(lead).toBe('Tide is the rise of water. It follows the Moon.');
  });
  it('reads pages split anywhere, and skips redirects, disambiguation and other namespaces', async () => {
    const dump = `<mediawiki>${page('Tide', '&lt;!-- c --&gt;Tide &amp;amp; [[moon]] and [[Sea]].')}${page('Tides', '#R', '<redirect title="Tide" />')}${page('Mercury', 'May be. {{disambiguation}}')}${page('Talk', 'x').replace('<ns>0', '<ns>1')}</mediawiki>`;
    async function* chunks() { for (let at = 0; at < dump.length; at += 7) yield dump.slice(at, at + 7); }
    const read = [];
    for await (const item of pagesOf(chunks())) read.push(readPage(item));
    expect(read[0]).toMatchObject({ kind: 'article', id: '5', revision: '77', title: 'Tide', text: 'Tide & moon and Sea.' });
    expect([...read[0].links]).toEqual(['Moon', 'Sea']);
    expect(read[1]).toEqual({ kind: 'redirect', title: 'Tides', target: 'Tide' });
    expect(read.slice(2)).toEqual([null, null]);
  });
  it('ranks by linking articles, adding links to redirects and ignoring self-links', () => {
    const node = (id, title, ...links) => ({ id: String(id), title, links: new Set(links) });
    const rows = [node(1, 'A', 'A', 'B'), node(2, 'B'), node(3, 'C', 'Bee'), node(4, 'D', 'A')], counter = createLinkCounter({ bits: 8 });
    for (const row of rows) counter.add(row);
    counter.addRedirect('Bee', 'B');
    expect([counter.count('B'), counter.count('A'), counter.count('C')]).toEqual([2, 1, 0]);
    expect(rankByLinks(rows, counter).map(row => row.title)).toEqual(['B', 'A', 'C', 'D']);
    const small = createLinkCounter({ bits: 2 });
    expect(() => small.add(node(9, 'Z', 'a', 'b', 'c', 'd'))).toThrow('full');
  });
});

describe('evaluation', () => {
  it('grades matches, abstentions and everything else for review, and finds answer strings as whole words', () => {
    expect(gradeAnswer('The Moon.', ['moon'])).toBe('correct');
    expect(gradeAnswer("I don't know", ['moon'])).toBe('abstained');
    expect(gradeAnswer('the Sun', ['moon'])).toBe('review');
    expect(isCovered(['Caused by the Moon.'], ['moon'])).toBe(true);
    expect(isCovered(['Honeymoon travel'], ['moon'])).toBe(false);
  });
  it('splits without overlap or duplicates, the same way every time', () => {
    const questions = Array.from({ length: 50 }, (_, n) => ({ question: `question ${n}`, answers: ['x'] }));
    const split = splitQuestions([...questions, { question: 'Question 3?', answers: ['x'] }], { heldOut: 30, tuning: 20, seed: 's' });
    expect(new Set([...split.heldOut, ...split.tuning].map(row => row.question.toLowerCase().replace('?', ''))).size).toBe(50);
    expect(splitQuestions(questions, { heldOut: 30, tuning: 20, seed: 's' }).heldOut.length).toBe(30);
    expect(() => splitQuestions(questions, { heldOut: 40, tuning: 20, seed: 's' })).toThrow('Not enough');
  });
  it('measures paired differences', () => {
    const result = pairedDifference([...Array(100)].map((_, n) => n < 40), [...Array(100)].map((_, n) => n < 40 || n >= 90));
    expect(result).toMatchObject({ gained: 10, lost: 0, difference: 0.1 });
    expect(result.low).toBeCloseTo(0.1 - 1.959964 * Math.sqrt((0.1 - 0.01) / 100), 9);
  });
  it('passes only when every gate holds', () => {
    const rows = (correct, wrong, supported = correct) => Array.from({ length: 1000 }, (_, n) => ({ correct: n < correct, wrong: n >= 1000 - wrong, supported: n < supported }));
    const base = { none: rows(300, 400), arm: rows(370, 410), milliseconds95: 200, bytes: 149e6, requests: 0 };
    expect(judge(base).pass).toBe(true);
    for (const [gate, change] of Object.entries({ accuracy: { arm: rows(349, 400) }, wrong: { arm: rows(370, 421) }, support: { arm: rows(370, 400, 330) },
      speed: { milliseconds95: 301 }, size: { bytes: 151e6 }, privacy: { requests: 1 } })) {
      const result = judge({ ...base, ...change });
      expect(result.pass).toBe(false);
      expect(Object.entries(result.gates).filter(([, held]) => !held).map(([name]) => name)).toEqual([gate]);
    }
    expect(() => judge({ ...base, arm: rows(370, 400).slice(1) })).toThrow('exactly');
    expect(beatsBaseline(rows(300, 0), rows(301, 0))).toBe(false);
    expect(beatsBaseline(rows(300, 0), rows(340, 0))).toBe(true);
  });
});
