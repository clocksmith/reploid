// @vitest-environment node
import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

it('imports the proxy without listening, logging, changing environment or installing process handlers', async () => {
  const code = `
    const signals = ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'];
    const before = signals.map(name => process.listenerCount(name));
    const env = JSON.stringify(process.env);
    const proxy = await import('./server/proxy.js');
    if (JSON.stringify(before) !== JSON.stringify(signals.map(name => process.listenerCount(name)))) throw Error('process handlers changed');
    if (env !== JSON.stringify(process.env)) throw Error('environment changed');
    if (typeof proxy.createProxy !== 'function' || typeof proxy.startProxy !== 'function') throw Error('missing factory');
    console.log('inert');
  `;
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], {
    cwd: new URL('../../', import.meta.url), timeout: 8000
  });
  expect(result.stdout.trim()).toBe('inert');
  expect(result.stderr).toBe('');
});

it('listens only on the address REPLOID_HTTP_HOST names, and on every address without it', async () => {
  const code = `
    const { createProxy } = await import('./server/proxy.js');
    const runtime = await createProxy();
    await new Promise((resolve, reject) => { runtime.server.once('error', reject);
      runtime.server.listen({ port: 0, ...(runtime.host ? { host: runtime.host } : {}) }, resolve); });
    process.stdout.write('address=' + runtime.server.address().address + '\\n');
    await runtime.close();
    process.exit(0);
  `;
  const env = { ...process.env, REPLOID_SKIP_CLOUD_ACCESS_BUILD: 'true', POOL_ALLOW_UNAUTHENTICATED_LOCAL: 'true' };
  delete env.REPLOID_HTTP_HOST;
  const address = async extra => /address=(\S+)/.exec((await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], {
    cwd: new URL('../../', import.meta.url), timeout: 30000, env: { ...env, ...extra }
  })).stdout)?.[1];
  expect(await address({ REPLOID_HTTP_HOST: '127.0.0.1' })).toBe('127.0.0.1');
  expect(['::', '0.0.0.0']).toContain(await address({}));
}, 70000);
