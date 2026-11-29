/**
 * A shard is one self-contained file: documents in compressed blocks, then an inverted index with corpus-wide
 * statistics, so scores from different shards compare. Searching reads only bytes already loaded. Browser-safe.
 */
import { queryWords, words } from './text.js';

const MAGIC = 0x31535752, BLOCK = 64, encoder = new TextEncoder(), decoder = new TextDecoder();
const assert = (ok, message) => { if (!ok) throw new Error(message); };

function varints(values) {
  const out = [];
  for (let value of values) { while (value > 127) { out.push((value & 127) | 128); value >>>= 7; } out.push(value); }
  return Uint8Array.from(out);
}
function join(parts) {
  const size = parts.reduce((sum, part) => sum + part.byteLength, 0), out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}
const bytesOf = array => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

/** Corpus-wide statistics over every document, whatever shard it lands in. */
export function corpusStatistics(documents) {
  const frequency = new Map();
  let total = 0, count = 0;
  for (const doc of documents) {
    const tokens = words(`${doc.title} ${doc.text}`);
    total += tokens.length; count++;
    for (const token of new Set(tokens)) frequency.set(token, (frequency.get(token) || 0) + 1);
  }
  return { count, averageLength: count ? total / count : 0, frequency };
}

/** `compress(bytes)` is gzip. Documents are { id, title, text, revision }. */
export function buildShard(documents, statistics, { compress }) {
  const postings = new Map(), lengths = new Uint32Array(documents.length);
  documents.forEach((doc, index) => {
    const counts = new Map(), tokens = words(`${doc.title} ${doc.text}`);
    lengths[index] = tokens.length;
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
    for (const [token, times] of counts) { if (!postings.has(token)) postings.set(token, []); postings.get(token).push([index, times]); }
  });
  const terms = [...postings.keys()].sort((a, b) => (a < b ? -1 : 1));
  const names = terms.map(term => encoder.encode(term));
  const termOffsets = new Uint32Array(terms.length + 1), postingOffsets = new Uint32Array(terms.length + 1), frequencies = new Uint32Array(terms.length);
  const lists = terms.map((term, index) => {
    termOffsets[index + 1] = termOffsets[index] + names[index].byteLength;
    frequencies[index] = statistics.frequency.get(term);
    assert(frequencies[index] >= postings.get(term).length, 'Statistics do not cover this shard');
    let previous = 0;
    const list = varints(postings.get(term).flatMap(([doc, times]) => { const gap = doc - previous; previous = doc; return [gap, times]; }));
    postingOffsets[index + 1] = postingOffsets[index] + list.byteLength;
    return list;
  });
  const blocks = [], blockOffsets = new Uint32Array(Math.ceil(documents.length / BLOCK) + 1);
  for (let at = 0, n = 0; at < documents.length; at += BLOCK, n++) {
    const block = compress(encoder.encode(JSON.stringify(documents.slice(at, at + BLOCK).map(({ id, title, text, revision }) => [id, title, text, revision]))));
    blocks.push(block); blockOffsets[n + 1] = blockOffsets[n] + block.byteLength;
  }
  // Four-byte sections come first, so they can be viewed in place.
  const sections = { lengths: bytesOf(lengths), termOffsets: bytesOf(termOffsets), postingOffsets: bytesOf(postingOffsets), frequencies: bytesOf(frequencies),
    blockOffsets: bytesOf(blockOffsets), terms: join(names), postings: join(lists), blocks: join(blocks) };
  const layout = {};
  let offset = 0;
  for (const [name, bytes] of Object.entries(sections)) { layout[name] = [offset, bytes.byteLength]; offset += bytes.byteLength; }
  const text = JSON.stringify({ documents: documents.length, corpus: statistics.count, averageLength: statistics.averageLength, layout });
  const header = encoder.encode(text.padEnd(Math.ceil(text.length / 4) * 4));
  return join([bytesOf(Uint32Array.of(MAGIC, header.byteLength)), header, ...Object.values(sections)]);
}

/** `decompress(bytes)` is gunzip and may be asynchronous; it runs only for the results returned. */
export function openShard(input, { decompress }) {
  const buffer = input.byteOffset % 4 === 0 ? input : input.slice();
  const start = new Uint32Array(buffer.buffer, buffer.byteOffset, 2);
  assert(buffer.byteLength > 8 && start[0] === MAGIC, 'Not a search shard');
  const header = JSON.parse(decoder.decode(buffer.subarray(8, 8 + start[1]))), base = 8 + start[1];
  const part = name => { const [at, size] = header.layout[name]; assert(base + at + size <= buffer.byteLength, 'Truncated search shard'); return buffer.subarray(base + at, base + at + size); };
  const numbers = name => { const bytes = part(name); return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4); };
  const lengths = numbers('lengths'), termOffsets = numbers('termOffsets'), postingOffsets = numbers('postingOffsets'), frequencies = numbers('frequencies'), blockOffsets = numbers('blockOffsets');
  const terms = part('terms'), postings = part('postings'), blocks = part('blocks'), cache = new Map();
  const find = word => {
    let low = 0, high = frequencies.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1, term = decoder.decode(terms.subarray(termOffsets[middle], termOffsets[middle + 1]));
      if (term === word) return middle;
      if (term < word) low = middle + 1; else high = middle - 1;
    }
    return -1;
  };
  const document = async index => {
    const n = Math.floor(index / BLOCK);
    if (!cache.has(n)) cache.set(n, Promise.resolve(decompress(blocks.subarray(blockOffsets[n], blockOffsets[n + 1]))).then(bytes => JSON.parse(decoder.decode(bytes))));
    const [id, title, text, revision] = (await cache.get(n))[index % BLOCK];
    return { id, title, text, revision };
  };
  return Object.freeze({
    documents: header.documents,
    /** BM25 over title and text as one field. Returns [{ index, score }], best first. */
    score(query, { limit, k1, b }) {
      const scores = new Map();
      for (const word of queryWords(query)) {
        const term = find(word);
        if (term < 0) continue;
        const weight = Math.log(1 + (header.corpus - frequencies[term] + 0.5) / (frequencies[term] + 0.5));
        let at = postingOffsets[term], doc = 0;
        const read = () => { let value = 0, shift = 0, byte; do { byte = postings[at++]; value |= (byte & 127) << shift; shift += 7; } while (byte & 128); return value; };
        while (at < postingOffsets[term + 1]) {
          doc += read();
          const times = read();
          scores.set(doc, (scores.get(doc) || 0) + weight * times * (k1 + 1) / (times + k1 * (1 - b + b * lengths[doc] / header.averageLength)));
        }
      }
      return [...scores].map(([index, score]) => ({ index, score })).sort((x, y) => y.score - x.score || x.index - y.index).slice(0, limit);
    },
    document
  });
}

const order = (x, y) => y.score - x.score || String(x.id).localeCompare(String(y.id));

/** Arm 2. */
export async function bm25(shards, query, { limit = 5, k1 = 1.2, b = 0.75 } = {}) {
  const found = shards.flatMap(shard => shard.score(query, { limit, k1, b }).map(hit => ({ ...hit, shard }))).sort((x, y) => y.score - x.score).slice(0, limit * 2);
  const results = await Promise.all(found.map(async ({ shard, index, score }) => ({ ...await shard.document(index), score })));
  return results.sort(order).slice(0, limit);
}
