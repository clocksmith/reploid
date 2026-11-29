#!/usr/bin/env node
/**
 * Steps 2 and 4 of docs/research/offline-wikipedia-leads-search.md, from a dump on standard input:
 *   bzcat enwiki-…-pages-articles.xml.bz2 | node scripts/research/offline-search/build-corpus.js --out DIR --seed TEXT
 * Leads go to a scratch file in DIR (about 4 GB for English Wikipedia); links are counted in fixed memory.
 * Writes shards and corpus.json with every hash. It never reads a question file.
 */
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { CONTRACT, shardOf } from './evaluation.js';
import { buildShard, corpusStatistics } from './search-index.js';
import { createLinkCounter, pagesOf, rankByLinks, readPage } from './wiki-leads.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function buildCorpus(articles, { shards, seed }) {
  const statistics = corpusStatistics(articles);
  const groups = Array.from({ length: shards }, () => []);
  for (const article of articles) groups[shardOf(article.id, shards, seed)].push(article);
  const files = groups.map(group => buildShard(group.sort((x, y) => Number(x.id) - Number(y.id)), statistics, { compress: bytes => gzipSync(bytes, { level: 9 }) }));
  return { files, bytes: files.reduce((sum, file) => sum + file.byteLength, 0) };
}

/**
 * The longest prefix of the ranking whose whole index fits: the size rule, not a hand-picked count. It grows until
 * the index is too large, then narrows, so it never builds far past the limit. `take(count)` returns that prefix.
 */
export function largestFitting(take, total, { limit = CONTRACT.bytes, first = 1000, step = 1, ...options }) {
  let best = { count: 0, files: [], bytes: 0 }, high = null;
  const fits = count => {
    const built = buildCorpus(take(count), options);
    if (built.bytes > limit) { high = count; return false; }
    best = { count, ...built };
    return true;
  };
  for (let count = Math.min(first, total); count > 0 && fits(count) && count < total; count = Math.min(total, count * 2));
  while (high !== null && high - best.count > step) fits(Math.floor((best.count + high) / 2));
  return best;
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, seed: { type: 'string' }, shards: { type: 'string', default: '8' }, limit: { type: 'string', default: String(CONTRACT.bytes) } } });
  if (!values.out || !values.seed) throw new Error('--out and --seed are required');
  mkdirSync(values.out, { recursive: true });
  const scratch = openSync(path.join(values.out, 'leads.scratch.jsonl'), 'w+');
  const counter = createLinkCounter(), rows = [], redirects = [];
  let offset = 0;
  process.stdin.setEncoding('utf8');
  for await (const page of pagesOf(process.stdin)) {
    const read = readPage(page);
    if (read?.kind === 'redirect') redirects.push([read.title, read.target]);
    if (read?.kind !== 'article') continue;
    counter.add(read);
    const { id, revision, title, text } = read, line = Buffer.from(JSON.stringify({ id, revision, title, text }));
    writeSync(scratch, line);
    rows.push({ id, title, offset, length: line.length });
    offset += line.length;
  }
  for (const [title, target] of redirects) counter.addRedirect(title, target);
  const ranked = rankByLinks(rows, counter), loaded = [];
  const take = count => {
    while (loaded.length < count) {
      const { offset: at, length } = ranked[loaded.length], bytes = Buffer.alloc(length);
      readSync(scratch, bytes, 0, length, at);
      loaded.push(JSON.parse(bytes.toString('utf8')));
    }
    return loaded.slice(0, count);
  };
  const corpus = largestFitting(take, ranked.length, { limit: Number(values.limit), shards: Number(values.shards), seed: values.seed, first: 20000, step: 100 });
  closeSync(scratch);
  const shards = corpus.files.map((file, index) => { const name = `shard-${index}.bin`; writeFileSync(path.join(values.out, name), file); return { name, bytes: file.byteLength, sha256: sha256(file) }; });
  const record = { schema: 'reploid.offline-search-corpus/v1', seed: values.seed, articlesRead: ranked.length, articles: corpus.count, bytes: corpus.bytes, limit: Number(values.limit), shards };
  writeFileSync(path.join(values.out, 'corpus.json'), `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify(record));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
