/**
 * E2E Test: saved legacy /zero and current /x lab boot contracts
 * Verifies route, genesis, DI, tools, VFS, and service-worker readiness.
 */
import { test, expect } from "@playwright/test";
import {
  LAB_ROUTE_CASES,
  assertRouteContract,
  awakenWithoutGoal,
  bootLegacyLabInstance,
  bootRouteWithServiceWorker,
  collectBootProbe,
  readInstanceVfs,
  sanitizeInstanceId
} from "../../e2e/reploid-lab-helpers.js";

export function register() {
  test.describe("boot-contract", () => {


test.describe('Lab route boot contract', () => {
  test('fresh /x boots Zero capsule with no upgrade and exposes the upgrade selector', async ({ page }, testInfo) => {
    const instanceId = sanitizeInstanceId(`fresh-x-capsule-${testInfo.project.name}-${Date.now()}`);
    await bootRouteWithServiceWorker(page, '/x', instanceId);
    await expect(page).toHaveTitle('X');
    await expect(page.locator('.zero-capsule h1')).toHaveText('X');
    await expect(page.locator('#zero-upgrade-level')).toHaveValue('spark');
    await expect(page.locator('#zero-upgrade-level option:checked')).toHaveText('None: Zero core');
    expect(await page.evaluate(() => ({
      mode: window.getReploidMode(),
      routeMode: window.getReploidRouteMode(),
      hasLegacyContainer: !!window.REPLOID?.container
    }))).toEqual({
      mode: 'x',
      routeMode: 'x',
      hasLegacyContainer: false
    });
    const files = await readInstanceVfs(page, 'x', instanceId);
    expect(JSON.parse(files['/zero/source.json']).schema).toBe('reploid.zero.source/v1');
  });

  for (const routeCase of LAB_ROUTE_CASES) {
    const label = `saved legacy ${routeCase.route} (sentinel fixture)`;
    test(`${label} resolves expected lab contract and awakened surface`, async ({ page }, testInfo) => {
      const instanceId = sanitizeInstanceId(`boot-contract-${routeCase.label}-${testInfo.project.name}-${Date.now()}`);

      await page.addInitScript(() => {
        localStorage.setItem('REPLOID_MODE', 'reploid');
        localStorage.setItem('REPLOID_GENESIS_LEVEL', 'capsule');
      });

      await bootLegacyLabInstance(page, routeCase.mode, instanceId);
      await assertRouteContract(page, routeCase);
      await awakenWithoutGoal(page);

      const probe = await collectBootProbe(page, routeCase);

      expect(probe).toMatchObject({
        route: routeCase.route,
        bootProfile: routeCase.bootProfile,
        genesisLevel: routeCase.genesisLevel,
        uiMode: routeCase.uiMode,
        serviceWorkerReady: true,
        vfsReady: true,
        agentLoopReady: true
      });
      expect(probe.writableRoots).toEqual(expect.arrayContaining(['/shadow', '/artifacts']));

      for (const moduleName of routeCase.requiredModules) {
        expect(probe.modulesLoaded[moduleName], `${routeCase.route} module ${moduleName}`).toBe(true);
      }
      for (const moduleName of routeCase.forbiddenModules) {
        expect(probe.modulesLoaded[moduleName], `${routeCase.route} forbidden module ${moduleName}`).toBe(false);
      }
      for (const toolName of routeCase.requiredTools) {
        expect(probe.toolsLoaded, `${routeCase.route} tool ${toolName}`).toContain(toolName);
      }
      for (const toolName of routeCase.forbiddenTools) {
        expect(probe.toolsLoaded, `${routeCase.route} forbidden tool ${toolName}`).not.toContain(toolName);
      }
    });
  }
});

  });
}
