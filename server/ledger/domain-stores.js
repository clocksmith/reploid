/**
 * @fileoverview Shared factory for domain-scoped Memory and Firestore ledger backends.
 */

import { createFirestoreLedgerBackend } from './firestore-store.js';
import { createMemoryLedgerBackend, createMemoryLedgerState } from './memory-store.js';

export function createDomainStoreFactories(collections) {
  const createMemoryState = createMemoryLedgerState;
  const createMemoryBackend = ({ state, hooks } = {}) => createMemoryLedgerBackend({
    state, hooks, collections
  });
  const createFirestoreBackend = ({ firestore, collectionPrefix = '' } = {}) => createFirestoreLedgerBackend({
    firestore, collectionPrefix, collections
  });
  return { createMemoryState, createMemoryBackend, createFirestoreBackend };
}

export default { createDomainStoreFactories };
