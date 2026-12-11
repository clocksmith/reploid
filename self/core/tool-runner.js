import { resolveRuntimeMode } from './runtime-mode.js';
import { getLabToolSurfaceIds, isMinimalLabMode } from '../config/lab-upgrades.js';
/**
 * @fileoverview Tool Runner
 * Execution engine for built-in and dynamic tools.
 */

import { loadVfsModule } from './vfs-module-loader.js';
import { verifiedToolSource } from './create-tool.js';
import { isProtectedBoundaryTarget, sha256, verifiedPromotedToolSource } from './promotion-policy.js';
import { isSecurityEnabled } from './security-config.js';
import { getCurrentReploidStorage as getReploidStorage } from '../../shared/instance.js';
import { getToolNamesForMode } from '../../shared/config/tool-surfaces.js';

import { filterToolDepsForTool, normalizeToolCapabilities } from './tool-capabilities.js';
export { filterToolDepsForMode, filterToolDepsForTool } from './tool-capabilities.js';

const ToolRunner = {
  metadata: {
    id: 'ToolRunner',
    version: '1.2.0',
    genesis: { introduced: 'capsule' },
    dependencies: ['Utils', 'VFS', 'ToolWriter?', 'SubstrateLoader?', 'EventBus', 'AuditLogger?', 'HITLController?', 'ArenaHarness?', 'VFSSandbox?', 'VerificationManager?', 'Shell?', 'gitTools?', 'WorkerManager?', 'EmbeddingStore?', 'SemanticMemory?', 'KnowledgeGraph?', 'GEPAOptimizer?', 'PromptMemory?', 'SchemaRegistry', 'TraceStore?', 'PersonaManager?', 'Observability?', 'GenesisSnapshot?', 'PolicyEngine?', 'SchemaValidator?', 'DopplerOptimizer?'],
    async: true,
    type: 'service'
  },

  factory: (deps) => {
    const { Utils, VFS, ToolWriter, SubstrateLoader, EventBus, AuditLogger, HITLController, ArenaHarness, VFSSandbox, VerificationManager, Shell, gitTools, EmbeddingStore, SemanticMemory, KnowledgeGraph, GEPAOptimizer, PromptMemory, SchemaRegistry, TraceStore, PersonaManager, Observability, GenesisSnapshot, PolicyEngine, SchemaValidator, DopplerOptimizer } = deps;
    const { logger, Errors, trunc } = Utils;
    // WorkerManager is mutable because of circular dependency:
    // ToolRunner -> WorkerManager? (optional) -> ToolRunner
    // WorkerManager initializes AFTER ToolRunner, so we need to update the reference later
    let _workerManager = deps.WorkerManager || null;

    const mode = resolveRuntimeMode({ mode: deps.mode });
    const getBootMode = () => mode;

    const getKernelToolNames = () => getToolNamesForMode(getBootMode(), {
      surfaceIds: getLabToolSurfaceIds(getBootMode()),
      hasToolWriter: !!ToolWriter,
      hasSubstrateLoader: !!SubstrateLoader
    });

    const getInitialToolAllowlist = () => {
      return new Set([...getKernelToolNames(), ..._runtimeAllowedTools]);
    };

    // Arena verification for self-modification (opt-in via config)
    let _arenaGatingEnabled = false;
    try {
      const saved = getReploidStorage().getItem('REPLOID_ARENA_GATING');
      _arenaGatingEnabled = saved === 'true';
    } catch (e) { /* ignore */ }

    let disposed = false;
    const _tools = new Map();
    const _dynamicTools = new Set();
    const _installedTools = new Map();
    const _hostTools = new Map();
    const _toolCapabilities = new Map();
    const _runtimeAllowedTools = new Set();
    const INTERNAL_INSTALL_AUTH = Symbol('ToolRunner.internalInstallAuth');

    const requiresInstalledToolEvidence = () => {
      const currentMode = getBootMode();
      return currentMode === 'x' || currentMode === 'zero';
    };

    const verifyInstalledToolAuthority = async (cleanPath) => {
      const currentMode = getBootMode();
      const allowPromoted = currentMode === 'x' && !isMinimalLabMode(currentMode);
      try {
        return await verifiedToolSource(VFS, cleanPath);
      } catch (activationError) {
        if (allowPromoted) {
          return verifiedPromotedToolSource(VFS, cleanPath);
        }
        throw activationError;
      }
    };

    // Schema cache for performance (#3)
    let _schemaCache = null;
    let _schemaCacheVersion = 0;
    let _toolsVersion = 0;

    const invalidateSchemaCache = () => {
      _toolsVersion++;
      _schemaCache = null;
    };

    // All tools are now dynamic (loaded from /tools/)
    // No hardcoded built-ins - full RSI capability

    const assertActive = () => {
      if (disposed) throw new Errors.ToolError('ToolRunner is disposed');
    };

    const allowTool = (name) => {
      assertActive();
      const cleanName = String(name || '').trim();
      if (!cleanName) return false;
      _runtimeAllowedTools.add(cleanName);
      return true;
    };

    const unloadTool = (name) => {
      assertActive();
      const cleanName = String(name || '').trim();
      if (!cleanName) return false;
      const existed = _tools.delete(cleanName);
      _toolCapabilities.delete(cleanName);
      _dynamicTools.delete(cleanName);
      _installedTools.delete(cleanName);
      _hostTools.delete(cleanName);
      _runtimeAllowedTools.delete(cleanName);
      SchemaRegistry.unregisterToolSchema(cleanName);
      if (existed) invalidateSchemaCache();
      return existed;
    };

    const registerHostTool = (definition) => {
      assertActive();
      if (!definition || typeof definition.name !== 'string' || !definition.name.trim()
        || typeof definition.authorize !== 'function' || typeof definition.execute !== 'function') {
        throw new Errors.ToolError('Host tool definition requires name, authorize, and execute');
      }
      const toolName = definition.name.trim();
      if (SchemaRegistry?.registerToolSchema) {
        SchemaRegistry.registerToolSchema(toolName, {
          description: definition.description || '',
          parameters: definition.parameters || { type: 'object', properties: {} }
        }, { builtin: true, readOnly: true });
      }
      _runtimeAllowedTools.add(toolName);
      _hostTools.set(toolName, definition);
      _tools.set(toolName, async (args, _deps, control = {}) => {
        const raw = await definition.execute(args, { signal: control.signal });
        return typeof definition.render === 'function' ? definition.render(raw) : raw;
      });
      invalidateSchemaCache();
      return true;
    };

    const authorizeHostTool = async (request) => {
      const toolName = String(request?.name || '').trim();
      const definition = _hostTools.get(toolName);
      if (!definition) return null;
      return (await definition.authorize(request?.args || {}, request)) === true;
    };

    // Disposal is terminal for this instance, including retained tool handles.
    // Saved source stays intact so an explicit retry can create a fresh runner.
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      const names = [..._tools.keys()];
      _tools.clear();
      _toolCapabilities.clear();
      _dynamicTools.clear();
      _installedTools.clear();
      _hostTools.clear();
      _runtimeAllowedTools.clear();
      _workerManager = null;
      invalidateSchemaCache();
      for (const name of names) {
        try { SchemaRegistry.unregisterToolSchema(name); }
        catch (error) { logger.warn(`[ToolRunner] Schema cleanup failed: ${name}`, error); }
      }
    };

    const normalizeLoadPath = (rawPath) => {
      const value = String(rawPath || '').trim();
      if (!value) throw new Errors.ToolError('Missing tool module path');
      const path = value.startsWith('/') ? value : `/${value}`;
      if (path.split('/').includes('..')) {
        throw new Errors.ToolError('Path traversal is not allowed');
      }
      return path;
    };

    const assertInstallToolPath = (path) => {
      if (!path.startsWith('/self/tools/') || !path.endsWith('.js')) {
        throw new Errors.ToolError(`ToolRunner.loadPath only supports installed /self/tools/*.js modules: ${path}`);
      }
    };

    // A smaller source graph must not silently remove an instance's configured gates.
    const assertConfiguredGates = () => {
      assertActive();
      const mode = getBootMode();
      if (mode !== 'x' && mode !== 'zero') return;
      if (isSecurityEnabled() && typeof PolicyEngine?.check !== 'function') {
        throw new Errors.ToolError('Configured security requires PolicyEngine. Restore the gate before loading or executing tools.');
      }
      if (HITLController) return;
      const configs = new Set([
        getReploidStorage().getItem('REPLOID_HITL_CONFIG'),
        globalThis.localStorage?.getItem('REPLOID_HITL_CONFIG')
      ]);
      for (const saved of configs) {
        if (!saved) continue;
        let config;
        try { config = JSON.parse(saved); } catch {
          throw new Errors.ToolError('Invalid saved approval configuration. Restore the approval gate before loading or executing tools.');
        }
        const modes = [config?.approvalMode, ...Object.values(config?.moduleOverrides || {})];
        if (modes.some(value => value && value !== 'autonomous' && value !== 'inherit')) {
          throw new Errors.ToolError('Configured approvals require HITLController. Restore the gate before loading or executing tools.');
        }
      }
    };

    const loadToolModule = async (path, forcedName = null, options = {}) => {
      assertConfiguredGates();
      try {
        const contents = await VFS.read(path);
        assertActive();
        if (typeof contents === 'string' && contents.includes('ToolRunner.run')) {
          throw new Errors.ToolError(`Tool uses ToolRunner.run (unsupported): ${path}`);
        }
        const mod = await loadVfsModule({
          VFS,
          logger,
          VerificationManager,
          path,
          code: contents,
          expectedSha256: options.expectedSha256
        });
        assertActive();
        const handler = typeof mod.default === 'function'
          ? mod.default
          : typeof mod.tool?.call === 'function'
            ? mod.tool.call
            : null;

        if (!handler) {
          logger.warn(`[ToolRunner] ${path} missing default export`);
          return false;
        }

        const name = forcedName || path.split('/').pop().replace('.js', '');
        const capabilities = normalizeToolCapabilities(
          mod.tool?.zeroCapabilities || mod.tool?.capabilities || []
        );
        const isInstalledTool = options.installed === true || path.startsWith('/self/tools/');
        let sourceHash = options.expectedSha256 || null;
        if (isInstalledTool && !sourceHash && typeof contents === 'string' && globalThis.crypto?.subtle) {
          sourceHash = await sha256(contents);
          assertActive();
        }
        _tools.set(name, handler);
        _toolCapabilities.set(name, capabilities);
        _dynamicTools.add(name);
        if (isInstalledTool) {
          _installedTools.set(name, { path, hash: sourceHash });
        } else {
          _installedTools.delete(name);
        }
        invalidateSchemaCache(); // Invalidate cache when tools change

        // Capture schema from dynamic tool if available
        if (mod.tool?.inputSchema || mod.tool?.description) {
          SchemaRegistry.registerToolSchema(name, {
            description: mod.tool.description || `Dynamic tool: ${name}`,
            parameters: mod.tool.inputSchema || { type: 'object', properties: {} }
          });
        }

        logger.info(`[ToolRunner] Loaded dynamic tool: ${name}`);
        return true;
      } catch (e) {
        logger.error(`[ToolRunner] Failed to load ${path}`, e);
        if (options.throwOnError || disposed) {
          throw e;
        }
        return false;
      }
    };

    const loadToolPath = async (path, forcedName = null, options = {}) => {
      assertConfiguredGates();
      const cleanPath = normalizeLoadPath(path);
      assertInstallToolPath(cleanPath);
      const name = forcedName || cleanPath.split('/').pop()?.replace('.js', '');
      let expectedSha256 = options.expectedSha256;
      if (requiresInstalledToolEvidence() && options[INTERNAL_INSTALL_AUTH] !== true) {
        const verified = await verifyInstalledToolAuthority(cleanPath);
        assertActive();
        expectedSha256 = verified.hash;
      }
      const loaded = await loadToolModule(cleanPath, forcedName, {
        throwOnError: true,
        expectedSha256,
        installed: true
      });
      if (loaded && options.allow && name) {
        allowTool(name);
      }
      return loaded;
    };

    const unloadDynamicTools = () => {
      for (const name of _dynamicTools) {
        _tools.delete(name);
        _toolCapabilities.delete(name);
        _installedTools.delete(name);
        SchemaRegistry.unregisterToolSchema(name);
      }
      _dynamicTools.clear();
    };

    // --- Dynamic Tool Loading ---

    const loadDynamicTools = async () => {
      assertConfiguredGates();
      unloadDynamicTools();
      const allowlist = getInitialToolAllowlist();

      const scanRoots = ['/tools/', '/self/tools/'];
      for (const root of scanRoots) {
        let files = [];
        try {
          files = await VFS.list(root);
          assertActive();
        } catch (err) {
          if (disposed) throw err;
          if (root === '/tools/') {
            logger.warn('[ToolRunner] Failed to list /tools directory', err);
          }
          continue;
        }

        for (const file of files) {
          if (!String(file || '').startsWith(root)) continue;
          if (!file.endsWith('.js')) continue;
          // Skip test files
          if (file.includes('.test.') || file.includes('.spec.') || file.includes('.integration.')) continue;
          const toolName = file.split('/').pop().replace('.js', '');
          if (root === '/tools/' && allowlist && !allowlist.has(toolName)) continue;
          if (isMinimalLabMode(getBootMode()) && toolName === 'Promote') continue;
          if (root === '/self/tools/') {
            let expectedSha256;
            if (requiresInstalledToolEvidence()) {
              try {
                const verified = await verifyInstalledToolAuthority(file);
                assertActive();
                expectedSha256 = verified.hash;
              } catch (err) {
                if (disposed) throw err;
                logger.warn(`[ToolRunner] Rejected unverified installed tool ${file}: ${err.message}`);
                EventBus?.emit?.('tool:restore_rejected', { path: file, error: err.message });
                continue;
              }
            }
            const loaded = await loadToolModule(file, null, { expectedSha256, installed: true });
            if (loaded) {
              allowTool(toolName);
            }
            continue;
          }
          await loadToolModule(file);
        }
      }
      assertActive();
      return true;
    };

    const ensureToolLoaded = async (name) => {
      if (_tools.has(name)) return true;
      const path = `/tools/${name}.js`;
      const allowlist = getInitialToolAllowlist();
      if (allowlist && !allowlist.has(name)) {
        if (await VFS.exists(path).catch(() => false)) {
          throw new Errors.ToolError(`Tool not available in ${getBootMode()} surface: ${name}`);
        }
        return false;
      }
      if (await VFS.exists(path)) {
        return await loadToolModule(path, name);
      }
      return false;
    };

    const loadToolByName = async (name, options = {}) => {
      assertActive();
      const cleanName = String(name || '').trim();
      if (!cleanName) return false;
      if (options.allow) {
        allowTool(cleanName);
      }
      const path = `/tools/${cleanName}.js`;
      if (!(await VFS.exists(path))) return false;
      return loadToolModule(path, cleanName);
    };

    // --- Public API ---

    /**
     * Execute a tool with optional permission filtering (for workers)
     * @param {string} name - Tool name
     * @param {Object} args - Tool arguments
     * @param {Object} [options] - Execution options
     * @param {string[]|'*'} [options.allowedTools] - Allowed tools filter ('*' = all)
     * @param {string} [options.workerId] - Worker ID for audit logging
     */
    const execute = async (name, args = {}, options = {}) => {
      assertConfiguredGates();
      const { allowedTools, workerId } = options;
      const trace = options.trace || null;
      const traceSessionId = trace?.sessionId;
      const skipTrace = trace?.skipRunner;

      // Permission check for worker execution
      if (allowedTools && allowedTools !== '*') {
        if (!allowedTools.includes(name)) {
          const error = new Errors.ToolError(`Tool '${name}' not permitted for this worker type`);
          if (AuditLogger) {
            await AuditLogger.logEvent('TOOL_PERMISSION_DENIED', {
              tool: name,
              workerId,
              allowedTools
            }, 'WARN');
          }
          throw error;
        }
      }

      // Policy Engine pre-execution check
      if (PolicyEngine && isSecurityEnabled()) {
        const policyResult = await PolicyEngine.check(name, args, { workerId });
        if (!policyResult.allowed) {
          const violationMsg = policyResult.violations.length > 0
            ? policyResult.violations[0].message
            : 'Blocked by policy';
          const error = new Errors.ToolError(`Policy violation: ${violationMsg}`);
          error.policyViolation = true;
          error.violations = policyResult.violations;

          if (AuditLogger) {
            await AuditLogger.logEvent('TOOL_POLICY_BLOCKED', {
              tool: name,
              args: _sanitizeArgs(args),
              violations: policyResult.violations,
              workerId
            }, 'WARN');
          }

          throw error;
        }

        // Log warnings in warn mode
        if (policyResult.warnings && policyResult.warnings.length > 0) {
          logger.warn(`[ToolRunner] Policy warnings for ${name}:`, policyResult.warnings);
          if (AuditLogger) {
            await AuditLogger.logEvent('TOOL_POLICY_WARNING', {
              tool: name,
              args: _sanitizeArgs(args),
              warnings: policyResult.warnings,
              workerId
            }, 'WARN');
          }
        }
      }

      if (!_tools.has(name)) {
        const loaded = await ensureToolLoaded(name);
        if (!loaded) {
          throw new Errors.ToolError(`Tool not found: ${name}`);
        }
      }

      const toolFn = _tools.get(name);
      if (!toolFn) {
        throw new Errors.ToolError(`Tool not found: ${name}`);
      }

      // HITL approval check for critical tools
      if (_requiresApproval(name)) {
        logger.info(`[ToolRunner] Requesting HITL approval for ${name}`);
        const approved = await _requestApproval(name, args);
        if (!approved) {
          if (AuditLogger) {
            await AuditLogger.logEvent('TOOL_REJECTED', {
              tool: name,
              args: _sanitizeArgs(args),
              reason: 'User rejected via HITL'
            }, 'WARN');
          }
          return { error: 'Operation rejected by user', rejected: true };
        }
      }

      logger.info(`[ToolRunner] Executing ${name}`);
      const startTime = Date.now();

      try {
        const installedRecord = _installedTools.get(name) || null;
        if (installedRecord && requiresInstalledToolEvidence()) {
          const currentCode = await VFS.read(installedRecord.path);
          assertActive();
          const currentHash = await sha256(currentCode);
          assertActive();
          if (!installedRecord.hash || currentHash !== installedRecord.hash) {
            unloadTool(name);
            throw new Errors.ToolError(`Installed tool source changed: ${name}`);
          }
        }

        // Get TransformersClient from global (pre-resolved in entry/start-app.js)
        const TransformersClient = globalThis.window?.REPLOID?.transformersClient || null;

        const capabilities = _toolCapabilities.get(name);
        const scopedLoadPath = name === 'CreateTool'
          ? (targetPath, forcedName = null, opts = {}) => loadToolPath(targetPath, forcedName, {
              ...opts,
              [INTERNAL_INSTALL_AUTH]: true
            })
          : installedRecord && normalizeToolCapabilities(capabilities).has('self:write')
            ? async (targetPath, forcedName = null, opts = {}) => {
                const cleanTarget = normalizeLoadPath(targetPath);
                assertInstallToolPath(cleanTarget);
                if (isProtectedBoundaryTarget(cleanTarget)) {
                  throw new Errors.ToolError(`Rollback and audit boundary module is protected: ${cleanTarget}`);
                }
                const code = await VFS.read(cleanTarget);
                assertActive();
                const expectedSha256 = await sha256(code);
                assertActive();
                return loadToolPath(cleanTarget, forcedName, {
                  ...opts,
                  expectedSha256,
                  [INTERNAL_INSTALL_AUTH]: true
                });
              }
            : (targetPath, forcedName = null, opts = {}) => loadToolPath(targetPath, forcedName, opts);

        // Inject comprehensive deps for full RSI capability
        // All available modules are passed - tools can check availability via !!deps.ModuleName
        const toolDeps = filterToolDepsForTool({
          Utils,
          VFS,
          Shell,
          gitTools,
          EventBus,
          AuditLogger,
          HITLController,
          ToolWriter,
          SubstrateLoader,
          VFSSandbox,
          VerificationManager,
          WorkerManager: _workerManager, // Use mutable reference (updated after init)
          TransformersClient,
          EmbeddingStore,
          SemanticMemory,
          KnowledgeGraph,
          PersonaManager,
          GEPAOptimizer,
          PromptMemory,
          ArenaHarness,
          TraceStore,
          Observability,
          GenesisSnapshot,
          PolicyEngine,
          SchemaValidator,
          SchemaRegistry,
          DopplerOptimizer,
          ToolRunner: {
            list: () => Array.from(_tools.keys()),
            execute,
            has: (n) => _tools.has(n),
            refresh: loadDynamicTools,
            allow: allowTool,
            load: loadToolByName,
            loadPath: scopedLoadPath,
            unload: unloadTool
          }
        }, getBootMode(), name, { capabilities, installed: !!installedRecord });
        assertActive();
        let result = _hostTools.has(name)
          ? await toolFn(args, toolDeps, { signal: options.signal })
          : await toolFn(args, toolDeps);

        // Validate tool output if SchemaValidator is available and enabled
        if (SchemaValidator && SchemaValidator.isValidationEnabled()) {
          try {
            result = SchemaValidator.validateToolOutput(name, result);
          } catch (validationErr) {
            // In strict mode, validation errors are thrown
            logger.warn(`[ToolRunner] Output validation failed for ${name}: ${validationErr.message}`);
            if (AuditLogger) {
              await AuditLogger.logEvent('TOOL_OUTPUT_VALIDATION_FAILED', {
                tool: name,
                error: validationErr.message,
                issues: validationErr.issues
              }, 'WARN');
            }
            throw validationErr;
          }
        }

        if (TraceStore && traceSessionId && !skipTrace) {
          let resultPreview = '';
          if (typeof result === 'string') {
            resultPreview = trunc(result, 2000);
          } else {
            try {
              resultPreview = trunc(JSON.stringify(result), 2000);
            } catch {
              resultPreview = '[Unserializable result]';
            }
          }
          await TraceStore.record(traceSessionId, 'tool:execute', {
            tool: name,
            args: _sanitizeArgs(args),
            durationMs: Date.now() - startTime,
            success: true,
            workerId,
            resultPreview
          }, { tags: ['tool'] });
        }

        // Audit log successful execution (uses AuditLogger.logToolExec for enhanced sanitization)
        if (AuditLogger) {
          await AuditLogger.logToolExec({
            tool: name,
            args,
            durationMs: Date.now() - startTime,
            success: true,
            workerId
          });
        }

        return result;
      } catch (err) {
        logger.error(`[ToolRunner] Error in ${name}`, err);

        // Audit log failed execution (uses AuditLogger.logToolExec for enhanced sanitization)
        if (AuditLogger) {
          await AuditLogger.logToolExec({
            tool: name,
            args,
            durationMs: Date.now() - startTime,
            success: false,
            error: err.message,
            workerId
          });
        }

        if (TraceStore && traceSessionId && !skipTrace) {
          await TraceStore.record(traceSessionId, 'tool:execute', {
            tool: name,
            args: _sanitizeArgs(args),
            durationMs: Date.now() - startTime,
            success: false,
            workerId,
            error: err.message
          }, { tags: ['tool', 'error'] });
        }

        const errorWithContext = new Errors.ToolError(err.message, { tool: name, args });
        errorWithContext.stack = err.stack; // Preserve original stack trace
        throw errorWithContext;
      }
    };

    // Sanitize args for logging (truncate large content)
    const _sanitizeArgs = (args) => {
      const sanitized = {};
      for (const [key, value] of Object.entries(args)) {
        if (typeof value === 'string' && value.length > 200) {
          sanitized[key] = value.substring(0, 200) + `... (${value.length} chars)`;
        } else {
          sanitized[key] = value;
        }
      }
      return sanitized;
    };

    // Critical tools that require HITL approval
    const CRITICAL_TOOLS = ['WriteFile', 'DeleteFile', 'CreateTool', 'EditFile', 'CopyFile', 'MoveFile', 'MakeDirectory', 'LoadModule', 'Promote'];

    // The controller only queues requests from modules registered for the capability; an
    // unregistered module is auto-approved even in HITL mode. Register so critical tool calls
    // are actually held for a human in HITL mode (EVERY_N keeps its own step counter).
    const TOOL_APPROVAL = HITLController?.CAPABILITIES?.APPROVE_TOOL_EXECUTION || 'approve_tool_execution';
    if (HITLController?.registerModule) {
      HITLController.registerModule('ToolRunner', [TOOL_APPROVAL],
        'Tool Runner - critical tool calls (writes, deletes, tool creation, module loading, promotion)');
    }

    /**
     * Check if tool requires HITL approval
     * @param {string} toolName - Tool name
     * @returns {boolean}
     */
    const _requiresApproval = (toolName) => {
      if (!isSecurityEnabled()) return false;
      if (!HITLController) return false;
      const state = HITLController.getState();
      const mode = state?.config?.approvalMode || 'autonomous';
      if (mode === 'autonomous') return false;
      return CRITICAL_TOOLS.includes(toolName);
    };

    /**
     * Request HITL approval for a tool execution
     * @param {string} toolName - Tool name
     * @param {Object} args - Tool arguments
     * @returns {Promise<boolean>} - True if approved
     */
    const _requestApproval = async (toolName, args) => {
      if (!HITLController) return true;

      return new Promise((resolve) => {
        const approvalId = `tool_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        HITLController.requestApproval({
          id: approvalId,
          moduleId: 'ToolRunner',
          capability: TOOL_APPROVAL,
          action: toolName,
          data: { tool: toolName, args: _sanitizeArgs(args) },
          onApprove: () => resolve(true),
          onReject: (reason) => {
            logger.info(`[ToolRunner] Tool ${toolName} rejected: ${reason}`);
            resolve(false);
          },
          timeout: 300000 // 5 minute timeout
        });
      });
    };

    // Arena gating control
    const setArenaGating = (enabled) => {
      assertActive();
      _arenaGatingEnabled = !!enabled;
      try {
        getReploidStorage().setItem('REPLOID_ARENA_GATING', String(_arenaGatingEnabled));
      } catch (e) { /* ignore */ }
      logger.info(`[ToolRunner] Arena gating ${_arenaGatingEnabled ? 'enabled' : 'disabled'}`);
      if (EventBus) {
        EventBus.emit('toolrunner:arena_gating', { enabled: _arenaGatingEnabled });
      }
    };

    const isArenaGatingEnabled = () => _arenaGatingEnabled && isSecurityEnabled();

    /**
     * Get tool schemas for native tool calling (OpenAI format)
     * Uses caching for performance - invalidated when tools change
     * @returns {Array<{type: string, function: {name: string, description: string, parameters: object}}>}
     */
    const getToolSchemas = () => {
      // Return cached if valid
      if (_schemaCache && _schemaCacheVersion === _toolsVersion) {
        return _schemaCache;
      }

      const schemas = [];

      for (const [name] of _tools) {
        // Check dynamic schema first, then built-in
        const schema = SchemaRegistry.getToolSchema(name);
        if (schema) {
          schemas.push({
            type: 'function',
            function: {
              name,
              description: schema.description,
              parameters: schema.parameters
            }
          });
        }
      }

      // Cache the result
      _schemaCache = schemas;
      _schemaCacheVersion = _toolsVersion;
      logger.debug(`[ToolRunner] Schema cache built: ${schemas.length} tools`);

      return schemas;
    };

    /**
     * Get filtered list of tools based on allowed tools
     * @param {string[]|'*'} allowedTools - Allowed tools ('*' = all)
     * @returns {string[]} - List of tool names
     */
    const listFiltered = (allowedTools) => {
      const allTools = Array.from(_tools.keys());
      if (allowedTools === '*') return allTools;
      return allTools.filter(name => allowedTools.includes(name));
    };

    /**
     * Get filtered tool schemas for worker (OpenAI format)
     * @param {string[]|'*'} allowedTools - Allowed tools ('*' = all)
     * @returns {Array} - Filtered schemas
     */
    const getToolSchemasFiltered = (allowedTools) => {
      const schemas = getToolSchemas();
      if (allowedTools === '*') return schemas;
      return schemas.filter(s => allowedTools.includes(s.function.name));
    };

    // -------------------------------------------------------------------------
    // Output Validation Control (via SchemaValidator)
    // -------------------------------------------------------------------------

    /**
     * Enable or disable output validation for tool results
     * @param {boolean} enabled - Whether to enable validation
     */
    const setOutputValidation = (enabled) => {
      assertActive();
      if (SchemaValidator) {
        SchemaValidator.setValidationEnabled(enabled);
        logger.info(`[ToolRunner] Output validation ${enabled ? 'enabled' : 'disabled'}`);
      } else {
        logger.warn('[ToolRunner] SchemaValidator not available, cannot enable output validation');
      }
    };

    /**
     * Enable or disable strict mode (throws on validation failure)
     * @param {boolean} strict - Whether to enable strict mode
     */
    const setStrictValidation = (strict) => {
      assertActive();
      if (SchemaValidator) {
        SchemaValidator.setStrictMode(strict);
        logger.info(`[ToolRunner] Strict validation ${strict ? 'enabled' : 'disabled'}`);
      }
    };

    /**
     * Check if output validation is enabled
     * @returns {boolean}
     */
    const isOutputValidationEnabled = () => {
      return SchemaValidator?.isValidationEnabled() || false;
    };

    return {
      init: loadDynamicTools,
      dispose,
      execute,
      refresh: loadDynamicTools,
      allow: allowTool,
      registerHostTool,
      authorizeHostTool,
      load: loadToolByName,
      loadPath: loadToolPath,
      unload: unloadTool,
      list: () => Array.from(_tools.keys()),
      listFiltered,
      has: (name) => _tools.has(name),
      setArenaGating,
      isArenaGatingEnabled,
      getToolSchemas,
      getToolSchemasFiltered,
      // Output validation control
      setOutputValidation,
      setStrictValidation,
      isOutputValidationEnabled,
      // Setter for late-bound WorkerManager (circular dependency workaround)
      setWorkerManager: (wm) => {
        assertActive();
        _workerManager = wm;
        logger.debug('[ToolRunner] WorkerManager reference updated');
      }
    };
  }
};

export default ToolRunner;
