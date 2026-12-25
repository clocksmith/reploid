import { expect, it, vi } from 'vitest';
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { createLocalGraphicsCheck, graphicsAccepts, refusalNotice } from '../../shared/host/local-graphics.js';
import { automaticSharingModel } from '../../shared/host/model-selection.js';

const inkling = { ...LOCAL_DOPPLER_MODELS.find(model => model.id === 'inkling-2-mini-text-bf16-af32'), tab: { minMemoryGiB: 16 } };
const catalog = LOCAL_DOPPLER_MODELS.map(model => model.id === inkling.id ? inkling : model);

it('refuses a large tab model on a computer with too little memory, or whose browser does not say', async () => {
  const check = memoryGiB => createLocalGraphicsCheck(() => ({ gpu: {}, memoryGiB, checkGpu: async () => ({ limits: {} }) }), vi.fn()).check();
  expect(graphicsAccepts(inkling, null)).toBe(null);
  expect(graphicsAccepts(inkling, await check(16))).toBe(true);
  for (const memoryGiB of [8, undefined]) {
    const graphics = await check(memoryGiB);
    expect(graphicsAccepts(inkling, graphics)).toBe(false);
    expect(refusalNotice(inkling, graphics)).toBe('Inkling 2 Mini needs a computer with 16 GB of memory or more. Choose another model or computer.');
  }
});

it('does not offer a large tab model for automatic file sharing', () => {
  const small = catalog.find(model => !model.tab);
  expect(automaticSharingModel(catalog, [inkling])).toBe(null);
  expect(automaticSharingModel(catalog, [inkling, small])).toBe(small);
});
