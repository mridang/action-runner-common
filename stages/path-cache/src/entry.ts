/**
 * @file The entrypoints that main.ts and post.ts of both cache stages share.
 * The stage "path-cache" restores every group and saves the groups that save
 * on success. The stage "path-cache-always" saves the groups that also save
 * when the job fails.
 */
import {
  getInput,
  getState,
  info,
  saveState,
  setOutput,
  summary,
  warning,
} from '@actions/core';
import { restoreCache, saveCache } from '@actions/cache';
import { claimedExclusions, collectGroups } from './groups.js';
import { restoreGroups, saveGroups, describeError } from './run.js';
import type { CacheGroup } from './groups.js';
import type { CacheApi, Logger, RestoredGroup, SaveResult } from './run.js';

/** State key that carries the restored groups from main to post. */
const GROUPS_STATE = 'cache-groups';

/** The real cache functions and logger. */
const api: CacheApi = { restoreCache, saveCache };
const log: Logger = { info, warning };

/**
 * Checks that a parsed value looks like a restored group.
 * @param value - Anything from JSON.parse.
 * @returns True when it has a name, a key and a path list.
 * @example
 * isRestored({ name: 'a', primary: 'k', paths: [] });
 */
function isRestored(value: unknown): value is RestoredGroup {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return ['name', 'primary', 'paths'].every((field) => field in value);
}

/**
 * Reads the groups that the restore step recorded.
 * @param raw - JSON text, from a state value or an input.
 * @returns The groups, or an empty list when the text is missing or invalid.
 * @example
 * readRestored(getState('cache-groups'));
 */
function readRestored(raw: string): RestoredGroup[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter(isRestored) : [];
  } catch {
    return [];
  }
}

/**
 * Appends a table to the step summary. A failure is ignored, because the
 * summary is only a convenience.
 * @param heading - The heading above the table.
 * @param header - The column titles.
 * @param rows - The table rows.
 * @example
 * await writeTable('Cache restore', ['Group'], [['default']]);
 */
async function writeTable(
  heading: string,
  header: string[],
  rows: string[][],
): Promise<void> {
  try {
    await summary
      .addHeading(heading, 3)
      .addTable([
        header.map((data) => ({ data, header: true })),
        ...rows.map((row) => row.map((data) => ({ data }))),
      ])
      .write();
  } catch (error) {
    log.warning(`Could not write the step summary: ${describeError(error)}`);
  }
}

/**
 * Reads the inputs, restores every group, and records what the save step needs.
 * Nothing in here fails the job.
 * @returns A promise that resolves once the restore step has finished.
 * @example
 * await restoreMain();
 */
export async function restoreMain(): Promise<void> {
  try {
    const exclusions = claimedExclusions(
      {
        name: 'claimed',
        paths: getInput('claimed-paths'),
        keyFiles: '',
        readOnly: 'false',
        key: '',
        restoreKeys: '',
        version: '1',
        minSize: '',
      },
      getInput('claimed-caches'),
    );
    const { groups, warnings } = collectGroups(
      {
        name: getInput('name'),
        paths: [getInput('paths'), ...exclusions].join('\n'),
        keyFiles: getInput('key-files'),
        readOnly: getInput('read-only'),
        key: getInput('key'),
        restoreKeys: getInput('restore-keys'),
        version: getInput('version'),
        minSize: getInput('min-size'),
      },
      getInput('caches'),
    );
    if (warnings.length > 0) {
      log.warning(warnings.join('\n'));
    }
    if (groups.length === 0) {
      info('No cache groups given; nothing to cache.');
      setOutput('cache-hits', '{}');
      return;
    }
    const restored = await restoreGroups(
      groups,
      {
        os: process.env.RUNNER_OS || 'Linux',
        arch: process.env.RUNNER_ARCH || 'X64',
        workspace: process.env.GITHUB_WORKSPACE || process.cwd(),
      },
      api,
      log,
    );
    const serialised = JSON.stringify(restored);
    saveState(GROUPS_STATE, serialised);
    setOutput('groups', serialised);
    setOutput(
      'cache-hits',
      JSON.stringify(
        Object.fromEntries(restored.map((entry) => [entry.name, entry.status])),
      ),
    );
    setOutput(
      'cache-hit',
      String(restored.every((entry) => entry.status === 'exact')),
    );
    await writeTable(
      'Cache restore',
      ['Group', 'Result', 'Key'],
      restored.map((entry) => [entry.name, entry.status, entry.primary]),
    );
  } catch (error) {
    log.warning(`path-cache restore failed: ${describeError(error)}`);
  }
}

/**
 * Hands the restored groups from the stage "path-cache" to the stage
 * "path-cache-always", whose input carries them.
 * @example
 * handOverMain();
 */
export function handOverMain(): void {
  saveState(GROUPS_STATE, getInput('groups'));
}

/**
 * Saves the groups that match a filter and writes the result to the summary.
 * @param wanted - Picks the groups to handle in this step.
 * @returns A promise that resolves once the save step has finished.
 * @example
 * await savePost((group) => !group.saveOnFailure);
 */
export async function savePost(
  wanted: (group: CacheGroup) => boolean,
): Promise<void> {
  try {
    const groups = readRestored(getState(GROUPS_STATE));
    if (groups.length === 0) {
      info('No cache groups recorded by the pre-step; skipping save.');
      return;
    }
    const results: SaveResult[] = await saveGroups(groups, wanted, api, log);
    if (results.length > 0) {
      await writeTable(
        'Cache save',
        ['Group', 'Result', 'Key'],
        results.map((entry) => [entry.name, entry.outcome, entry.key]),
      );
    }
  } catch (error) {
    log.warning(`path-cache save did not complete: ${describeError(error)}`);
  }
}
