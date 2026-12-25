/**
 * What a browser tab changes about a catalog model, stated as `tab` in chat-models.json: the memory the computer needs,
 * and runtime settings that replace the catalog's. A Node server never reads it.
 */
import { findCatalogModel } from '../config/doppler-local-models.js';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const overlay = (base, over) => ({ ...base, ...Object.fromEntries(Object.entries(over)
  .map(([key, value]) => [key, isRecord(value) && isRecord(base?.[key]) ? overlay(base[key], value) : structuredClone(value)])) });

/** The model as this tab loads it. */
export function modelForTab(model) {
  const settings = findCatalogModel(model)?.tab?.runtimeConfig;
  return settings ? { ...model, loadOptions: { ...model.loadOptions, runtimeConfig: overlay(model.loadOptions?.runtimeConfig ?? {}, settings) } } : model;
}
