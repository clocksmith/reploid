/**
 * @fileoverview Shared VFS write boundary policy.
 */

/** Request header that tells the service worker to fetch from the network instead of the VFS. */
export const VFS_BYPASS_HEADER = 'x-reploid-vfs-bypass';

export const WRITABLE_VFS_ROOTS = Object.freeze(['/shadow', '/artifacts', '/cycles']);
export const PROTECTED_VFS_ARTIFACT_ROOTS = Object.freeze(['/artifacts/promotions']);
export const OPFS_ARTIFACT_ROOTS = Object.freeze(['/artifacts']);
export const CREATE_TOOL_EVIDENCE_SCHEMA = 'reploid.zero.createToolEvidence.v3';

const ACTIVATION_EVIDENCE_PATH_PATTERN = /^\/artifacts\/[^/]+-evidence\.json$/;

/**
 * The key the VFS store files a path under (packages/reploid/src/artifacts/store.js):
 * trimmed, "\" read as "/", one leading "/". Checks must judge this key, not the raw
 * string, or "/artifacts/promotions\x.json" passes them and lands in /artifacts/promotions.
 */
const vfsStoreKey = (path) => `/${String(path ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '')}`;

export function isActivationEvidencePath(path) {
  return ACTIVATION_EVIDENCE_PATH_PATTERN.test(vfsStoreKey(path));
}

export function isCreateToolActivationReceipt(content) {
  if (typeof content !== 'string' || !content.includes(CREATE_TOOL_EVIDENCE_SCHEMA)) return false;
  try {
    const parsed = JSON.parse(content);
    return parsed !== null && typeof parsed === 'object' && parsed.schema === CREATE_TOOL_EVIDENCE_SCHEMA;
  } catch {
    return false;
  }
}

export function normalizeVfsPath(rawPath, label = 'path') {
  const value = String(rawPath || '').trim();
  if (!value) throw new Error(`Missing ${label} argument`);
  return vfsStoreKey(value);
}

export function isWithinRoot(path, root) {
  const normalizedRoot = root.endsWith('/') ? root.slice(0, -1) : root;
  return path === normalizedRoot || path.startsWith(`${normalizedRoot}/`);
}

export function assertNoPathTraversal(path) {
  if (String(path || '').replace(/\\/g, '/').split('/').includes('..')) {
    throw new Error('Path traversal is not allowed');
  }
}

const getWritableError = (path, operation) => {
  if (operation === 'WriteFile') {
    return `VFS path not writable by WriteFile: ${path}. Write candidates under /shadow or evidence under /artifacts. Use CreateTool for new Zero runtime tools or Promote on broader surfaces.`;
  }
  if (operation === 'EditFile') {
    return `VFS path not editable by EditFile: ${path}. Edit candidates under /shadow or evidence under /artifacts. Use CreateTool for new Zero runtime tools or Promote on broader surfaces.`;
  }
  if (operation === 'DeleteFile') {
    return `VFS path not deletable by DeleteFile: ${path}. Delete candidates under /shadow or evidence under /artifacts. Use Promote on broader surfaces.`;
  }
  if (operation === 'CopyFile') {
    return `VFS destination not writable by CopyFile: ${path}. Copy into /shadow, /artifacts, or /cycles.`;
  }
  if (operation === 'MoveFile') {
    return `VFS path not movable by MoveFile: ${path}. Move files within /shadow, /artifacts, or /cycles.`;
  }
  if (operation === 'MakeDirectory') {
    return `VFS path not writable by MakeDirectory: ${path}. Create directories under /shadow, /artifacts, or /cycles.`;
  }
  return `VFS path not writable by ${operation || 'tool'}: ${path}. Use /shadow, /artifacts, or /cycles.`;
};

/**
 * The two things Zero and X may never change in their own instance (self/intent.json):
 * the rollback point (Genesis snapshots) and the audit log. All of /.logs is held,
 * since audit, mutation, decision and timeline records share it.
 */
export const IMMUTABLE_VFS_ROOTS = Object.freeze(['/.genesis', '/.logs']);

/**
 * Source modules that enforce IMMUTABLE_VFS_ROOTS. Each is listed by its served path;
 * the /self mirror of each is covered too. No tool, CreateTool activation or Promote
 * may write them, so the instance cannot replace its own enforcement. Everything
 * else in the instance, evaluators included, stays changeable.
 */
export const BOUNDARY_SOURCE_PATHS = Object.freeze([
  '/config/vfs-policy.js',
  '/core/tool-capabilities.js',
  '/core/promotion-policy.js',
  '/core/tool-runner.js',
  '/core/create-tool.js',
  '/tools/Promote.js',
  '/infrastructure/audit-logger.js',
  '/infrastructure/genesis-snapshot.js',
  '/manifest.js',
  '/bridge.js'
]);

/** Mirror the VFS store key rules (trim, backslash to slash, repeated slashes, "." segments) so aliases still match. */
const canonicalVfsPath = (path) => {
  const segments = String(path ?? '').trim().replace(/\\/g, '/').split('/').filter((segment) => segment && segment !== '.');
  return `/${segments.join('/')}`;
};

export function isImmutableVfsPath(path) {
  const canonical = canonicalVfsPath(path);
  return IMMUTABLE_VFS_ROOTS.some((root) => isWithinRoot(canonical, root));
}

export function isBoundarySourcePath(path) {
  const canonical = canonicalVfsPath(path);
  const served = canonical.startsWith('/self/') ? canonical.slice('/self'.length) : canonical;
  return BOUNDARY_SOURCE_PATHS.includes(served);
}

/** Fail closed: any path that is missing, traverses, or names a held record or boundary module is refused. */
export function assertOutsideInstanceBoundary(path, operation = 'tool') {
  if (typeof path !== 'string' || !path.trim()) {
    throw new Error(`${operation} refused: missing path`);
  }
  assertNoPathTraversal(path);
  if (isImmutableVfsPath(path)) {
    throw new Error(`The Genesis snapshot and audit log are protected from ${operation}: ${path}`);
  }
  if (isBoundarySourcePath(path)) {
    throw new Error(`Rollback and audit boundary module is protected from ${operation}: ${path}`);
  }
}

export function assertWritableVfsPath(path, operation = 'tool') {
  assertNoPathTraversal(path);
  assertOutsideInstanceBoundary(path, operation);
  const key = vfsStoreKey(path);
  assertNoPathTraversal(key);
  if (PROTECTED_VFS_ARTIFACT_ROOTS.some((root) => isWithinRoot(key, root))) {
    throw new Error(`Promotion receipts under /artifacts/promotions are protected: ${path}`);
  }
  if (!WRITABLE_VFS_ROOTS.some((root) => isWithinRoot(key, root))) {
    throw new Error(getWritableError(path, operation));
  }
}

export function assertNotProtectedReceiptContent(path, content, operation = 'tool') {
  if (isCreateToolActivationReceipt(content)) {
    throw new Error(`CreateTool activation evidence cannot be written by ${operation}: ${path}`);
  }
}

export async function assertNotExistingActivationReceipt(VFS, path, operation = 'tool') {
  if (!isActivationEvidencePath(path) || typeof VFS?.read !== 'function') return;
  const existing = await VFS.read(path).catch(() => null);
  if (isCreateToolActivationReceipt(existing)) {
    throw new Error(`Tool activation evidence is protected from ${operation}: ${path}`);
  }
}

export function assertOpfsArtifactPath(path) {
  assertNoPathTraversal(path);
  if (!OPFS_ARTIFACT_ROOTS.some((root) => isWithinRoot(path, root))) {
    throw new Error(`OPFS path not allowed: ${path}`);
  }
}

export const FILE_TEXT_LIMIT_BYTES = 8 * 1024 * 1024;
export const FILE_BINARY_LIMIT_BYTES = 256 * 1024 * 1024;
