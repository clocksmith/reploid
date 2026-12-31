/**
 * @fileoverview Verification Manager v3.0
 * Static pre-flight checks via a lazy Web Worker, not a runtime JS sandbox.
 *
 * @version 3.0.0
 * Features:
 * - Delegates to verification-worker.js for analysis
 * - Emits events for violations (verification:pattern_detected, verification:complexity_warning)
 * - Supports quick verification mode for single files
 * - Returns detailed results with warnings array
 */

import { SERVICE_WORKER_ENTRY } from '../config/service-worker.js';
import { sha256 } from './promotion-policy.js';
import { getCurrentReploidInstanceId, getSurfaceIdFromUrl } from '../../shared/instance.js';
import { isSecurityEnabled } from './security-config.js';

const VerificationManager = {
  metadata: {
    id: 'VerificationManager',
    version: '3.0.0',
    genesis: { introduced: 'spark' },
    dependencies: ['Utils', 'VFS', 'EventBus'],
    optionalDependencies: ['EventBus'],
    async: true,
    type: 'service'
  },

  factory: (deps) => {
    const { logger } = deps.Utils;
    const { VFS } = deps;
    const EventBus = deps.EventBus || null;

    const WORKER_PATH = '/core/verification-worker.js';
    const DEFAULT_TIMEOUT = 10000; // 10 seconds

    const getWorkerUrl = async (required) => {
      const surface = getSurfaceIdFromUrl();
      const lab = surface === 'x' || surface === 'zero';
      const params = new URLSearchParams({ surface });
      const instance = getCurrentReploidInstanceId();
      if (instance) params.set('instance', instance);
      const entry = lab ? `/${surface}/__verifier__/worker.js` : WORKER_PATH;
      const url = `${entry}?${params}`;
      if (required && lab) {
        const serviceWorker = globalThis.navigator?.serviceWorker;
        const controller = serviceWorker?.controller;
        if (!controller || typeof serviceWorker.getRegistration !== 'function') {
          throw new Error('Required verification needs the controlling VFS Service Worker');
        }
        const location = globalThis.location;
        const registration = await serviceWorker.getRegistration(new URL(url, location.href).href);
        const scope = new URL(registration?.scope || '', location.href);
        const script = new URL(controller.scriptURL || '', location.href);
        const expectedScript = new URL(
          SERVICE_WORKER_ENTRY,
          location.href
        );
        if (serviceWorker.controller !== controller || registration?.active !== controller
            || controller.state !== 'activated' || scope.origin !== location.origin
            || scope.pathname.replace(/\/$/, '') !== `/${surface}`
            || script.origin !== expectedScript.origin || script.pathname !== expectedScript.pathname) {
          throw new Error('Required verification needs the matching active lab VFS Service Worker');
        }
      }
      return url;
    };

    /**
     * Emit an event if EventBus is available
     */
    const emitEvent = (eventType, data) => {
      if (EventBus) {
        EventBus.emit(eventType, data);
      }
    };

    /**
     * Create a snapshot of all JS/JSON files in VFS
     */
    const createSnapshot = async (basePath = '/') => {
      const files = await VFS.list(basePath);
      const snapshot = {};

      for (const path of files) {
        if (path.endsWith('.js') || path.endsWith('.json')) {
          try {
            snapshot[path] = await VFS.read(path);
          } catch (e) {
            logger.warn(`[Verifier] Could not read ${path}: ${e.message}`);
          }
        }
      }

      return snapshot;
    };

    /**
     * Normalize changes to standard format
     */
    const normalizeChanges = (changes) => {
      if (Array.isArray(changes)) return changes;
      if (changes && typeof changes === 'object') {
        return Object.entries(changes).map(([path, content]) => ({
          operation: content === null ? 'DELETE' : 'WRITE',
          file_path: path,
          new_content: content
        }));
      }
      return [];
    };

    /**
     * Process verification result and emit events
     */
    const processResult = (result) => {
      // Emit events from worker results
      if (result.events && Array.isArray(result.events)) {
        for (const event of result.events) {
          emitEvent(event.type, event);
        }
      }

      // Log summary
      if (result.passed) {
        logger.info(`[Verifier] Passed with ${result.warnings?.length || 0} warnings`);
      } else {
        logger.warn(`[Verifier] Failed: ${result.errors?.length || 0} errors, ${result.warnings?.length || 0} warnings`);
      }

      return result;
    };

    /**
     * Verify a proposal with changes
     * @param {Array|Object} changes - Changes to verify
     * @param {Object} options - Verification options
     * @param {number} options.timeout - Timeout in ms (default 10000)
     * @param {boolean} options.quickMode - Skip full snapshot, only verify changes
     * @param {boolean} options.requireVerification - Require a Worker even when optional security is off
     * @returns {Promise<Object>} Verification result
     */
    const verifyProposal = async (changes, options = {}) => {
      // Default to quickMode=true: only verify the changed files, not entire VFS
      const { timeout = DEFAULT_TIMEOUT, quickMode = true } = options;

      if (!options.requireVerification && !isSecurityEnabled()) {
        return processResult({
          passed: true,
          reason: 'Security disabled',
          errors: [],
          warnings: [],
          skipped: true,
          events: []
        });
      }

      logger.info('[Verifier] Starting verification...');

      let snapshot;

      if (quickMode) {
        // Quick mode: only include the changed files
        snapshot = {};
        const normalized = normalizeChanges(changes);
        for (const c of normalized) {
          if (c.operation !== 'DELETE' && c.new_content) {
            snapshot[c.file_path] = c.new_content;
          }
        }
      } else {
        // Full mode: snapshot everything and overlay changes
        logger.info('[Verifier] Creating snapshot...');
        snapshot = await createSnapshot();

        const normalized = normalizeChanges(changes);
        for (const c of normalized) {
          if (c.operation === 'DELETE') {
            delete snapshot[c.file_path];
          } else {
            snapshot[c.file_path] = c.new_content;
          }
        }
      }

      const fileCount = Object.keys(snapshot).length;
      logger.info(`[Verifier] Analyzing ${fileCount} files...`);

      const fileHashes = Object.fromEntries(await Promise.all(
        Object.entries(snapshot).map(async ([path, code]) => [path, await sha256(code)])
      ));
      let workerUrl;
      try {
        workerUrl = await getWorkerUrl(options.requireVerification === true);
      } catch (error) {
        return processResult({ passed: false, reason: 'VFS delivery unavailable', errors: [error.message], warnings: [] });
      }
      return new Promise((resolve) => {
        let worker;
        try {
          worker = new Worker(workerUrl);
        } catch (error) {
          resolve(processResult({ passed: false, reason: 'Worker unavailable', errors: [error.message], warnings: [] }));
          return;
        }

        const timeoutId = setTimeout(() => {
          worker.terminate();
          const result = {
            passed: false,
            reason: 'Timeout',
            errors: ['Verification timed out'],
            warnings: [],
            events: [{ type: 'verification:timeout', timestamp: Date.now() }]
          };
          resolve(processResult(result));
        }, timeout);

        worker.onmessage = (e) => {
          clearTimeout(timeoutId);
          worker.terminate();
          const result = e.data;
          const actual = result?.verification?.fileHashes;
          const bound = result?.verification?.kind === 'static-worker'
            && actual && Object.keys(actual).length === Object.keys(fileHashes).length
            && Object.entries(fileHashes).every(([path, hash]) => actual[path] === hash);
          resolve(processResult(bound ? result : {
            passed: false, reason: 'Worker source hash mismatch', errors: ['Unbound verification result'], warnings: []
          }));
        };

        worker.onerror = (e) => {
          clearTimeout(timeoutId);
          worker.terminate();
          logger.error('[Verifier] Worker crash', e);
          const result = {
            passed: false,
            reason: 'Worker Error',
            errors: [`Worker crashed: ${e.message}`],
            warnings: [],
            events: [{ type: 'verification:worker_crash', timestamp: Date.now(), error: e.message }]
          };
          resolve(processResult(result));
        };

        try {
          worker.postMessage({ type: 'VERIFY', snapshot, options });
        } catch (error) {
          clearTimeout(timeoutId);
          worker.terminate();
          resolve(processResult({ passed: false, reason: 'Worker dispatch failed', errors: [error.message], warnings: [] }));
        }
      });
    };

    /**
     * Quick verification of a single file
     * @param {string} path - File path
     * @param {string} content - File content
     * @returns {Promise<Object>} Verification result
     */
    const verifyFile = async (path, content) => {
      return verifyProposal(
        [{ operation: 'WRITE', file_path: path, new_content: content }],
        { quickMode: true }
      );
    };

    /**
     * Verify multiple files at once
     * @param {Object} files - Map of path to content
     * @returns {Promise<Object>} Verification result
     */
    const verifyFiles = async (files) => {
      const changes = Object.entries(files).map(([path, content]) => ({
        operation: 'WRITE',
        file_path: path,
        new_content: content
      }));
      return verifyProposal(changes, { quickMode: true });
    };

    /**
     * Get capability rules for a path (mirrors worker logic)
     */
    const getCapabilitiesForPath = (path) => {
      // Tools and apps never write /.logs/: the audit log stays out of the instance's reach
      // (self/intent.json), and the tool VFS refuses it at runtime (config/vfs-policy.js).
      const rules = {
        '/tools/': { canWrite: ['/tools/', '/apps/'], canNetwork: false, canEval: false },
        '/apps/': { canWrite: ['/apps/'], canNetwork: false, canEval: false },
        '/core/': { canWrite: ['*'], canNetwork: true, canEval: true },
        '/infrastructure/': { canWrite: ['*'], canNetwork: true, canEval: true },
        '/.logs/': { canWrite: [], canNetwork: false, canEval: false }
      };

      for (const [prefix, caps] of Object.entries(rules)) {
        if (path.startsWith(prefix)) return caps;
      }

      return rules['/tools/']; // Default to restricted
    };

    return {
      verifyProposal,
      verifyFile,
      verifyFiles,
      getCapabilitiesForPath
    };
  }
};

export default VerificationManager;
