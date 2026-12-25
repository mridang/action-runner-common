/**
 * @file Save step of the path-cache stage. It saves the listed directories
 * that exist, unless the exact key was already restored.
 */
import { getInput, getState, info, warning } from '@actions/core';
import { saveCache } from '@actions/cache';
import { STATE, existingDirectories } from './library.js';

/* istanbul ignore next */

/**
 * Runs the save step. Failures are reported as warnings so the job never
 * fails on save.
 * @returns A promise that resolves once the save step has finished.
 * @example
 * await run();
 */
async function run(): Promise<void> {
  try {
    if (getInput('read-only').trim().toLowerCase() === 'true') {
      info('read-only mode; skipping cache save.');
      return;
    }
    const key = getState(STATE.KEY);
    if (!key) {
      info('No cache key recorded by the pre-step; skipping save.');
      return;
    }
    if (getState(STATE.HIT) === 'true') {
      info('Cache was a hit on the primary key; nothing new to save.');
      return;
    }

    const parsed: unknown = JSON.parse(getState(STATE.PATHS) || '[]');
    const recorded = Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
    const paths = await existingDirectories(recorded);
    if (paths.length === 0) {
      info('None of the cache paths exist; skipping save.');
      return;
    }

    info(`Saving ${paths.join(', ')} under key ${key}`);
    const cacheId = await saveCache(paths, key);
    info(`Cache saved (id=${cacheId}).`);
  } catch (error) {
    warning(
      `path-cache save did not complete: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/* istanbul ignore next */
// noinspection JSUnusedGlobalSymbols
// eslint-disable-next-line unicorn/prefer-top-level-await -- CJS bundle output rejects top-level await
export default (async () => {
  await run();
})();
