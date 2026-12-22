/**
 * Prints, as one JSON line, the physical GPUs of this computer by backend: `[{ backend, adapters }]`. It runs in a
 * process of its own, so asking leaves no GPU open and a driver that crashes does not take the Node server with it.
 */
import { isPhysicalGpu } from './check-verdict.js';
import { ensureWindowsVulkanLoader, nativeGpuBackends, nativeGpuCreateArgs } from '../native-gpu-host.js';

const gpus = [];
const { create } = await import('webgpu').catch(() => ({ create: null }));
for (const backend of create ? nativeGpuBackends() : []) {
  if (process.platform === 'win32' && backend === 'vulkan') await ensureWindowsVulkanLoader();
  const gpu = create(nativeGpuCreateArgs(backend)), adapters = new Map();
  for (const options of [{ powerPreference: 'high-performance' }, { powerPreference: 'low-power' }, undefined]) {
    const found = await gpu.requestAdapter(options).catch(() => null);
    if (!found) continue;
    const { vendor, architecture, device, description, isFallbackAdapter } = found.info;
    const adapter = { vendor, architecture, device, description };
    if (isPhysicalGpu(adapter, isFallbackAdapter ?? found.isFallbackAdapter)) adapters.set(JSON.stringify(adapter), adapter);
  }
  if (adapters.size) gpus.push({ backend, adapters: [...adapters.values()] });
}
process.stdout.write(`${JSON.stringify(gpus)}\n`, () => process.exit(0));
