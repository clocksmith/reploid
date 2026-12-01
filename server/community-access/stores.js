/**
 * @fileoverview Memory and Firestore backends for Community Access.
 */

import { createDomainStoreFactories } from '../ledger/domain-stores.js';
import { COMMUNITY_ACCESS_COLLECTIONS } from './store-contract.js';

const {
  createMemoryState: createMemoryCommunityAccessState,
  createMemoryBackend: createMemoryCommunityAccessBackend,
  createFirestoreBackend: createFirestoreCommunityAccessBackend
} = createDomainStoreFactories(COMMUNITY_ACCESS_COLLECTIONS);

export { createMemoryCommunityAccessState, createMemoryCommunityAccessBackend, createFirestoreCommunityAccessBackend };
export default { createMemoryCommunityAccessState, createMemoryCommunityAccessBackend, createFirestoreCommunityAccessBackend };
