import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { expect, it } from 'vitest';
import { ANSWER_CHOICE_STORAGE_KEY, findAnswerChoice, readAnswerChoice, writeAnswerChoice } from '../../apps/poolday/ui/pool-home/answer-choice.js';
import { memoryStorage } from '../helpers/memory-storage.js';


it('keeps the chosen model and route, and resolves legacy destinations without a recipient locally', () => {
  const storage = memoryStorage(), model = { id: 'qwen-small', identity: 'sha256:a', name: 'Qwen small' };
  writeAnswerChoice(storage, model, 'contributors');
  expect(readAnswerChoice(storage)).toEqual({ selectionId: 'qwen-small', identity: 'sha256:a', route: 'contributors', picked: false, name: 'Qwen small' });
  writeAnswerChoice(storage, { ...model, selectionId: 'qwen-small/adapter' }, 'device', true);
  expect(readAnswerChoice(storage)).toEqual({ selectionId: 'qwen-small/adapter', identity: 'sha256:a', route: 'device', picked: true, name: 'Qwen small' });
  writeAnswerChoice(storage, model, 'desktop');
  expect(readAnswerChoice(storage).route).toBe('device');
});

it('restores the exact named audience and keeps an unreadable restriction local', () => {
  const storage = memoryStorage(), model = { id: 'model', identity: 'build' };
  const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: ['paired-machine'] } });
  writeAnswerChoice(storage, model, 'desktop', true, privacy);
  expect(readAnswerChoice(storage)).toMatchObject({ route: 'named', privacy });
  storage.setItem(ANSWER_CHOICE_STORAGE_KEY, JSON.stringify({ ...readAnswerChoice(storage), privacy: { recipients: { kind: 'open' } } }));
  expect(readAnswerChoice(storage)).toMatchObject({ route: 'device', picked: true });
});

it('reads a record as a pick only when it says so', () => {
  const record = { selectionId: 'qwen-small', identity: 'sha256:a', route: 'contributors' };
  // A record written before picks were marked names a computer, not a model the person chose.
  expect(readAnswerChoice(memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify(record) })).picked).toBe(false);
  expect(readAnswerChoice(memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ ...record, picked: 'yes' }) })).picked).toBe(false);
  expect(readAnswerChoice(memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ ...record, picked: true }) })).picked).toBe(true);
  // The label is optional: a record without one, or with a malformed one, still reads.
  expect(readAnswerChoice(memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ ...record, name: 7 }) }))).toMatchObject({ selectionId: 'qwen-small', name: null });
});

it('reads nothing from missing, malformed or unreadable storage, and writing never throws', () => {
  expect(readAnswerChoice(null)).toBeNull();
  expect(readAnswerChoice(memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: '{' }))).toBeNull();
  expect(readAnswerChoice(memoryStorage({ [ANSWER_CHOICE_STORAGE_KEY]: JSON.stringify({ selectionId: 7 }) }))).toBeNull();
  expect(readAnswerChoice({ getItem() { throw new Error('denied'); } })).toBeNull();
  expect(() => writeAnswerChoice({ setItem() { throw new Error('quota'); } }, { id: 'm', identity: null }, 'device')).not.toThrow();
});

it('finds a remembered model only under the same selection and identity', () => {
  const choice = { selectionId: 'big', identity: 'sha256:b', route: 'contributors' };
  const big = { id: 'big', identity: 'sha256:b' };
  expect(findAnswerChoice(choice, [{ id: 'small', identity: 'sha256:s' }, big])).toBe(big);
  // A different build under the same name is not the model the person chose.
  expect(findAnswerChoice(choice, [{ ...big, identity: 'sha256:c' }])).toBeNull();
  expect(findAnswerChoice({ ...choice, selectionId: 'big/adapter' }, [big, { ...big, selectionId: 'big/adapter' }]).selectionId).toBe('big/adapter');
  expect(findAnswerChoice(null, [big])).toBeNull();
});

it('carries a remembered model over to the one the catalog says replaced it', () => {
  const choice = { selectionId: 'small', identity: 'sha256:old', route: 'device', picked: true };
  const rebuilt = { id: 'small', identity: 'sha256:new', supersedes: [{ id: 'small', identity: 'sha256:old' }] };
  const renamed = { id: 'small-2', identity: 'sha256:new', supersedes: [{ id: 'small', identity: 'sha256:old' }] };
  expect(findAnswerChoice(choice, [rebuilt])).toBe(rebuilt);
  expect(findAnswerChoice(choice, [renamed])).toBe(renamed);
  // A build the catalog never listed, a split route of the replacement, and an adapter made for the earlier build stay unmatched.
  expect(findAnswerChoice({ ...choice, identity: 'sha256:other' }, [rebuilt])).toBeNull();
  expect(findAnswerChoice(choice, [{ ...rebuilt, selectionId: 'small/split' }])).toBeNull();
  expect(findAnswerChoice({ ...choice, adapterIdentities: ['sha256:adapter'] }, [rebuilt])).toBeNull();
});

it('requires the saved adapter build even if the base, selection and adapter names are unchanged', () => {
  const storage = memoryStorage();
  const original = { id: 'base', identity: 'base-digest', selectionId: 'base/helper', adapters: [{ id: 'helper', identity: 'old' }] };
  const revised = { ...original, adapters: [{ id: 'helper', identity: 'new' }] };
  writeAnswerChoice(storage, original, 'contributors', true);
  const saved = readAnswerChoice(storage);
  expect(findAnswerChoice(saved, [revised])).toBeNull();
  expect(findAnswerChoice(saved, [revised, original])).toBe(original);
});
