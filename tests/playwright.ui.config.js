/**
 * Browser checks of the Poolday interface that need no GPU: keyboard, focus and narrow screens.
 * Chromium runs headless with the GPU disabled and without WebGPU; the pages get a scripted
 * executor or no executor at all, so nothing here loads a model or opens a device.
 *
 *   npm run test:e2e:ui
 *
 * It serves this checkout on its own port (REPLOID_UI_E2E_PORT, default 8031) so it never reuses
 * another checkout's server on the usual 8000.
 */
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const port = process.env.REPLOID_UI_E2E_PORT || '8031';
const baseURL = `http://localhost:${port}`;
const workers = process.env.REPLOID_UI_E2E_WORKERS
  ? Number(process.env.REPLOID_UI_E2E_WORKERS)
  : (process.env.CI ? 4 : 3);

export default defineConfig({
  testDir: './e2e',
  // REPLOID_UI_E2E_SPECS runs other GPU-free journeys under the same browser (comma-separated file names).
  testMatch: process.env.REPLOID_UI_E2E_SPECS
    ? process.env.REPLOID_UI_E2E_SPECS.split(',')
    : [
        'cuj-01-first-visit-and-mesh.spec.js',
        'cuj-02-ask-and-models.spec.js',
        'cuj-03-recovery-and-history.spec.js',
        'cuj-04-contribute.spec.js',
        'cuj-07-credits-and-settlement.spec.js',
        'cuj-09-durable-jobs-handoff.spec.js',
      ],
  grep: process.env.REPLOID_UI_E2E_SPECS ? undefined : /@ui/,
  outputDir: '../test-results/ui',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // No retries: on main the failures repeat, so a retry only doubles their cost.
  retries: 0,
  workers,
  reporter: [['list']],
  // The slowest passing test takes about 20 s on CI (2026-12-11); a stuck test fails at 45 s, not 2 min.
  timeout: 45000,
  expect: { timeout: 15000 },
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium-no-gpu', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--disable-gpu'] } } }],
  webServer: {
    command: 'npm start',
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    url: baseURL,
    env: { ...process.env, PORT: port, POOL_ALLOW_UNAUTHENTICATED_LOCAL: 'true', REPLOID_SKIP_CLOUD_ACCESS_BUILD: 'true' },
    reuseExistingServer: !process.env.CI,
    timeout: 60000,
  },
});
