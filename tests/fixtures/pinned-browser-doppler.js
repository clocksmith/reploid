/** Node tests exercise the exact vendored modules served to the browser. */
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DOPPLER_MODULE_URL } from '../../shared/config/doppler-local-models.js';
import { resolveServedFile } from '../../server/browser-roots.js';

export function importPinnedBrowserDoppler(relativePath) {
  const served = posix.join(posix.dirname(DOPPLER_MODULE_URL), relativePath);
  return import(pathToFileURL(resolveServedFile(served)).href);
}
