/**
 * @file Helpers for the path-cache stage. They parse the input lists, build
 * the cache keys and find the directories that exist on the runner.
 */
import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { warning } from '@actions/core';
import { create, hashFiles } from '@actions/glob';

/** Splits the paths input into lines. */
const LINE_BREAK = /\r?\n/u;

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
 * Replaces a leading ~ in a path pattern, keeping a leading ! (exclude).
 * @param entry - A path pattern as the workflow wrote it.
 * @param home - The home directory.
 * @returns The pattern with the home directory spelled out.
 * @example
 * expandPattern('!~/.cache/go-build', '/home/runner');
 */
export function expandPattern(
  entry: string,
  home: string = os.homedir(),
): string {
  return entry.startsWith('!')
    ? `!${expandHome(entry.slice(1).trim(), home)}`
    : expandHome(entry, home);
}

/**
 * Expands path patterns into the files and directories they match. The
 * patterns apply in order and a leading ! removes what it matches. A bare
 * directory matches its contents. Symbolic links are not followed.
 * @param patterns - Path patterns with ~ already expanded.
 * @returns The matched paths, or an empty list when nothing matches.
 * @example
 * await expandPatterns(['/home/runner/.m2/**', '!/home/runner/.m2/tmp']);
 */
export async function expandPatterns(patterns: string[]): Promise<string[]> {
  if (!patterns.some((entry) => !entry.startsWith('!'))) {
    return [];
  }
  const globber = await create(patterns.join('\n'), {
    followSymbolicLinks: false,
    matchDirectories: true,
  });
  return globber.glob();
}

/**
 * Adds up the size of the regular files in a list of paths.
 * @param matched - Paths from expandPatterns.
 * @returns The total size in bytes. Entries that vanish are counted as zero.
 * @example
 * await totalSize(['/home/runner/.m2/a.jar']);
 */
export async function totalSize(matched: string[]): Promise<number> {
  const sizes = await Promise.all(
    matched.map(async (entry) => {
      try {
        const info = await lstat(entry);
        return info.isFile() ? info.size : 0;
      } catch {
        return 0;
      }
    }),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

/** A size such as 10, 10kb, 1.5MiB or 2g. */
const SIZE_FORMAT = /^(\d+(?:\.\d+)?)\s*([kmg]?)i?b?$/iu;

/** The multiplier of each size unit. */
const SIZE_UNITS = new Map([
  ['', 1],
  ['k', 1024],
  ['m', 1024 ** 2],
  ['g', 1024 ** 3],
]);

/**
 * Parses a size into bytes. Units are powers of 1024.
 * @param input - A size such as 1048576, 10kb or 1.5MiB.
 * @returns The size in bytes, or 0 when the text is empty or invalid.
 * @example
 * parseSize('10MB');
 */
export function parseSize(input: string): number {
  const found = SIZE_FORMAT.exec(input.trim());
  if (!found) {
    return 0;
  }
  const unit = SIZE_UNITS.get(found[2].toLowerCase()) ?? 1;
  return Math.floor(Number(found[1]) * unit);
}

/** A dash at the start or at the end of a slug. */
const LEADING_DASH = /^-/u;
const TRAILING_DASH = /-$/u;

/**
 * Turns text into a string that is safe inside a cache key.
 * @param text - Any text, such as a workflow name.
 * @returns The text with every run of other characters replaced by a dash.
 * @example
 * slugify('CI — Build & Test');
 */
export function slugify(text: string): string {
  return text
    .replaceAll(/[^a-zA-Z0-9._]+/gu, '-')
    .replace(LEADING_DASH, '')
    .replace(TRAILING_DASH, '');
}
