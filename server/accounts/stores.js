/**
 * @fileoverview Memory and Firestore backends for accounts.
 */

import { createDomainStoreFactories } from '../ledger/domain-stores.js';
import { createAccountStore } from './engine.js';
import { ACCOUNT_COLLECTIONS } from './store-contract.js';

const {
  createMemoryState: createMemoryAccountState,
  createMemoryBackend: createMemoryAccountBackend,
  createFirestoreBackend: createFirestoreAccountBackend
} = createDomainStoreFactories(ACCOUNT_COLLECTIONS);

export const createMemoryAccountStore = ({ state, hooks, ...options } = {}) => createAccountStore({
  backend: createMemoryAccountBackend({ state, hooks }), ...options
});

export const createFirestoreAccountStore = ({ firestore, collectionPrefix = '', ...options } = {}) => createAccountStore({
  backend: createFirestoreAccountBackend({ firestore, collectionPrefix }), ...options
});

export { createMemoryAccountState, createMemoryAccountBackend, createFirestoreAccountBackend };
export default {
  createMemoryAccountState,
  createMemoryAccountBackend,
  createFirestoreAccountBackend,
  createMemoryAccountStore,
  createFirestoreAccountStore
};
