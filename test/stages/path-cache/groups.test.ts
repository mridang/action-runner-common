/**
 * @file Tests for the cache groups in stages/path-cache/src/groups.ts.
 */
import { describe, expect, test } from '@jest/globals';
import {
  buildGroupKeys,
  claimedExclusions,
  collectGroups,
  legacyGroup,
  parseCaches,
} from '../../../stages/path-cache/src/groups.js';
import type {
  CacheGroup,
  LegacyInputs,
} from '../../../stages/path-cache/src/groups.js';

const HOME = '/home/runner';
const HASH = 'a'.repeat(64);

const NO_LEGACY: LegacyInputs = {
  name: 'default',
  paths: '',
  keyFiles: '',
  readOnly: 'false',
  key: '',
  restoreKeys: '',
  version: '1',
  minSize: '',
};

/**
 * Makes a group with defaults.
 * @param extra - Fields to override.
 * @returns The group.
 */
function group(extra: Partial<CacheGroup> = {}): CacheGroup {
  return {
    name: 'rust',
    paths: ['/p'],
    keyFiles: [],
    version: '1',
    restoreKeys: [],
    readOnly: false,
    minSize: 0,
    saveOnFailure: false,
    ...extra,
  };
}

describe('legacyGroup()', () => {
  test('maps cache-paths, cache-key-files and read-only to one group', () => {
    expect(
      legacyGroup(
        {
          ...NO_LEGACY,
          paths: '~/.gradle\n!~/.gradle/tmp',
          keyFiles: '**/pom.xml, !**/target/**',
          readOnly: 'true',
        },
        HOME,
      ),
    ).toEqual({
      name: 'default',
      paths: [`${HOME}/.gradle`, `!${HOME}/.gradle/tmp`],
      keyFiles: ['**/pom.xml', '!**/target/**'],
      version: '1',
      restoreKeys: [],
      readOnly: true,
      minSize: 0,
      saveOnFailure: false,
    });
  });

  test('is absent without paths', () => {
    expect(legacyGroup(NO_LEGACY, HOME)).toBeUndefined();
  });
});

describe('parseCaches()', () => {
  const yaml = `
- name: rust
  paths:
    - ~/.cache/openapi-gen/rust
    - '!~/.cache/openapi-gen/rust/target/doc'
  key-files:
    - src/**/*cargo*.mustache
- name: tools
  paths: [~/.npm]
  version: 2
  read-only: true
  min-size: 10KB
  save-on-failure: true
  restore-keys: [tools-old-]
`;

  test('reads every field and expands ~', () => {
    const { groups, warnings } = parseCaches(yaml, new Set(), HOME);
    expect(warnings).toEqual([]);
    expect(groups[0]).toEqual(
      group({
        name: 'rust',
        paths: [
          `${HOME}/.cache/openapi-gen/rust`,
          `!${HOME}/.cache/openapi-gen/rust/target/doc`,
        ],
        keyFiles: ['src/**/*cargo*.mustache'],
      }),
    );
    expect(groups[1]).toEqual(
      group({
        name: 'tools',
        paths: [`${HOME}/.npm`],
        version: '2',
        readOnly: true,
        minSize: 10_240,
        saveOnFailure: true,
        restoreKeys: ['tools-old-'],
      }),
    );
  });

  test('defaults save-on-failure to false, version to 1', () => {
    const { groups } = parseCaches('- name: a\n  paths: [/x]', new Set());
    expect(groups[0].saveOnFailure).toBe(false);
    expect(groups[0].version).toBe('1');
    expect(groups[0].minSize).toBe(0);
    expect(groups[0].readOnly).toBe(false);
  });

  test('skips a group without a name or with a repeated name', () => {
    const { groups, warnings } = parseCaches(
      '- paths: [/x]\n- name: a\n- name: a',
      new Set(),
    );
    expect(groups.map((entry) => entry.name)).toEqual(['a']);
    expect(warnings).toHaveLength(2);
  });

  test('renames a user group that clashes with the legacy default group', () => {
    const { groups, warnings } = parseCaches(
      '- name: default\n  paths: [/x]',
      new Set(['default']),
    );
    expect(groups[0].name).toBe('default-caches');
    expect(warnings[0]).toContain('renamed');
  });

  test('keeps a user group named default when there is no legacy group', () => {
    const { groups, warnings } = parseCaches(
      '- name: default\n  paths: [/x]',
      new Set(),
    );
    expect(groups[0].name).toBe('default');
    expect(warnings).toEqual([]);
  });

  test('warns instead of throwing on invalid YAML or a non-list', () => {
    expect(parseCaches('a: [', new Set()).warnings).toHaveLength(1);
    expect(parseCaches('name: a', new Set()).warnings).toHaveLength(1);
    expect(parseCaches('  ', new Set())).toEqual({ groups: [], warnings: [] });
  });
});

describe('collectGroups()', () => {
  test('puts the legacy group first', () => {
    const { groups } = collectGroups(
      { ...NO_LEGACY, paths: '/a' },
      '- name: b\n  paths: [/b]',
      HOME,
    );
    expect(groups.map((entry) => entry.name)).toEqual(['default', 'b']);
  });
});

describe('buildGroupKeys()', () => {
  test('hashes the key files into <name>-<OS>-<arch>-<hash>', () => {
    const keys = buildGroupKeys(group(), 'Linux', 'X64', HASH);
    expect(keys.primary).toBe(`rust-Linux-X64-${'a'.repeat(32)}`);
    expect(keys.restore).toEqual(['rust-Linux-X64-']);
  });

  test('uses <name>-<OS>-<arch>-v<version> without key files', () => {
    expect(buildGroupKeys(group(), 'Linux', 'ARM64', '').primary).toBe(
      'rust-Linux-ARM64-v1',
    );
    expect(
      buildGroupKeys(group({ version: '3' }), 'Linux', 'X64', '').primary,
    ).toBe('rust-Linux-X64-v3');
  });

  test('a version bump changes the key with key files too', () => {
    const one = buildGroupKeys(group(), 'Linux', 'X64', HASH);
    const two = buildGroupKeys(group({ version: '2' }), 'Linux', 'X64', HASH);
    expect(two.primary).not.toBe(one.primary);
    expect(two.restore).toEqual(['rust-Linux-X64-v2-']);
  });

  test('appends the restore keys of the group', () => {
    const keys = buildGroupKeys(
      group({ restoreKeys: ['old-'] }),
      'Linux',
      'X64',
      HASH,
    );
    expect(keys.restore).toEqual(['rust-Linux-X64-', 'old-']);
  });

  test('uses a key override as is, for the generic cache', () => {
    const keys = buildGroupKeys(
      group({
        name: 'generic',
        key: 'generic-wf-job-Linux-X64-2026-W01',
        restoreKeys: ['generic-wf-job-Linux-X64-'],
      }),
      'Linux',
      'X64',
      '',
    );
    expect(keys.primary).toBe('generic-wf-job-Linux-X64-2026-W01');
    expect(keys.restore).toEqual(['generic-wf-job-Linux-X64-']);
  });

  test('is the same on every call', () => {
    expect(buildGroupKeys(group(), 'Linux', 'X64', HASH)).toEqual(
      buildGroupKeys(group(), 'Linux', 'X64', HASH),
    );
  });
});

describe('claimedExclusions()', () => {
  const legacy = {
    name: 'default',
    paths: '',
    keyFiles: '',
    readOnly: 'false',
    key: '',
    restoreKeys: '',
    version: '1',
    minSize: '',
  };

  test('turns every include of every group into an exclusion', () => {
    const caches = [
      '- name: go',
      '  paths:',
      '    - ~/.cache/openapi-gen/go*',
      '- name: rust',
      '  paths: [~/.cache/openapi-gen/rust, "!~/.cache/openapi-gen/rust/doc"]',
    ].join('\n');
    expect(claimedExclusions(legacy, caches, '/home/runner')).toEqual([
      '!/home/runner/.cache/openapi-gen/go*',
      '!/home/runner/.cache/openapi-gen/rust',
    ]);
  });

  test('includes the paths of the legacy group', () => {
    expect(
      claimedExclusions(
        { ...legacy, paths: '~/.gradle/caches' },
        '',
        '/home/runner',
      ),
    ).toEqual(['!/home/runner/.gradle/caches']);
  });

  test('gives nothing when no group is declared', () => {
    expect(claimedExclusions(legacy, '', '/home/runner')).toEqual([]);
  });
});
