/** The browser tab's Doppler adapter: each capability of the engine interface, from the Doppler files this site serves. */
import { createReploidDopplerRuntimeService } from '../infrastructure/doppler-runtime-service.js';
import { defineEngine } from '../../packages/reploid/src/engine/index.js';
import { loadDopplerPartitions, loadDopplerStorage, loadDopplerTraining, loadPinnedDopplerModule,
  openModelDirectory, readModelSizes, usesPinnedFiles } from './doppler-loader.js';

const modelDirectory = Object.freeze({ openModelDirectory, usesPinnedFiles });
const modelSizes = Object.freeze({ readModelSizes });

export const dopplerBrowserEngine = defineEngine({
  name: 'dopplerx',
  capabilities: {
    split: loadDopplerPartitions,
    memory: loadDopplerPartitions,
    pieces: loadDopplerPartitions,
    signed: loadPinnedDopplerModule,
    modelStore: loadDopplerStorage,
    modelCache: loadDopplerStorage,
    modelFiles: loadDopplerStorage,
    modelDirectory: async () => modelDirectory,
    fileReaders: loadDopplerStorage,
    modelSizes: async () => modelSizes,
    training: loadDopplerTraining
  },
  // A new service each time: one product session shares its own, and two sessions stay apart.
  wholeModel: () => createReploidDopplerRuntimeService()
});
