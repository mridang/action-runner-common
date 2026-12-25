/**
 * @file Restore step of the path-cache stage. It works out the cache keys and
 * restores the listed directories.
 */
import { getInput, info, saveState, setOutput, warning } from '@actions/core';
import { restoreCache } from '@actions/cache';
import {
  STATE,
  buildKeys,
  expandHome,
  hashKeyFiles,
  parseList,
} from './library.js';

/** Splits the key-files input on commas and line breaks. */
const KEY_FILE_SEPARATOR = /[\n\r,]+/u;

/* istanbul ignore next */

/**
 * Runs the restore step. Failures are reported as warnings so the job
 * continues.
 * @returns A promise that resolves once the restore step has finished.
 * @example
 * await run();
 */
async function run(): Promise<void> {
  try {
    const paths = parseList(getInput('paths')).map((entry) =>
      expandHome(entry),
    );
    if (paths.length === 0) {
      info('No cache paths given; nothing to cache.');
      return;
    }

    const globs = parseList(getInput('key-files'), KEY_FILE_SEPARATOR);
    const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
    const filesHash = await hashKeyFiles(globs, workspace);
    const keys = buildKeys(process.env.RUNNER_OS || 'Linux', paths, filesHash);
    saveState(STATE.KEY, keys.primary);
    saveState(STATE.PATHS, JSON.stringify(paths));
    saveState(STATE.HIT, 'false');
    setOutput('cache-hit', 'false');

    info(`Restoring ${paths.join(', ')} with key ${keys.primary}`);
    const hitKey = await restoreCache(paths, keys.primary, keys.restore);
    if (hitKey) {
      const exact = hitKey === keys.primary;
      info(`Cache hit on key: ${hitKey}${exact ? '' : ' (restore key)'}`);
      saveState(STATE.HIT, String(exact));
      setOutput('cache-hit', String(exact));
    } else {
      info('Cache miss.');
    }
  } catch (error) {
    warning(
      `path-cache restore failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/* istanbul ignore next */
// noinspection JSUnusedGlobalSymbols
// eslint-disable-next-line unicorn/prefer-top-level-await -- CJS bundle output rejects top-level await
export default (async () => {
  await run();
})();
