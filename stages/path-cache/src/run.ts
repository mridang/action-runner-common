/**
 * @file The restore and save logic of the path-cache stage. It takes the cache
 * functions as arguments so that tests can run it without the cache service.
 */
import { expandPatterns, hashKeyFiles, totalSize } from './library.js';
import { buildGroupKeys } from './groups.js';
import type { CacheGroup } from './groups.js';

/** How a group was restored. */
type RestoreStatus = 'exact' | 'partial' | 'miss';

/** The functions of @actions/cache that this file uses. */
export interface CacheApi {
  restoreCache: (
    paths: string[],
    primaryKey: string,
    restoreKeys?: string[],
  ) => Promise<string | undefined>;
  saveCache: (paths: string[], key: string) => Promise<number>;
}

/** What the restore step knows about a group, and passes to the save step. */
export interface RestoredGroup extends CacheGroup {
  /** The key the group saves under. */
  primary: string;
  /** How the restore went. */
  status: RestoreStatus;
}

/** The outcome of the save step for one group. */
export interface SaveResult {
  name: string;
  key: string;
  /** What happened, in words, for the log and the summary. */
  outcome: string;
  saved: boolean;
}

/** Reports messages. The action code passes the core logging functions. */
export interface Logger {
  info: (message: string) => void;
  warning: (message: string) => void;
}

/**
 * Turns an error into text.
 * @param error - Anything that was thrown.
 * @returns The message.
 * @example
 * describeError(new Error('x'));
 */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Restores one group. A failure is a warning and counts as a miss.
 * @param group - The group to restore.
 * @param env - The runner OS and architecture and the workspace.
 * @param api - The cache functions.
 * @param log - Where messages go.
 * @returns The group with its key and restore status.
 * @example
 * await restoreGroup(group, env, api, log);
 */
async function restoreGroup(
  group: CacheGroup,
  env: { os: string; arch: string; workspace: string },
  api: CacheApi,
  log: Logger,
): Promise<RestoredGroup> {
  const filesHash = await hashKeyFiles(group.keyFiles, env.workspace);
  const keys = buildGroupKeys(group, env.os, env.arch, filesHash);
  const tag = `[${group.name}]`;
  const status = await (async (): Promise<RestoreStatus> => {
    if (group.paths.length === 0) {
      log.info(`${tag} No paths given; nothing to restore.`);
      return 'miss';
    }
    try {
      log.info(
        `${tag} Restoring ${group.paths.join(', ')} with key ${keys.primary}`,
      );
      const hitKey = await api.restoreCache(
        group.paths,
        keys.primary,
        keys.restore,
      );
      if (!hitKey) {
        log.info(`${tag} Cache miss.`);
        return 'miss';
      }
      const exact = hitKey === keys.primary;
      log.info(
        `${tag} Cache hit on key: ${hitKey}${exact ? '' : ' (restore key)'}`,
      );
      return exact ? 'exact' : 'partial';
    } catch (error) {
      log.warning(`${tag} Cache restore failed: ${describeError(error)}`);
      return 'miss';
    }
  })();
  return { ...group, primary: keys.primary, status };
}

/**
 * Restores every group, one after the other. A failure in one group is a
 * warning and never stops the others.
 * @param groups - The groups to restore.
 * @param env - The runner OS and architecture and the workspace.
 * @param api - The cache functions.
 * @param log - Where messages go.
 * @returns The groups with their keys and restore status.
 * @example
 * await restoreGroups(groups, { os: 'Linux', arch: 'X64', workspace: '/w' }, api, log);
 */
export async function restoreGroups(
  groups: CacheGroup[],
  env: { os: string; arch: string; workspace: string },
  api: CacheApi,
  log: Logger,
): Promise<RestoredGroup[]> {
  return groups.reduce<Promise<RestoredGroup[]>>(
    async (done, group) => [
      ...(await done),
      await restoreGroup(group, env, api, log),
    ],
    Promise.resolve([]),
  );
}

/**
 * Writes one group to the cache service, with the same path list that the
 * restore used, because the cache version is derived from it.
 * @param group - The restored group.
 * @param api - The cache functions.
 * @param log - Where messages go.
 * @returns The result.
 * @example
 * await uploadGroup(group, api, log);
 */
async function uploadGroup(
  group: RestoredGroup,
  api: CacheApi,
  log: Logger,
): Promise<SaveResult> {
  const tag = `[${group.name}]`;
  const result = (outcome: string, saved = false): SaveResult => ({
    name: group.name,
    key: group.primary,
    outcome,
    saved,
  });
  log.info(
    `${tag} Saving ${group.paths.join(', ')} under key ${group.primary}`,
  );
  const cacheId = await api.saveCache(group.paths, group.primary);
  if (cacheId === -1) {
    log.warning(
      `${tag} Cache was not saved under key ${group.primary}; the cache service refused it or another job is saving it.`,
    );
    return result('not saved (see warning)');
  }
  log.info(`${tag} Cache saved (id=${cacheId}).`);
  return result('saved', true);
}

/**
 * Saves one group, unless it is read-only, was an exact hit, matches nothing
 * or is smaller than its minimum. A cache that fails to save is a warning.
 * @param group - The restored group.
 * @param api - The cache functions.
 * @param log - Where messages go.
 * @returns The result.
 * @example
 * await saveGroup(group, api, log);
 */
async function saveGroup(
  group: RestoredGroup,
  api: CacheApi,
  log: Logger,
): Promise<SaveResult> {
  const tag = `[${group.name}]`;
  const skipped = (outcome: string): SaveResult => ({
    name: group.name,
    key: group.primary,
    outcome,
    saved: false,
  });
  try {
    if (group.readOnly) {
      log.info(`${tag} read-only; skipping cache save.`);
      return skipped('skipped (read-only)');
    }
    if (group.status === 'exact') {
      log.info(
        `${tag} Cache was a hit on the primary key; nothing new to save.`,
      );
      return skipped('skipped (exact hit)');
    }
    const matched = await expandPatterns(group.paths);
    if (matched.length === 0) {
      log.info(`${tag} None of the cache paths exist or match; skipping save.`);
      return skipped('skipped (nothing to save)');
    }
    if (group.minSize > 0 && (await totalSize(matched)) < group.minSize) {
      log.info(
        `${tag} The cache is smaller than the minimum of ${group.minSize} bytes; skipping save so a stub is never stored.`,
      );
      return skipped('skipped (below min-size)');
    }
    return await uploadGroup(group, api, log);
  } catch (error) {
    log.warning(`${tag} Cache save did not complete: ${describeError(error)}`);
    return skipped('not saved (see warning)');
  }
}

/**
 * Saves the groups that need it, one after the other.
 * @param groups - The restored groups.
 * @param wanted - Picks the groups to handle in this step.
 * @param api - The cache functions.
 * @param log - Where messages go.
 * @returns One result per group that this step handled.
 * @example
 * await saveGroups(groups, (group) => !group.saveOnFailure, api, log);
 */
export async function saveGroups(
  groups: RestoredGroup[],
  wanted: (group: RestoredGroup) => boolean,
  api: CacheApi,
  log: Logger,
): Promise<SaveResult[]> {
  return groups
    .filter((group) => wanted(group))
    .reduce<Promise<SaveResult[]>>(
      async (done, group) => [
        ...(await done),
        await saveGroup(group, api, log),
      ],
      Promise.resolve([]),
    );
}
