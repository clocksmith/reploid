/** Browser host composes runtime construction and origin-wide storage leases. */
import { createResidentExecution } from '../../packages/reploid/src/adapters/resident.js';
import { openWorkProvider } from './work-provider.js';
import { modelForTab } from '../host/tab-model.js';
import answerBudget from '../config/chat-execution-policy.json' with { type: 'json' };
import { retainModelStorage } from '../infrastructure/model-storage-lock.js';

export function createWorkResidentProvider(options) {
  return createResidentExecution({ ...options, openProvider: input => openWorkProvider({ ...input, model: modelForTab(input.model), answerBudget, retainGovernedAdapter: options.retainGovernedAdapter === true }), acquireStorage: retainModelStorage });
}
