/** Loaded only into Doe qualification scripts, inside the guarded checkout. Never import test code into the provider. */
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { observeDriver } from './doe-driver.js';

const { REPLOID_GPU_RECEIPTS: directory, DOE_JS_BACKEND: backend } = process.env;
const cwd = realpathSync(process.cwd());
const load = name => import(pathToFileURL(path.join(cwd, 'runtime/js', name)));
const { builtLibraryPath } = await load('host-library.js');
const { GPUAdapter } = await load('gpu-adapter.js');
const { readState } = await load('gpu-object.js');
const Driver = backend === 'vulkan' ? (await load('vulkan-driver.js')).VulkanDriver : (await load('d3d12-driver.js')).D3D12Driver;
const library = builtLibraryPath(backend);
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const file = path.join(directory, process.pid + '-' + process.hrtime.bigint() + '.jsonl');
const write = record => appendFileSync(file, JSON.stringify(record) + '\n');
const script = path.relative(cwd, realpathSync(process.argv[1])).split(path.sep).join('/');
const { dlopen } = process;
let opened = false;
process.dlopen = function (module, filename, ...rest) {
  // The source-derived name and the actual binary digest answer different questions.
  if (path.toNamespacedPath(realpathSync.native(filename)) !== path.toNamespacedPath(realpathSync.native(library))) throw Error('Unexpected Doe library');
  const binary = { file: path.basename(library), sha256: digest(library) };
  if (backend === 'd3d12') binary.dxcompiler = digest(path.join(path.dirname(library), 'dxcompiler.dll'));
  const result = dlopen.call(this, module, filename, ...rest);
  if (typeof module.exports.openTransport !== 'function') throw Error('Missing Doe transport');
  write({ runtime: 'doe', script, binary });
  opened = true;
  return result;
};

const { requestDevice } = GPUAdapter.prototype;
const counts = { submitted: 0, finished: 0 };
GPUAdapter.prototype.requestDevice = async function (...args) {
  const device = await requestDevice.apply(this, args);
  const { vendor, architecture, device: name, description, isFallbackAdapter } = device.adapterInfo;
  const { driver, isSoftware } = readState(device.queue).device;
  if (!opened || !(driver instanceof Driver)) throw Error('Unexpected Doe driver');
  write({ adapter: { vendor, architecture, device: name, description }, backend, fallback: isSoftware || isFallbackAdapter });
  observeDriver(driver, counts, write);
  return device;
};
process.on('exit', exit => { if (opened) write({ exit, ...counts }); });
