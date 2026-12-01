/**
 * @fileoverview Memory and Firestore backends for purchase reconciliation.
 */

import { createDomainStoreFactories } from '../ledger/domain-stores.js';
import { PAYMENT_COLLECTIONS } from './store-contract.js';

const {
  createMemoryState: createMemoryPaymentState,
  createMemoryBackend: createMemoryPaymentBackend,
  createFirestoreBackend: createFirestorePaymentBackend
} = createDomainStoreFactories(PAYMENT_COLLECTIONS);

export { createMemoryPaymentState, createMemoryPaymentBackend, createFirestorePaymentBackend };
export default { createMemoryPaymentState, createMemoryPaymentBackend, createFirestorePaymentBackend };
