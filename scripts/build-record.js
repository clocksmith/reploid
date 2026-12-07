// The one file a release adds to the packaged Hosting tree: the commit it deployed, served as
// /build.json and read by Settings and by the deploy's live check. It cannot live in the
// repository, because a commit cannot contain its own hash.
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const BUILD_RECORD_PATH = 'build.json';
export const BUILD_RECORD_SCHEMA = 'reploid/build-record/v1';

export function createBuildRecord({ commit, bundleHash, deployedAt = new Date().toISOString() }) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('A build record needs the full 40-character commit SHA');
  if (typeof bundleHash !== 'string' || !bundleHash) throw new Error('A build record needs the bundle hash it was packaged as');
  return `${JSON.stringify({ schema: BUILD_RECORD_SCHEMA, commit, bundleHash, deployedAt }, null, 2)}\n`;
}

/** Returns the record; throws unless `text` is a build record for exactly this packaged bundle. */
export function checkBuildRecord(text, bundleHash) {
  let record;
  try { record = JSON.parse(text); } catch { throw new Error(`${BUILD_RECORD_PATH} is not JSON`); }
  if (record?.schema !== BUILD_RECORD_SCHEMA || !/^[0-9a-f]{40}$/.test(record.commit ?? '')
    || Number.isNaN(Date.parse(record.deployedAt))) throw new Error(`${BUILD_RECORD_PATH} is not a build record`);
  if (record.bundleHash !== bundleHash) throw new Error(`${BUILD_RECORD_PATH} names bundle ${record.bundleHash}, not ${bundleHash}`);
  return record;
}

/** Writes the build record into a packaged Hosting tree and returns it. */
export async function writeBuildRecord(outputDir, { commit, bundleHash }) {
  const text = createBuildRecord({ commit, bundleHash });
  await fs.writeFile(path.join(outputDir, BUILD_RECORD_PATH), text);
  return JSON.parse(text);
}
