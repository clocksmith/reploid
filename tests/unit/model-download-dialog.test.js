import { describe, expect, it, vi } from 'vitest';
import { createDownloadDialog } from '../../apps/poolday/host/decisions/download-dialog.js';

const base = { id: 'base', identity: 'base-hash', name: 'Base', source: {baseUrl: '/models/'} };

function fixture(models, getModelDownload, network = {computeEnabled: true, files: {enabled: true}}) {
  const state = {models, network};
  const session = {getModelDownload, setSharing: vi.fn(), downloadLocalModel: vi.fn(), setCachedFileContribution: vi.fn()};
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

it.each([true, false])('keeps saved model-file sharing %s when approving a chat download', async filesEnabled => {
  const {dialog, session} = fixture([base], async id => ({id, sizeBytes: 200}), {
    computeEnabled: true, filesEnabled, files: {enabled: !filesEnabled}
  });
  dialog.open(base.id);
  await vi.waitFor(() => expect(dialog.view().ready).toBe(true));
  expect(dialog.view().sharingValues.includes('files')).toBe(filesEnabled);
  dialog.confirm();
  await vi.waitFor(() => expect(session.downloadLocalModel).toHaveBeenCalledOnce());
  expect(session.setCachedFileContribution).not.toHaveBeenCalled();
});

describe('a model this GPU turns out to refuse', () => {
  const refusal = 'Base exceeds this computer’s GPU limit. Choose another model or computer.';
  const other = {...base, id: 'other', identity: 'other-hash', name: 'Other'};
  /** `answer()` ends the GPU check, which marks the first model as the session does. */
  function reviewing(getModelDownload, mode) {
    let answer;
    const models = [{...base}, other], {dialog, session} = fixture(models, getModelDownload, {});
    session.checkLocalGraphics = vi.fn(() => new Promise(resolve => { answer = () => { models[0].localLoadError = refusal; resolve({status: 'available'}); }; }));
    dialog.open(base.id, null, mode);
    expect(dialog.view().choose).toBe(false);
    return {dialog, session, answer: () => answer()};
  }

  it.each(['local', 'contribute'])('says why and stops a review that was ready (%s)', async mode => {
    const {dialog, session, answer} = reviewing(async id => ({id, sizeBytes: 200}), mode);
    await vi.waitFor(() => expect(dialog.view().info).toMatchObject({sizeBytes: 200}));
    answer();
    await vi.waitFor(() => expect(dialog.view()).toMatchObject({modelId: base.id, size: refusal, ready: false, retry: false, choose: true}));
    expect(dialog.view().models.map(choice => choice.title)).toEqual(['Other']);
    dialog.confirm();
    expect(session.downloadLocalModel).not.toHaveBeenCalled();
    expect(session.setSharing).not.toHaveBeenCalled();
    dialog.selectModel(other.id);
    await vi.waitFor(() => expect(dialog.view()).toMatchObject({modelId: other.id, info: {sizeBytes: 200}}));
  });

  it('ignores the size that arrives after the refusal', async () => {
    let quote;
    const {dialog, answer} = reviewing(() => new Promise(resolve => { quote = resolve; }), 'local');
    answer();
    await vi.waitFor(() => expect(dialog.view().size).toBe(refusal));
    quote({id: base.id, sizeBytes: 200});
    await Promise.resolve(); await Promise.resolve();
    expect(dialog.view()).toMatchObject({size: refusal, ready: false});
  });
});
