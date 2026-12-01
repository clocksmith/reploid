import { it, expect } from 'vitest';
import { createChatDrafts } from '../../apps/poolday/host/chat-drafts.js';
import { memoryStorage } from '../helpers/memory-storage.js';
const options = { key: 'drafts', maxThreads: 4, maxCharacters: 100, maxFiles: 2, maxFileBytes: 100, maxInputBytes: 100 };
it('keeps queued drafts invisible until persisted and merges concurrent thread writes', async () => {
  let release, began;
  const entered = new Promise(resolve => { began = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const writes = [], drafts = createChatDrafts({ ...options, storage: { getItem: () => '{"a":{"text":"old","files":[]}}' },
    async persist(raw) { writes.push(raw); if (writes.length === 1) { began(); await gate; } } });
  const value = { text: 'new', files: [] }, first = drafts.save('a', value); value.text = 'mutated';
  const second = drafts.save('b', { text: 'other thread', files: [] }); await entered;
  expect(drafts.get('a').text).toBe('old'); expect(drafts.get('b').text).toBe('');
  release(); await Promise.all([first, second]);
  expect(drafts.get('a').text).toBe('new'); expect(drafts.get('b').text).toBe('other thread');
  expect(Object.keys(JSON.parse(writes[1]))).toEqual(['a', 'b']); await drafts.close();
  expect(() => drafts.save('a', null)).toThrow('closed');
});
it('preserves the last saved draft and fences an unknown commit result', async () => {
  const drafts = createChatDrafts({ ...options, storage: { getItem: () => '{"a":{"text":"old","files":[]}}' },
    async persist() { throw Error('receipt lost after possible commit'); } });
  await expect(drafts.save('a', { text: 'unknown', files: [] })).rejects.toThrow('receipt lost');
  expect(drafts.get('a').text).toBe('old'); expect(() => drafts.save('b', { text: 'later', files: [] })).toThrow('unknown');
  await expect(drafts.close()).rejects.toThrow('receipt lost');
});
it('validates attachments before calling async persistence', () => {
  let writes = 0;
  const drafts = createChatDrafts({ ...options, persist() { writes++; } });
  expect(() => drafts.save('a', { text: 'ok', files: [{ name: 'large', text: 'x'.repeat(101) }] })).toThrow('allowance');
  expect(writes).toBe(0);
});
it('journals the latest draft synchronously until the async store confirms it', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; }), journal = memoryStorage();
  const drafts = createChatDrafts({ ...options, storage: { getItem: () => '{}' }, journal, async persist() { await gate; } });
  const saved = drafts.save('new', { text: 'typed then reloaded', files: [] });
  expect(JSON.parse(journal.getItem('drafts:journal')).new.text).toBe('typed then reloaded');
  release(); await saved;
  expect(journal.getItem('drafts:journal')).toBeNull();
});
it('reads back a journaled draft before the async store confirms it', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; }), journal = memoryStorage();
  const drafts = createChatDrafts({ ...options, storage: { getItem: () => '{}' }, journal, async persist() { await gate; } });
  const saved = drafts.save('new', { text: 'typed before navigating', files: [] });
  // A route change re-reads the draft at once; the journal already holds it.
  expect(drafts.get('new').text).toBe('typed before navigating');
  release(); await saved;
  expect(drafts.get('new').text).toBe('typed before navigating');
});
it('replays a journal left by an unloaded page into the store', async () => {
  const writes = [], journal = memoryStorage({ 'drafts:journal': '{"new":{"text":"unsaved","files":[]}}' });
  const drafts = createChatDrafts({ ...options, storage: { getItem: () => '{"new":{"text":"older","files":[]}}' }, journal,
    async persist(raw) { writes.push(raw); } });
  expect(drafts.get('new').text).toBe('unsaved');
  await drafts.close();
  expect(writes).toEqual(['{"new":{"text":"unsaved","files":[]}}']);
  expect(journal.getItem('drafts:journal')).toBeNull();
});
it('keeps drafts out of the journal when none is supplied', async () => {
  const journal = memoryStorage();
  const drafts = createChatDrafts({ ...options, storage: { getItem: () => '{}' }, async persist() {} });
  await drafts.save('new', { text: 'x', files: [] });
  expect(journal.values.size).toBe(0);
});
it('coalesces rapid keystrokes while a write is in flight and preserves full text in journal', async () => {
  let release;
  const writes = [], journal = memoryStorage();
  const drafts = createChatDrafts({
    ...options,
    storage: { getItem: () => '{}' },
    journal,
    persist(raw) {
      writes.push(raw);
      return writes.length === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
    }
  });
  const text = 'What is 2+2?';
  let last;
  for (let i = 1; i <= text.length; i++) {
    last = drafts.save(null, { text: text.slice(0, i), files: [] });
  }
  expect(JSON.parse(journal.getItem('drafts:journal')).new.text).toBe(text);
  expect(writes.length).toBe(1);
  release();
  await last;
  expect(writes.length).toBe(2);
  expect(JSON.parse(writes[1]).new.text).toBe(text);
  expect(drafts.get(null).text).toBe(text);
});
