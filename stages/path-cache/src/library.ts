/**
 * @file Helpers for the path-cache stage. They parse the input lists, build
 * the cache keys and find the directories that exist on the runner.
 */
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { warning } from '@actions/core';
import { hashFiles } from '@actions/glob';

/** State keys used to pass data from main.ts to post.ts. */
export const STATE = {
  KEY: 'cache-key',
  HIT: 'cache-hit',
  /** JSON list of the directories to save. */
  PATHS: 'cache-paths',
} as const;

/** Splits the paths input into lines. */
const LINE_BREAK = /\r?\n/u;

/** Orders paths the same way on every runner. */
const PATH_ORDER = new Intl.Collator('en');

/** The cache keys of one run. */
export interface CacheKeys {
  /** The exact key, saved at the end of the job. */
  primary: string;
  /** Prefixes tried in order when the exact key is missing. */
  restore: string[];
}

/**
 * Splits an input into trimmed, non-empty entries.
 * @param input - Raw input text.
 * @param separator - Pattern that separates the entries.
 * @returns The entries in order, without duplicates.
 * @example
 * parseList('~/.gradle\n\n~/.m2/repository');
 */
export function parseList(input: string, separator = LINE_BREAK): string[] {
  const entries = input
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  return [...new Set(entries)];
}

/**
 * Replaces a leading ~ with the home directory.
 * @param entry - A directory as the workflow wrote it.
 * @param home - The home directory.
 * @returns The directory with the home directory spelled out.
 * @example
 * expandHome('~/.gradle', '/home/runner');
 */
export function expandHome(entry: string, home: string = os.homedir()): string {
  if (entry === '~') {
    return home;
  }
  if (entry.startsWith('~/') || entry.startsWith('~\\')) {
    return path.join(home, entry.slice(2));
  }
  return entry;
}

/**
 * Builds the primary key and the restore keys. The path list is hashed into
 * the key so that jobs that cache different directories never share an entry.
 * @param runnerOs - The runner operating system, such as Linux.
 * @param paths - The expanded directories to cache.
 * @param filesHash - The hash of the key files, or an empty string.
 * @returns The primary key and the restore-key prefixes.
 * @example
 * buildKeys('Linux', ['/home/runner/.gradle'], 'abc');
 */
export function buildKeys(
  runnerOs: string,
  paths: string[],
  filesHash: string,
): CacheKeys {
  const pathsHash = createHash('sha256')
    .update(paths.toSorted(PATH_ORDER.compare).join('\n'))
    .digest('hex')
    .slice(0, 8);
  const prefix = `path-cache-${runnerOs}-${pathsHash}-`;
  return {
    primary: `${prefix}${filesHash ? filesHash.slice(0, 32) : 'static'}`,
    restore: [prefix],
  };
}

/**
 * Anchors a relative glob at the workspace, because the glob library matches
 * relative patterns against the current directory.
 * @param entry - A glob, optionally starting with ! to exclude.
 * @param root - The workspace directory.
 * @returns The glob with an absolute base.
 * @example
 * anchorGlob('**\/pom.xml', '/home/runner/work/repo/repo');
 */
export function anchorGlob(entry: string, root: string): string {
  const negated = entry.startsWith('!');
  const body = negated ? entry.slice(1) : entry;
  const absolute = path.isAbsolute(body)
    ? body
    : `${root.replaceAll('\\', '/')}/${body}`;
  return negated ? `!${absolute}` : absolute;
}

/**
 * Hashes the files that match the key-file globs. A failure counts as no
 * files, so the job never fails on the hash.
 * @param globs - The key-file globs.
 * @param workspace - The directory the globs are matched in.
 * @returns The hash, or an empty string when nothing matches.
 * @example
 * await hashKeyFiles(['**\/pom.xml'], '/home/runner/work/repo/repo');
 */
export async function hashKeyFiles(
  globs: string[],
  workspace: string,
): Promise<string> {
  if (globs.length === 0) {
    return '';
  }
  try {
    const root = await realpath(workspace);
    const anchored = globs.map((entry) => anchorGlob(entry, root));
    return await hashFiles(anchored.join('\n'), root);
  } catch (error) {
    warning(
      `Could not hash the key files: ${error instanceof Error ? error.message : String(error)}`,
    );
    return '';
  }
}

/**
 * Keeps the directories that exist.
 * @param paths - The expanded directories.
 * @returns The subset that exists and is a directory.
 * @example
 * await existingDirectories(['/home/runner/.gradle']);
 */
export async function existingDirectories(paths: string[]): Promise<string[]> {
  const checks = await Promise.all(
    paths.map(async (entry) => {
      try {
        const info = await stat(entry);
        return info.isDirectory();
      } catch {
        return false;
      }
    }),
  );
  return paths.filter((_, index) => checks[index]);
}
