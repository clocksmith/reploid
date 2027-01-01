/** Model-picker presentation only. Selection and execution remain with the caller. */
import { isDownloadableBaseModel, modelExecutionState, modelVariantKey, modelVariantLabel } from '../components/model-select.js';
import { allowsOpenPlaintext } from './privacy-controls.js';
import { formatByteSize } from '../../../../shared/host/byte-size.js';
import { promptDisclosure } from '../../host/decisions/prompt-disclosure.js';
import { modelKey, preparingStatus, reachableNow, storedHere } from '../../host/decisions/model-state.js';
import { availablePartitionRoute } from '../../../../shared/host/partition-release.js';

export const canDownloadModelHere = (model, state, canDownload) => canDownload && isDownloadableBaseModel(model)
  && !model.fleet && !model.localStored && !storedHere(model) && !state.localDownloadIssue;

// A recovery suggestion requires a free, connected provider for this exact variant.
// The ordinary picker also lists downloadable, busy and advertised models.
export function recoverySharedModel(state, selectedId, location, privacy) {
  if (location === 'local' || !allowsOpenPlaintext(privacy)) return null;
  return state.models?.find(model => modelKey(model) !== selectedId
    && !model.fleet && !model.partition && model.networkAvailability === 'ready'
    && reachableNow(model)) ?? null;
}

/**
 * The splits that can answer for this exact whole model now, one for each plan: a private room's, or a public room's
 * released ones. The page offers them when no computer serves the model whole; it never changes to one by itself.
 */
export function readySplitModels(state, model, location, privacy) {
  if (!model?.identity || model.partition || model.fleet || location === 'local' || !allowsOpenPlaintext(privacy)) return [];
  const privateRoom = state.network?.discoveryScope === 'private';
  const rows = (state.models || []).filter(row => row.partition && modelVariantKey(row) === modelVariantKey(model)
    && modelExecutionState(row, 'network').status === 'ready' && availablePartitionRoute(row, undefined, { privateRoom }));
  return rows.filter((row, index) => rows.findIndex(other => other.partition.planId === row.partition.planId) === index);
}

/** What the page says and offers for them: one split is a button that chooses it, several open the model picker. */
export function splitOffer(splits, model) {
  if (!splits.length) return null;
  const stages = splits.length === 1 ? splits[0].partition.route?.stages?.length ?? 2 : 0;
  return { text: `${modelVariantLabel(model)} is ready split across ${stages ? `${stages} ` : ''}computers.`,
    label: stages ? 'Use split model' : 'More models' };
}

/** Browser storage quota and GPU memory are distinct resources. The browser exposes no free VRAM counter. */
export function localFitText(model, info, { cached = false, sizeBytes = info?.sizeBytes } = {}) {
  if (!model || model.partition || model.fleet) return '';
  const size = Number.isFinite(sizeBytes) ? formatByteSize(sizeBytes) : 'size checked before download';
  const space = Number.isFinite(info?.freeBytes) ? ` · ${formatByteSize(info.freeBytes)} browser storage available` : '';
  const insufficient = !cached && Number.isFinite(info?.freeBytes) && Number.isFinite(sizeBytes) && info.freeBytes < sizeBytes;
  const fit = insufficient ? 'Remaining browser storage is smaller than a fresh download.' : model.localLoadError ? model.localLoadError : model.localReady ? 'Model is loaded on this computer.'
    : 'Fit unknown. Available GPU memory is not reported.';
  const memory = Number.isFinite(info?.gpuBytes) ? `Estimated GPU memory ${formatByteSize(info.gpuBytes)}. ` : 'Working memory estimate unavailable for this model. ';
  return `${cached ? 'Stored on this computer' : 'Download: ' + size}${space}. ${memory}${fit} Usable context depends on the workload and available memory.`;
}

const runsHere = model => modelExecutionState(model, 'local').usable;
const runsOnNetwork = model => modelExecutionState(model, 'network').usable;
const sheetSide = location => location === 'local' ? 'local' : 'network';

/**
 * Why contributors may not answer without an explicit preset change ([confidential execution](../../../../docs/confidential-execution.json)):
 *  - 'own-devices': "Only your computers" is the preset (chosen in "Who can read it", or stored on this thread);
 *  - 'guest': an invite link names the one computer that may read prompts.
 * `null` means the current preset already allows the answering computer to read the prompt.
 */
export function contributorBlock({ guest = false, activeThread = false, privacy = null, preset = null } = {}) {
  if (guest) return 'guest';
  const local = privacy?.placement === 'local-only' || privacy?.recipients?.kind === 'none';
  if (activeThread ? local : preset === 'own-devices') return 'own-devices';
  return null;
}

/** The computer a model tap implies. A model that runs only on contributors moves the sheet to Contributors,
 * and a private-pool model to its pool (it never runs on this computer), if the preset allows it; one that runs
 * only here moves it to this computer. A paired desktop stays as chosen. */
export function locationForModel(model, location, { block = null, choice = null } = {}) {
  if (!model || choice === 'desktop') return sheetSide(location);
  if (model.fleet) return block ? sheetSide(location) : 'network';
  if (sheetSide(location) === 'local' && !runsHere(model) && runsOnNetwork(model) && !block) return 'network';
  if (sheetSide(location) === 'network' && !runsOnNetwork(model) && runsHere(model)) return 'local';
  return sheetSide(location);
}

/** The model a computer tap keeps: the chosen one if it runs there, else the same variant's route that does,
 * else the most ready model that does. With nothing ready here, a downloadable model stays chosen. */
export function modelForLocation(models, model, location, { state = {}, canDownload = false } = {}) {
  const side = sheetSide(location), runs = side === 'local' ? runsHere : runsOnNetwork;
  if (!model || runs(model)) return model;
  const usable = (models || []).filter(runs);
  const rank = item => side === 'local' ? (item.localReady ? 0 : 1) : (item.networkAvailability === 'ready' ? 0 : 1);
  const same = usable.filter(item => modelVariantKey(item) === modelVariantKey(model));
  const best = [...(same.length ? same : usable)].sort((a, b) => rank(a) - rank(b))[0];
  if (best) return best;
  if (side === 'local' && !canDownloadModelHere(model, state, canDownload)) {
    return (models || []).find(item => canDownloadModelHere(item, state, canDownload)) || model;
  }
  return model;
}

const blockText = model => promptDisclosure({ site: 'outcome', blocked: true, pool: !!model?.fleet });

/**
 * What the sheet's selection means, as one sentence beside the chosen model and the one action that fixes it.
 * `action` is 'commit', 'use-contributors', 'use-device', 'use-available', 'download' or null (nothing on this sheet can fix it).
 * The primary button always says what it does; it is disabled only while nothing can.
 * While discovery runs, wait rather than treating the absence of a provider as final.
 * A verified alternative is reviewed, not silently substituted or dispatched.
 */
export function describeAnswerChoice(model, location, { state = {}, block = null, canDownload = false, choice = null,
  locked = null, sending = false, alternative = null, searching = state.discoveryPhase === 'searching' } = {}) {
  const side = sheetSide(location);
  const here = runsHere(model), there = runsOnNetwork(model);
  const downloadable = !!model && canDownloadModelHere(model, state, canDownload);
  const acquiring = model && state.acquisition?.modelId === model.id ? state.acquisition : null;
  const desktop = side !== 'local' && choice === 'desktop' && locked ? locked.label : null;
  const remote = model?.fleet ? 'your private computers' : 'contributors';
  const label = sending ? (side === 'local' ? 'Send on this computer' : `Send to ${desktop || remote}`)
    : model ? `Use ${modelVariantLabel(model) || model.id}` : 'Choose a model';
  const useRemote = model?.fleet ? 'Use private computers' : 'Use contributors';
  const ready = { issue: null, action: 'commit', label };
  const stuck = text => ({ issue: text, action: null, label: ready.label });
  const fix = (text, action, label) => ({ issue: text, action, label });
  if (!model) return stuck('No models available.');
  if (acquiring?.phase === 'downloading') return stuck(acquiring.progress?.message || 'Downloading to this computer…');
  const downloadLabel = `Download ${model.name || model.id}`;
  if (side === 'local') {
    if (here) return ready;
    if (model.localLoadError) return stuck(model.localLoadError);
    // On this computer, the runnable route for a model that is not stored is its download; the network comes only by choice.
    if (downloadable) return fix(acquiring?.phase === 'failed' ? acquiring.error : 'Download required on this computer.', 'download', downloadLabel);
    if ((there || model.fleet) && block !== 'guest') {
      return block ? fix(blockText(model), 'use-contributors', useRemote)
        : fix(`Available from ${model.fleet ? 'your private computers' : 'contributors'}. ${promptDisclosure({ site: 'outcome' })}`, 'use-contributors', useRemote);
    }
    return stuck(state.localDownloadIssue || 'Choose a model marked Ready or On this computer.');
  }
  if (block === 'guest') return there || choice === 'desktop' ? ready : stuck(promptDisclosure({ site: 'outcome', operator: locked?.label || 'the inviting computer' }));
  if (block && there) return fix(blockText(model), 'use-contributors', useRemote);
  if (there || choice === 'desktop') return ready;
  if (here) return fix('It is on this computer.', 'use-device', 'Use this computer');
  if (preparingStatus(model.networkAvailability)) return stuck('A contributor is preparing this model.');
  if (searching) return stuck('Finding computers…');
  if (!block && alternative) return fix('No contributor serves this model now.',
    'use-available', `See ${alternative.name || alternative.id} options`);
  if (downloadable) return fix(acquiring?.phase === 'failed' ? acquiring.error : 'No contributor serves this model now.', 'download', downloadLabel);
  return stuck('Choose a model marked Ready.');
}


