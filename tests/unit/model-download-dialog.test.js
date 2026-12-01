import { expect, it, vi } from 'vitest';
import { createDownloadDialog } from '../../apps/poolday/host/decisions/download-dialog.js';

const base = { id: 'base', identity: 'base-hash', name: 'Base', source: {baseUrl: '/models/'} };

function fixture(models, getModelDownload) {
  const state = {models, network: {computeEnabled: true, files: {enabled: true}}};
  const session = {getModelDownload, setSharing: vi.fn(), downloadLocalModel: vi.fn()};
  const act = vi.fn(work => work());
  const dialog = createDownloadDialog({session, getState: () => state, act, notify() {}, requestFocus() {}, sheetOpen: () => false, disposed: () => false});
  return {dialog, session, act};
}

it.each([undefined, -1, 0, 1.5, Infinity, NaN])('rejects an unavailable or invalid byte quote (%s) before confirmation', async sizeBytes => {
  const {dialog, session} = fixture([base], async () => ({id: base.id, sizeBytes}));
  dialog.open(base.id);
  await vi.waitFor(() => expect(dialog.view()).toMatchObject({retry: true, ready: false}));
  dialog.confirm();
  expect(session.downloadLocalModel).not.toHaveBeenCalled();
});

it('keeps a cached review intact when the previous model returns a late size quote', async () => {
  let answer;
  const cached = {...base, id: 'cached', identity: 'cached-hash', localCached: true};
  const read = vi.fn(() => new Promise(resolve => { answer = resolve; }));
  const {dialog, session} = fixture([base, cached], read);
  dialog.open(base.id);
  dialog.open(cached.id, null, 'contribute');
  expect(read.mock.calls[0][1].signal.aborted).toBe(true);
  answer({id: base.id, sizeBytes: 200});
  await Promise.resolve();
  expect(dialog.view()).toMatchObject({modelId: cached.id, size: 'Downloaded', ready: true, cached: true});
  dialog.confirm();
  expect(session.setSharing).toHaveBeenCalledWith(true, cached.id, true, expect.objectContaining({cacheOnly: true}));
  expect(session.downloadLocalModel).not.toHaveBeenCalled();
});

it('requires a fresh review when the selected adapter changes under the same base identity', async () => {
  const model = {...base, selectionId: 'adapted', adapters: [{id: 'Test adapter', identity: 'first'}]};
  const read = vi.fn(async () => ({id: 'adapted', sizeBytes: 200}));
  const {dialog, session} = fixture([model], read);
  dialog.open('adapted', null, 'contribute');
  await vi.waitFor(() => expect(dialog.view().ready).toBe(true));
  model.adapters = [{id: 'Test adapter', identity: 'replacement'}];
  dialog.confirm();
  expect(session.setSharing).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(dialog.view().ready).toBe(true));
  expect(read).toHaveBeenCalledTimes(2);
  dialog.confirm();
  expect(session.setSharing).toHaveBeenCalledTimes(1);
});

it('does not substitute the first catalog model when an explicit selection is unavailable', async () => {
  const read = vi.fn();
  const {dialog, session} = fixture([base], read);
  dialog.open('missing');
  expect(dialog.view()).toMatchObject({modelId: 'missing', retry: true, ready: false});
  dialog.confirm();
  expect(read).not.toHaveBeenCalled();
  expect(session.downloadLocalModel).not.toHaveBeenCalled();
});

it('applies a cached local choice without rereading its manifest or downloading it', async () => {
  const read = vi.fn(), onStored = vi.fn();
  const {dialog, session} = fixture([{...base, localCached: true}], read);
  dialog.open(base.id, {isCurrent: () => true, onStored});
  expect(dialog.view()).toMatchObject({size: 'Downloaded', ready: true});
  dialog.confirm();
  expect(onStored).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(session.downloadLocalModel).not.toHaveBeenCalled();
});
