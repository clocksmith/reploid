/** Browser host composes runtime construction and origin-wide storage leases. */
import { createResidentExecution } from '../../../shared/vendor/reploid/adapters/resident.js';
import { openWorkProvider } from './work-provider.js';
import answerBudget from '../../../shared/config/chat-execution-policy.json' with { type: 'json' };
import { retainModelStorage } from '../infrastructure/model-storage-lock.js';

export function createWorkResidentProvider(options) {
  return createResidentExecution({ ...options, openProvider: input => openWorkProvider({ ...input, answerBudget, retainGovernedAdapter: options.retainGovernedAdapter === true }), acquireStorage: retainModelStorage });
}
