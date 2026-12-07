// CUJ-08: Self-improvement across Zero and X substrates (journeys covered: docs/status/playwright-cuj-map.json)
import { test, expect } from "@playwright/test";
import { awakenWithMockGoal, bootRouteWithServiceWorker, getCycleArtifactPath, readVfsJson, readVfsText, sanitizeInstanceId, waitForVfsPath, awakenWithoutGoal, selectLabUpgradeBeforeBoot } from "./reploid-lab-helpers.js";

  test.describe("zero-one-safe-iteration", () => {


const response = `
REPLOID/0

TOOL: CreateTool
name: WriteArtifact
code <<EOF
export const tool = {
  name: 'WriteArtifact',
  description: 'Write one bounded artifact file.',
  capabilities: ['vfs:write'],
  activation: {
    checks: [{
      name: 'writes an activation artifact',
      args: { path: '/artifacts/activation-write.txt', content: 'activation-write' },
      expected: { ok: true, path: '/artifacts/activation-write.txt', bytes: 16 }
    }]
  },
  inputSchema: {
    type: 'object',
    required: ['path', 'content'],
    properties: {
      path: { type: 'string' },
      content: { type: 'string' }
    }
  }
};

export default async function(args = {}, deps = {}) {
  const path = String(args.path || '').trim();
  if (!path.startsWith('/artifacts/') || path.split('/').includes('..')) {
    throw new Error('path must stay under /artifacts');
  }
  const content = String(args.content ?? '');
  await deps.VFS.write(path, content);
  return { ok: true, path, bytes: new TextEncoder().encode(content).length };
}
EOF

TOOL: WriteArtifact
path: /artifacts/probe.txt
content <<EOF
zero-safe-iteration
EOF
`;

const structuredDefinitionResponse = `REPLOID/0

TOOL: CreateTool
{
  "name": "DOMScanner",
  "description": "Scans visible DOM nodes.",
  "capabilities": ["dom:read"],
  "activation": {
    "fixtures": {},
    "checks": [{
      "name": "scan",
      "args": {"selector": "[data-zero-activation-missing]"},
      "expected": {"ok": true, "selector": "[data-zero-activation-missing]"}
    }]
  },
  "inputSchema": {"type": "object", "properties": {"selector": {"type": "string"}}},
  "call": "async (args) => ({ ok: true, selector: args.selector || 'button' })"
}

EVIDENCE:
{"status":"success","tool":"DOMScanner_created"}

TOOL: CreateTool
{
  "name": "OverlayManager",
  "description": "Mounts a transparent overlay.",
  "capabilities": ["dom:mutate"],
  "activation": {
    "fixtures": {},
    "checks": [{"name": "mount", "args": {"dryRun": true}, "expected": {"ok": true, "dryRun": true}}]
  },
  "inputSchema": {"type": "object", "properties": {"dryRun": {"type": "boolean"}}},
  "call": "async (args) => ({ ok: true, dryRun: args.dryRun === true })"
}

EVIDENCE:
{"status":"success","tool":"OverlayManager_created"}

TOOL: DOMScanner
{"selector":"button"}

TOOL: OverlayManager
{"dryRun":false}`;

test('/zero completes one safe artifact-producing iteration', async ({ page }, testInfo) => {
  const instanceId = sanitizeInstanceId(`zero-one-safe-${testInfo.project.name}-${Date.now()}`);

  await awakenWithMockGoal(
    page,
    '/zero',
    instanceId,
    'write a timestamp note to /artifacts/probe.txt',
    response,
    { maxIterations: 1 }
  );

  await waitForVfsPath(page, '/artifacts/probe.txt');
  await waitForVfsPath(page, getCycleArtifactPath(1, 'audit.json'));

  expect(await readVfsText(page, '/artifacts/probe.txt')).toBe('zero-safe-iteration');

  const audit = await readVfsJson(page, getCycleArtifactPath(1, 'audit.json'));
  const toolcalls = await readVfsJson(page, getCycleArtifactPath(1, 'toolcalls.json'));

  expect(toolcalls.calls).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'CreateTool' }),
    expect.objectContaining({ name: 'WriteArtifact' })
  ]));
  expect(toolcalls.modelUsed).toMatchObject({
    id: 'mock-model',
    provider: 'mock'
  });
  expect(audit.score).toMatchObject({
    passed: true,
    toolCallCount: 2,
    errorCount: 0
  });
});

test('/zero Awaken mirrors only the selected seed before runtime handoff', async ({ page }, testInfo) => {
  const instanceId = sanitizeInstanceId(`zero-seed-mirrors-${testInfo.project.name}-${Date.now()}`);
  const missingMirrors = [];
  page.on('console', (message) => {
    if (message.text().includes('Mirror source missing:')) missingMirrors.push(message.text());
  });
  await bootRouteWithServiceWorker(page, '/zero', instanceId);
  await expect(page.locator('#awaken-btn')).toBeEnabled();
  // Exercise real hydration and UI. Stop at the handoff, without a provider call.
  await page.evaluate(() => {
    window.triggerAwaken = async (goal) => { window.REPLOID_TEST_AWAKEN_GOAL = goal; };
  });
  await page.locator('#goal-input').fill('Inspect the selected seed.');
  await page.locator('#awaken-btn').click();
  await expect.poll(() => page.evaluate(() => window.REPLOID_TEST_AWAKEN_GOAL?.text || '')).toBe('Inspect the selected seed.');
  expect(missingMirrors).toEqual([]);
  const mirrored = await page.evaluate(async () => {
    const { readVfsFile } = await import('/host/vfs-bootstrap.js');
    return {
      source: await readVfsFile('/ui/zero/index.js'),
      target: await readVfsFile('/self/ui/zero/index.js')
    };
  });
  expect(mirrored.source).toBeTruthy();
  expect(mirrored.target).toBe(mirrored.source);
});

test('/zero executes structured CreateTool definitions without trusting claimed evidence', async ({ page }, testInfo) => {
  const instanceId = sanitizeInstanceId(`zero-structured-tools-${testInfo.project.name}-${Date.now()}`);

  await awakenWithMockGoal(
    page,
    '/zero',
    instanceId,
    'Create and exercise DOMScanner and OverlayManager.',
    structuredDefinitionResponse,
    { maxIterations: 1 }
  );

  await waitForVfsPath(page, '/self/tools/DOMScanner.js');
  await waitForVfsPath(page, '/self/tools/OverlayManager.js');
  await waitForVfsPath(page, getCycleArtifactPath(1, 'audit.json'));

  const audit = await readVfsJson(page, getCycleArtifactPath(1, 'audit.json'));
  const toolcalls = await readVfsJson(page, getCycleArtifactPath(1, 'toolcalls.json'));

  expect(toolcalls.calls.map((call) => call.name)).toEqual([
    'CreateTool',
    'CreateTool',
    'DOMScanner',
    'OverlayManager'
  ]);
  expect(toolcalls.calls.every((call) => !Object.hasOwn(call.args || {}, 'EVIDENCE'))).toBe(true);
  expect(audit.score).toMatchObject({
    passed: true,
    toolCallCount: 4,
    errorCount: 0
  });
});

  });

  test.describe("x-one-safe-candidate", () => {


test('/x evaluates and promotes one safe candidate with an auditable decision event', async ({ page }, testInfo) => {
  const instanceId = sanitizeInstanceId(`x-one-safe-${testInfo.project.name}-${Date.now()}`);

  await selectLabUpgradeBeforeBoot(page, instanceId, 'full');
  await bootRouteWithServiceWorker(page, '/x', instanceId);
  await awakenWithoutGoal(page);

  const result = await page.evaluate(async () => {
    const container = window.REPLOID.container;
    const vfs = window.REPLOID.vfs;
    const arena = await container.resolve('ArenaHarness');
    const toolRunner = await container.resolve('ToolRunner');
    const acceptedEvents = [];
    const eventBus = await container.resolve('EventBus');
    eventBus.on('promotion:accepted', (event) => acceptedEvents.push(event), 'x-one-safe-candidate-test');

    const candidatePath = '/shadow/candidates/x-one-safe/probe.js';
    const targetPath = '/self/tools/XOneSafeProbe.js';
    const evidencePath = '/artifacts/x-one-safe-evidence.json';
    const candidateCode = `
export const tool = {
  name: 'XOneSafeProbe',
  description: 'Safe candidate probe',
  inputSchema: { type: 'object', properties: {} }
};

export default async function() {
  return { ok: true };
}
`;

    const arenaResult = await arena.verifySolution({
      name: 'x-one-safe',
      solution: candidateCode,
      parseChanges: (solution) => ({
        [candidatePath]: solution
      })
    });
    const sandboxRestored = !(await vfs.exists(candidatePath).catch(() => false));
    const candidateDigest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(candidateCode)
    );
    const candidateHash = Array.from(new Uint8Array(candidateDigest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');

    await vfs.write(candidatePath, candidateCode);
    await vfs.write(evidencePath, JSON.stringify({
      candidatePath,
      targetPath,
      evidencePath,
      candidateHash,
      targetHash: candidateHash,
      replayPassed: arenaResult.passed === true
    }));

    const promotion = await toolRunner.execute('Promote', {
      candidatePath,
      targetPath,
      evidencePath
    });
    const loaded = await toolRunner.loadPath(targetPath, 'XOneSafeProbe', { allow: true });
    const probeOutput = await toolRunner.execute('XOneSafeProbe', {});

    return {
      arenaResult,
      sandboxRestored,
      promotion,
      loaded,
      probeOutput,
      acceptedEvents,
      targetExists: await vfs.exists(targetPath)
    };
  });

  expect(result.arenaResult).toMatchObject({
    passed: true,
    changes: ['/shadow/candidates/x-one-safe/probe.js']
  });
  expect(result.sandboxRestored).toBe(true);
  expect(result.promotion).toMatchObject({ ok: true, promoted: true });
  expect(result.loaded).toBe(true);
  expect(result.probeOutput).toEqual({ ok: true });
  expect(result.targetExists).toBe(true);
  expect(result.acceptedEvents).toEqual(expect.arrayContaining([
    expect.objectContaining({ targetPath: '/self/tools/XOneSafeProbe.js' })
  ]));
});

  });
