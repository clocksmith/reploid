/**
 * @fileoverview Memory and Firestore backends for contribution rewards.
 */

import { createDomainStoreFactories } from '../ledger/domain-stores.js';
import { REWARD_COLLECTIONS } from './store-contract.js';

const {
  createMemoryState: createMemoryRewardState,
  createMemoryBackend: createMemoryRewardBackend,
  createFirestoreBackend: createFirestoreRewardBackend
} = createDomainStoreFactories(REWARD_COLLECTIONS);

export { createMemoryRewardState, createMemoryRewardBackend, createFirestoreRewardBackend };
export default { createMemoryRewardState, createMemoryRewardBackend, createFirestoreRewardBackend };
