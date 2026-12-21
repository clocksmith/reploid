/**
 * @fileoverview reploid-ledger's Worker entry: the handler alone. workerd takes each named export of a Worker's main
 * module as an entrypoint and refuses to start one whose named exports include data, and ledger-edge-worker.js also
 * exports its limits and route table for tests (tests/unit/worker-entries.test.js).
 */
export { default } from './ledger-edge-worker.js';
