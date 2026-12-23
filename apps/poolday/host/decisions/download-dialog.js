/**
 * The reviewed download: the dialog that shows a model's size and this computer's fit before anything is stored, and
 * the sharing choices that apply with it. It is the conversation controller's (conversation-controller.js), moved
 * here whole: `mode` is 'local' (store it to answer here) or 'contribute' (Computers' Start sharing: answer public
 * requests). The button and explanation name what confirming does: answering requests (compute), sharing model
 * files only (storage), or neither. Storage alone never starts compute.
 */
import { hasBrowserModelOrigin, modelFamilies, modelVariants, refusedHere } from '../../ui/components/model-select.js';
import { sharingOptionChoices } from '../../ui/pool-home/choice-availability.js';
import { localFitText } from '../../ui/pool-home/conversation-model-picker.js';
import { formatByteSize } from '../../../../shared/host/byte-size.js';
import { modelDownloadKey, modelKey } from './model-state.js';
import { adapterOptionLabel, modelFamilyLabel } from './model-choices.js';

const confirmLabel = (mode, sharingValues, cached) => {
  if (mode === 'local') return cached ? 'Use on this computer' : 'Download and use';
  const compute = sharingValues.includes('compute'), files = sharingValues.includes('files');
  if (compute) return cached ? 'Start sharing' : 'Download & share';
  if (files && !compute) return cached ? 'Share model files' : 'Download and share model files';
  return cached ? 'Apply settings' : 'Download model';
};
const downloadExplanation = (mode, sharingValues, cached) => {
  if (mode === 'local') return 'Use this model for your next answer on this computer. Sharing settings apply separately to downloaded models.';
  const compute = sharingValues.includes('compute'), files = sharingValues.includes('files');
  if (compute) return cached ? 'Answer public requests while this page is open. Pause anytime.' : 'Download a model to answer public requests while this page is open. Pause anytime.';
  if (files) return cached ? 'Share this model’s files with other computers while this page is open. This computer does not answer requests. Pause anytime.'
    : 'Download this model and share its files with other computers while this page is open. This computer does not answer requests. Pause anytime.';
  return cached ? 'This computer shares nothing for this model.' : 'Download this model without sharing it. This computer does not answer requests or share files.';
};
// The session's network switches: compute (current and earlier name) and file sharing.
const computeOn = network => !!(network.computeEnabled ?? network.sharing);
const filesOn = network => !!(network.filesEnabled ?? network.files?.enabled ?? network.files?.sharing);
/** The dialog's title: the model to download or share, or what choosing one does. */
function titleOf(chosen, mode) {
  if (!chosen) return mode === 'local' ? 'Download model' : 'Start sharing';
  return mode === 'local' ? `Download ${chosen.name || chosen.id}` : chosen.name || chosen.id;
}
const reviewable = (model, mode) => !!model && !model.partition
  && (hasBrowserModelOrigin(model) || mode === 'contribute' && (model.localReady || model.localCached))
  && (mode !== 'local' || !model.adapters?.length);
const sharingOf = (compute, files) => [...(compute ? ['compute'] : []), ...(files ? ['files'] : [])];

function downloadChoices(models) {
  return modelFamilies(modelVariants(models)).map(({ base, members }) => ({
    value: base.value,
    title: base.model.name || base.model.id,
    family: modelFamilyLabel(base.model), usageTier: base.model.usageTier,
    adapterOptions: members.some(member => member.model.adapters?.length)
      ? members.map(({ value, model }) => ({ value, title: adapterOptionLabel(model) }))
      : [],
  }));
}

/**
 * `getState` reads the session's current state; `notify` re-projects; `requestFocus` moves focus; `act` runs a
 * session command and reports its error; `sheetOpen` says whether "Answer on" is open (focus returns there);
 * `disposed` says the controller has gone.
 */
export function createDownloadDialog({ session, getState, notify, requestFocus, act, sheetOpen, disposed }) {
  let download = null, downloadRequest = null, downloadReview = null, initialSharing = [];
  const reviewingCompute = () => download?.sharingValues.includes('compute') && (download.mode === 'contribute' || !initialSharing.includes('compute'));
  const view = () => {
    if (!download) return null;
    const graphics = reviewingCompute() && getState().localGraphics;
    if (!graphics) return { ...download };
    return { ...download, ready: download.ready && graphics.status === 'available',
      fit: [graphics.message, download.fit].filter(Boolean).join(' ') };
  };
  const check = async () => {
    if (!download) return;
    downloadRequest?.abort(); const request = downloadRequest = new AbortController();
    const { modelId, mode, sharingValues } = download;
    const row = getState().models?.find(item => modelKey(item) === modelId), refused = refusedHere(row);
    if (refused) {
      // Another model is the person's choice to make: the list keeps those this computer can use.
      download = { ...download, title: titleOf(row, mode), cached: false, size: refused, ready: false, retry: false, fit: '', info: null, choose: true,
        models: downloadChoices((getState().models || []).filter(item => reviewable(item, mode))),
        confirm: confirmLabel(mode, sharingValues, false), explanation: downloadExplanation(mode, sharingValues, false) };
      notify();
      return;
    }
    const model = reviewable(row, mode) ? row : undefined;
    const cached = !!model && (model.localCached === true || model.localStored === true || mode === 'contribute' && model.localReady === true);
    download = { ...download, title: titleOf(model, mode), cached, size: cached ? 'Downloaded' : 'Checking download size…',
      ready: cached && (mode === 'contribute' || !model.localLoadError), retry: false, fit: model?.localLoadError || '', info: cached ? {cached: true, downloadKey: modelDownloadKey(model)} : null,
      confirm: confirmLabel(mode, sharingValues, cached), explanation: downloadExplanation(mode, sharingValues, cached) };
    notify();
    if (cached) return;
    try {
      if (!modelId) throw new Error('No model is available to download.');
      if (!model) throw new Error('The selected model is unavailable.');
      const downloadKey = modelDownloadKey(model);
      const info = await session.getModelDownload(download.modelId, { signal: request.signal });
      if (request.signal.aborted || disposed() || !download) return;
      if (!Number.isSafeInteger(info?.sizeBytes) || info.sizeBytes <= 0) throw new Error('Download size unavailable.');
      const current = getState().models?.find(row => modelKey(row) === download.modelId);
      if (!current || modelDownloadKey(current) !== downloadKey || info.downloadKey && info.downloadKey !== downloadKey
        || info.id && info.id !== download.modelId || info.identity && info.identity !== model.identity) throw new Error('The download changed. Check its size again.');
      const size = formatByteSize(info.sizeBytes) + ' download';
      if (Number.isSafeInteger(info.downloadLimitBytes) && info.sizeBytes > info.downloadLimitBytes) {
        download = { ...download, size: formatByteSize(info.sizeBytes) + ' full download', ready: false, info: null,
          fit: 'Reploid limits browser downloads to ' + formatByteSize(info.downloadLimitBytes) + '. Choose a smaller model.' };
        notify();
        return;
      }
      download = { ...download, info: { ...info, downloadKey }, size, ready: true, fit: localFitText(model, null, { sizeBytes: info.sizeBytes }) };
      notify();
      if (model && session.getLocalModelFit) session.getLocalModelFit(model, { signal: request.signal }).then(fit => {
        if (!request.signal.aborted && !disposed() && download) { download = { ...download, fit: localFitText(model, fit, { sizeBytes: info.sizeBytes }) }; notify(); }
      }).catch(() => {});
    } catch (cause) {
      if (!request.signal.aborted && !disposed() && download) { download = { ...download, size: cause.message, retry: true }; notify(); }
    }
  };
  /** The GPU's limits are known only after its check. A model it turns out to refuse is reviewed again, so the dialog says why. */
  const checkGraphics = async () => {
    await session.checkLocalGraphics?.();
    if (!download || disposed()) return;
    const refused = refusedHere(getState().models?.find(row => modelKey(row) === download.modelId));
    if (refused && download.size !== refused) await check();
  };
  return {
    /** The dialog's record for the snapshot, or null when closed. */
    view,
    /** Opens the dialog on `modelId`. `review` keeps the "Answer on" sheet's context: `isCurrent(id)` and `onStored()`. */
    open(modelId, review = null, mode = 'local') {
      downloadReview = review;
      const state = getState();
      const models = (state.models || []).filter(model => reviewable(model, mode));
      const chosen = models.find(model => modelKey(model) === modelId) || null;
      const network = state.network || {};
      const compute = mode === 'contribute' || computeOn(network), filesShared = filesOn(network);
      const sharingValues = sharingOf(compute, filesShared);
      initialSharing = sharingOf(computeOn(network), filesShared);
      download = { open: true, mode, modelId: chosen ? modelKey(chosen) : modelId || modelKey(models[0]) || null, choose: !chosen,
        models: downloadChoices(models),
        sharing: sharingOptionChoices({ canShareCompute: !!session.setComputeContribution, canShareFiles: !!session.setCachedFileContribution, compute, files: filesShared })
          .map(option => ({ value: option.value, title: option.title, status: option.status, disabled: !!option.disabled })),
        sharingValues };
      requestFocus('download');
      void check();
      checkGraphics().catch(() => {});
    },
    check,
    close() { downloadRequest?.abort(); download = null; downloadReview = null; requestFocus(sheetOpen() ? 'sheet' : 'composer'); notify(); },
    selectModel(modelId) { if (download) { download = { ...download, modelId }; void check(); } },
    setSharing(values) {
      if (!download) return;
      download = { ...download, sharingValues: [...values], confirm: confirmLabel(download.mode, values, download.cached),
        explanation: downloadExplanation(download.mode, values, download.cached) };
      if (reviewingCompute()) void session.checkLocalGraphics?.();
      notify();
    },
    confirm() {
      if (!view()?.ready || !download.info) return;
      const { modelId, info, sharingValues, mode, cached } = download, review = downloadReview;
      const model = getState().models?.find(row => modelKey(row) === modelId);
      if (!reviewable(model, mode) || info.downloadKey !== modelDownloadKey(model) || cached && !model.localCached && (mode === 'local' || !model.localReady)) {
        void check();
        return;
      }
      const initial = initialSharing;
      downloadRequest?.abort();
      download = null; downloadReview = null; notify();
      if (review && !review.isCurrent(modelId)) return;
      const compute = sharingValues.includes('compute'), shareFiles = sharingValues.includes('files');
      const contribute = mode === 'contribute' && compute;
      void act(async () => {
        const network = getState().network || {};
        if (contribute && network.paused) throw new Error('Turn on Public network in Computers before sharing.');
        if (contribute && initial.includes('compute') && !computeOn(network)) throw new Error('Answer requests changed. Review sharing again.');
        const changeCompute = session.setComputeContribution && compute !== initial.includes('compute') && compute !== computeOn(network);
        const changeFiles = session.setCachedFileContribution && shareFiles !== initial.includes('files') && shareFiles !== filesOn(network);
        if (changeCompute && !compute) await session.setComputeContribution(false);
        if (changeFiles) await session.setCachedFileContribution(shareFiles);
        if (changeCompute && compute) await session.setComputeContribution(true);
        if (contribute) {
          await session.setSharing(true, modelId, true, { cacheOnly: cached, requireComputeEnabled: true, review: info });
        } else {
          if (review && !review.isCurrent(modelId)) return;
          if (!cached) await session.downloadLocalModel(modelId, true, info);
          if (!disposed() && review?.isCurrent(modelId)) review.onStored();
        }
      });
    },
    dispose() { downloadRequest?.abort(); }
  };
}
