#!/usr/bin/env node
/**
 * Verifies that every locally declared browser-bundle byte is served unchanged.
 */

import { promises as fs } from 'fs';
import { createHash } from 'node:crypto';
import { hostingAssetDelta } from './hosting-release-policy.js';

import {
  BROWSER_BUNDLE_DESCRIPTOR_PATH,
  validateBrowserBundleManifest
} from '../apps/poolday/pool/browser-release-identity.js';
import { resolveServedFile } from '../server/browser-roots.js';

const MANIFEST_PATH = resolveServedFile(BROWSER_BUNDLE_DESCRIPTOR_PATH);
const args = process.argv.slice(2);

const valueArg = (name) => {
  const equals = args.find((arg) => arg.startsWith(`${name}=`));
  if (equals) return equals.slice(name.length + 1);
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
};
const positionalUrl = args.find((arg) => !arg.startsWith('-'));
const baseUrl = String(
  valueArg('--url')
  || positionalUrl
  || process.env.REPLOID_POOL_RELEASE_URL
  || process.env.REPLOID_POOL_DEPLOYMENT_URL
  || ''
).replace(/\/+$/, '');
const allowLocal = args.includes('--allow-local');
const baselinePath = valueArg('--baseline');
if (args.includes('--baseline') && (!baselinePath || baselinePath.startsWith('-'))) {
  throw new Error('--baseline requires a previous browser manifest path');
}

if (!baseUrl) {
  console.error('[browser-bundle] A deployed URL is required');
  process.exit(1);
}
const parsedUrl = new URL(baseUrl);
const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(parsedUrl.hostname);
if (isLocal && !allowLocal) {
  console.error('[browser-bundle] Local verification requires --allow-local');
  process.exit(1);
}

const publicUrl = (relativePath, bundleHash) => {
  const pathname = relativePath.split('/').map(encodeURIComponent).join('/');
  const url = new URL(`/${pathname}`, `${baseUrl}/`);
  url.searchParams.set('browser-bundle', bundleHash);
  return url;
};

async function fetchEntry(file, bundleHash) {
  const url = publicUrl(file.path, bundleHash);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { Accept: '*/*', 'Cache-Control': 'no-cache' }
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
      }
      return { path: file.path, bytes: new Uint8Array(await response.arrayBuffer()) };
    } catch (error) {
      const transient = !error.status || error.status === 429 || error.status >= 500;
      if (!transient || attempt === 3) throw new Error(`${file.path}: ${error.message}`, { cause: error });
      console.warn(`[browser-bundle] ${file.path}: ${error.message}; retry ${attempt}/2`);
      await new Promise(resolve => setTimeout(resolve, attempt * 500));
    }
  }
}

async function verifyAll(files, bundleHash, concurrency = 8) {
  const failures = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      const index = cursor;
      cursor += 1;
      try {
        const file = files[index];
        const { bytes } = await fetchEntry(file, bundleHash);
        const sha = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
        if (bytes.byteLength !== file.byteLength || sha !== file.sha256) throw new Error(file.path + ': deployed bytes differ');
      } catch (error) {
        failures.push(error.message);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  if (failures.length > 0) {
    throw new Error(`deployed browser bundle is incomplete:\n- ${failures.join('\n- ')}`);
  }
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8'));
  const manifestValidation = await validateBrowserBundleManifest(manifest);
  if (!manifestValidation.ok) {
    throw new Error(`local browser bundle manifest is invalid: ${manifestValidation.reasons.join('; ')}`);
  }
  const deployedDescriptor = await fetchEntry({ path: BROWSER_BUNDLE_DESCRIPTOR_PATH }, manifest.bundleHash);
  let deployedDeclaredManifest;
  try {
    deployedDeclaredManifest = JSON.parse(new TextDecoder().decode(deployedDescriptor.bytes));
  } catch (error) {
    throw new Error(`deployed browser bundle descriptor is invalid JSON: ${error.message}`);
  }
  const deployedDescriptorValidation = await validateBrowserBundleManifest(deployedDeclaredManifest);
  if (!deployedDescriptorValidation.ok) {
    throw new Error(`deployed browser bundle descriptor is invalid: ${deployedDescriptorValidation.reasons.join('; ')}`);
  }
  if (JSON.stringify(deployedDeclaredManifest) !== JSON.stringify(manifest)) {
    throw new Error(
      `deployed browser bundle descriptor ${deployedDeclaredManifest.bundleHash} `
      + `does not match local ${manifest.bundleHash}`
    );
  }
  let files = manifest.files;
  if (baselinePath) {
    const baseline = JSON.parse(await fs.readFile(baselinePath, 'utf8'));
    const validation = await validateBrowserBundleManifest(baseline);
    if (!validation.ok) throw new Error('Previous browser manifest is invalid: ' + validation.reasons.join('; '));
    files = hostingAssetDelta(baseline, manifest);
  }
  await verifyAll(files, manifest.bundleHash);
  console.log('[browser-bundle] verified ' + files.length + '/' + manifest.files.length
    + ' deployed files at ' + baseUrl + ' for ' + manifest.bundleHash);
}

main().catch((error) => {
  console.error(`[browser-bundle] ${error.message}`);
  process.exit(1);
});
