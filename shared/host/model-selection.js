/** One catalog entry's keys, and the model automatic sharing offers. Pure. */
/** A catalog entry's selection: its route (`selectionId`) when it has one, else the model id. */
export const modelKey = model => model?.selectionId || model?.id;

/** A reviewed download covers one selection, its pinned base model and its ordered adapters. */
export const modelDownloadKey = model => JSON.stringify([modelKey(model), model.identity, ...(model.adapters || []).map(adapter => adapter.identity)]);

/**
 * The one model automatic sharing offers: the first catalog model, in catalog order, whose exact build is downloaded
 * here. The swarm starts it while Answer requests or Share model files is on (work-swarm.js shareCachedModels) and
 * Computers names the same model (decisions/computers.js). It is not the "Suggested" row, which starts nothing.
 * A model with `tab` settings is larger than file sharing keeps, so it is not offered.
 */
export const automaticSharingModel = (catalog, downloaded) => catalog.find(item => !item.tab && downloaded.some(row => row.id === item.id && row.identity === item.identity)) ?? null;
