/**
 * @file Cache groups of the path-cache stage. A group is one named cache with
 * its own paths, key files and options. This file parses the inputs into
 * groups and builds their cache keys.
 */
import { parse } from 'yaml';
import { expandPattern, parseList, parseSize, slugify } from './library.js';

/** Splits a key-file or restore-key list on commas and line breaks. */
const LIST_SEPARATOR = /[\n\r,]+/u;

/** The name of the group that the legacy inputs make. */
const DEFAULT_GROUP = 'default';

/** One named cache. */
export interface CacheGroup {
  /** The unique name, used in the key, the output and the summary. */
  name: string;
  /** Path patterns to cache, with ~ expanded. A leading ! excludes. */
  paths: string[];
  /** Globs whose contents are hashed into the key, with ~ expanded. */
  keyFiles: string[];
  /** The cache version, used in the key when there are no key files. */
  version: string;
  /** Extra restore-key prefixes, tried after the automatic one. */
  restoreKeys: string[];
  /** Restore the cache but never save it. */
  readOnly: boolean;
  /** Skip the save below this many bytes. Zero means no minimum. */
  minSize: number;
  /** Save even when the job fails. */
  saveOnFailure: boolean;
  /** A complete primary key that replaces the generated one. */
  key?: string;
}

/** The legacy inputs and the options of the group they make. */
export interface LegacyInputs {
  name: string;
  paths: string;
  keyFiles: string;
  readOnly: string;
  key: string;
  restoreKeys: string;
  version: string;
  minSize: string;
}

/** The groups of one run and the problems found while reading them. */
export interface ParsedGroups {
  groups: CacheGroup[];
  warnings: string[];
}

/** What reading the YAML of the caches input gave. */
interface YamlResult {
  /** The list items, when the text is a YAML list. */
  items?: unknown[];
  /** Why the text could not be used. */
  warning?: string;
}

/** The name chosen for a group, or the reason to skip it. */
interface NameChoice {
  name?: string;
  warning?: string;
}

/** A group that was read, or nothing, and the warnings. */
interface GroupRead {
  group?: CacheGroup;
  warnings: string[];
}

/** The cache keys of one group. */
export interface CacheKeys {
  /** The exact key, saved at the end of the job. */
  primary: string;
  /** Prefixes tried in order when the exact key is missing. */
  restore: string[];
}

/** A group name that is safe inside a cache key. */
const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u;

/**
 * Reads a YAML value as a list of strings. A string is split on commas and
 * line breaks, a list keeps its entries, anything else is empty.
 * @param value - A parsed YAML value.
 * @returns The trimmed, non-empty entries.
 * @example
 * toList('a, b');
 */
function toList(value: unknown): string[] {
  if (typeof value === 'string') {
    return parseList(value, LIST_SEPARATOR);
  }
  if (Array.isArray(value)) {
    return value
      .filter((entry) => typeof entry === 'string')
      .map((entry: string) => entry.trim())
      .filter((entry) => entry !== '');
  }
  return [];
}

/**
 * Reads a YAML value as a boolean.
 * @param value - A parsed YAML value, or text such as "true".
 * @returns True for true and "true", otherwise false.
 * @example
 * toBoolean('TRUE');
 */
function toBoolean(value: unknown): boolean {
  return String(value).trim().toLowerCase() === 'true';
}

/**
 * Reads a YAML value as text.
 * @param value - A parsed YAML value.
 * @param fallback - The result for a missing value.
 * @returns The value as trimmed text.
 * @example
 * toText(2, '1');
 */
function toText(value: unknown, fallback: string): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim() || fallback
    : fallback;
}

/**
 * Builds the group of the legacy inputs. It is empty when no path is given.
 * @param legacy - The cache-paths inputs.
 * @param home - The home directory.
 * @returns The group, or undefined when there are no paths.
 * @example
 * legacyGroup({ name: 'default', paths: '~/.m2', keyFiles: '', readOnly: 'false', key: '', restoreKeys: '', version: '', minSize: '' });
 */
export function legacyGroup(
  legacy: LegacyInputs,
  home?: string,
): CacheGroup | undefined {
  const paths = parseList(legacy.paths).map((entry) =>
    expandPattern(entry, home),
  );
  if (paths.length === 0) {
    return undefined;
  }
  return {
    name: legacy.name || DEFAULT_GROUP,
    paths,
    keyFiles: parseList(legacy.keyFiles, LIST_SEPARATOR).map((entry) =>
      expandPattern(entry, home),
    ),
    version: legacy.version || '1',
    restoreKeys: parseList(legacy.restoreKeys, LIST_SEPARATOR),
    readOnly: toBoolean(legacy.readOnly),
    minSize: parseSize(legacy.minSize),
    saveOnFailure: false,
    key: legacy.key || undefined,
  };
}

/**
 * Parses the caches input, a YAML list of groups.
 * @param raw - The YAML text.
 * @param taken - Names that are already in use.
 * @param home - The home directory.
 * @returns The valid groups and a warning for each one that was skipped.
 * @example
 * parseCaches('- name: rust\n  paths: [~/.cargo]', new Set());
 */
export function parseCaches(
  raw: string,
  taken: Set<string>,
  home?: string,
): ParsedGroups {
  if (raw.trim() === '') {
    return { groups: [], warnings: [] };
  }
  const yaml = readYaml(raw);
  if (!yaml.items) {
    return { groups: [], warnings: yaml.warning ? [yaml.warning] : [] };
  }
  return yaml.items.reduce<ParsedGroups>(
    (done, item, index) => {
      const known = new Set([...taken, ...done.groups.map((g) => g.name)]);
      const added = readGroup(item, index, known, taken, home);
      return {
        groups: added.group ? [...done.groups, added.group] : done.groups,
        warnings: [...done.warnings, ...added.warnings],
      };
    },
    { groups: [], warnings: [] },
  );
}

/**
 * Parses the YAML text of the caches input.
 * @param raw - The YAML text.
 * @returns The list items, or a warning when the text is not a YAML list.
 * @example
 * readYaml('- name: a');
 */
function readYaml(raw: string): YamlResult {
  try {
    const document: unknown = parse(raw);
    return Array.isArray(document)
      ? { items: document as unknown[] }
      : { warning: 'The caches input must be a YAML list of groups.' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { warning: `The caches input is not valid YAML: ${reason}` };
  }
}

/**
 * Picks a valid, unique name for a group.
 * @param given - The name as written.
 * @param known - Names that are already taken, including earlier groups.
 * @param legacy - Names that the legacy inputs took.
 * @returns The name to use, or a reason to skip the group.
 * @example
 * chooseName('rust', new Set(), new Set());
 */
function chooseName(
  given: string,
  known: Set<string>,
  legacy: Set<string>,
): NameChoice {
  const name = VALID_NAME.test(given) ? given : slugify(given);
  if (name === '') {
    return {
      warning:
        given === ''
          ? 'A cache group has no name; skipped.'
          : `Cache group "${given}" has an invalid name; skipped.`,
    };
  }
  if (legacy.has(name) && name === DEFAULT_GROUP) {
    const renamed = `${DEFAULT_GROUP}-caches`;
    return {
      name: renamed,
      warning: `Cache group "${DEFAULT_GROUP}" clashes with the group made by cache-paths; renamed to "${renamed}".`,
    };
  }
  if (known.has(name)) {
    return {
      warning: `Cache group "${name}" is defined twice; the later one was skipped.`,
    };
  }
  return { name };
}

/**
 * Reads one item of the caches list.
 * @param item - The parsed YAML item.
 * @param index - Its position in the list.
 * @param known - Names already taken.
 * @param legacy - Names the legacy inputs took.
 * @param home - The home directory.
 * @returns The group, when valid, and the warnings.
 * @example
 * readGroup({ name: 'a', paths: ['/x'] }, 0, new Set(), new Set());
 */
function readGroup(
  item: unknown,
  index: number,
  known: Set<string>,
  legacy: Set<string>,
  home?: string,
): GroupRead {
  const entry: Record<string, unknown> =
    typeof item === 'object' && item !== null
      ? Object.fromEntries(Object.entries(item))
      : {};
  const chosen = chooseName(toText(entry.name, ''), known, legacy);
  const warnings = chosen.warning
    ? [chosen.warning.replace('A cache group', `Cache group ${index + 1}`)]
    : [];
  if (chosen.name === undefined) {
    return { warnings };
  }
  return {
    warnings,
    group: {
      name: chosen.name,
      paths: toList(entry.paths).map((value) => expandPattern(value, home)),
      keyFiles: toList(entry['key-files']).map((value) =>
        expandPattern(value, home),
      ),
      version: toText(entry.version, '1'),
      restoreKeys: toList(entry['restore-keys']),
      readOnly: toBoolean(entry['read-only']),
      minSize: parseSize(toText(entry['min-size'], '')),
      saveOnFailure: toBoolean(entry['save-on-failure']),
    },
  };
}

/**
 * Collects the groups of a run: the legacy group first, then the caches input.
 * @param legacy - The cache-paths inputs.
 * @param caches - The caches input.
 * @param home - The home directory.
 * @returns The groups and the warnings.
 * @example
 * collectGroups(legacy, '', '/home/runner');
 */
export function collectGroups(
  legacy: LegacyInputs,
  caches: string,
  home?: string,
): ParsedGroups {
  const first = legacyGroup(legacy, home);
  const parsed = parseCaches(caches, new Set(first ? [first.name] : []), home);
  return {
    groups: first ? [first, ...parsed.groups] : parsed.groups,
    warnings: parsed.warnings,
  };
}

/**
 * Builds the primary key and the restore keys of a group.
 * With key files the key is `<name>-<OS>-<arch>-<hash>` and the restore key
 * is the same without the hash, so a changed file restores the closest older
 * cache. Without key files the key is `<name>-<OS>-<arch>-v<version>`, which
 * a version bump changes. A version other than 1 is also written before the
 * hash, so that bumping it starts a new cache.
 * @param group - The group.
 * @param runnerOs - The runner operating system, such as Linux.
 * @param runnerArch - The runner architecture, such as X64.
 * @param filesHash - The hash of the key files, or an empty string.
 * @returns The primary key and the restore-key prefixes.
 * @example
 * buildGroupKeys(group, 'Linux', 'X64', 'abc');
 */
export function buildGroupKeys(
  group: CacheGroup,
  runnerOs: string,
  runnerArch: string,
  filesHash: string,
): CacheKeys {
  const base = `${group.name}-${runnerOs}-${runnerArch}-`;
  const versioned = group.version === '1' ? base : `${base}v${group.version}-`;
  const hashed = filesHash !== '';
  const generated = hashed
    ? `${versioned}${filesHash.slice(0, 32)}`
    : `${base}v${group.version}`;
  const primary = group.key || generated;
  const automatic = hashed && !group.key ? [versioned] : [];
  const extra = group.restoreKeys.filter((entry) => entry !== primary);
  return { primary, restore: [...new Set([...automatic, ...extra])] };
}

/**
 * Lists the exclusions that keep one cache from holding what other groups
 * already cache. Every include pattern of every group becomes an exclusion,
 * so a directory is stored once, in the group that names it.
 * @param legacy - The cache-paths inputs of the groups to leave out.
 * @param caches - The caches input of the groups to leave out.
 * @param home - The home directory.
 * @returns Patterns that start with ! and have ~ expanded.
 * @example
 * claimedExclusions(legacy, '- name: go\n  paths: ~/.cache/go', '/home/runner');
 */
export function claimedExclusions(
  legacy: LegacyInputs,
  caches: string,
  home?: string,
): string[] {
  const { groups } = collectGroups(legacy, caches, home);
  const includes = groups.flatMap((group) =>
    group.paths.filter((entry) => !entry.startsWith('!')),
  );
  return Array.from(new Set(includes), (entry) => `!${entry}`);
}
