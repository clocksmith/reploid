/**
 * @fileoverview Memory and Firestore backends for the durable scheduler.
 */

import { createDomainStoreFactories } from '../ledger/domain-stores.js';
import { SCHEDULER_COLLECTIONS } from './store-contract.js';

const {
  createMemoryState: createMemorySchedulerState,
  createMemoryBackend: createMemorySchedulerBackend,
  createFirestoreBackend: createFirestoreSchedulerBackend
} = createDomainStoreFactories(SCHEDULER_COLLECTIONS);

export { createMemorySchedulerState, createMemorySchedulerBackend, createFirestoreSchedulerBackend };
export default { createMemorySchedulerState, createMemorySchedulerBackend, createFirestoreSchedulerBackend };
