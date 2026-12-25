/**
 * @file Tests for the helpers in stages/path-cache/src/library.ts.
 */
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  anchorGlob,
  buildKeys,
  existingDirectories,
  expandHome,
  hashKeyFiles,
  parseList,
} from '../../../stages/path-cache/src/library.js';

const COMMA_OR_LINE = /[\n,]+/u;
const KEY_FORMAT = /^path-cache-Linux-[0-9a-f]{8}-f{32}$/u;
const STATIC_SUFFIX = /-static$/u;
const SHA256 = /^[0-9a-f]{64}$/u;

describe('parseList()', () => {
  test('splits on new lines, trims, drops blanks and duplicates', () => {
    expect(parseList(' ~/.gradle \r\n\n~/.m2/repository\n~/.gradle')).toEqual([
      '~/.gradle',
      '~/.m2/repository',
    ]);
  });

  test('splits on commas and new lines with a custom separator', () => {
    expect(
      parseList(
        '**/pom.xml, **/build.gradle*\n gradle.properties',
        COMMA_OR_LINE,
      ),
    ).toEqual(['**/pom.xml', '**/build.gradle*', 'gradle.properties']);
  });

  test('returns an empty list for an empty input', () => {
    expect(parseList('  \n ')).toEqual([]);
  });
});

describe('anchorGlob()', () => {
  test('anchors relative globs and keeps the exclusion mark', () => {
    expect(anchorGlob('**/pom.xml', '/w')).toBe('/w/**/pom.xml');
    expect(anchorGlob('!**/target/**', '/w')).toBe('!/w/**/target/**');
  });

  test('leaves absolute globs alone', () => {
    expect(anchorGlob('/etc/x', '/w')).toBe('/etc/x');
  });
});

describe('expandHome()', () => {
  test('expands a bare ~', () => {
    expect(expandHome('~', '/home/runner')).toBe('/home/runner');
  });

  test('expands a leading ~/', () => {
    expect(expandHome('~/.gradle', '/home/runner')).toBe(
      path.join('/home/runner', '.gradle'),
    );
  });

  test('leaves other paths alone', () => {
    expect(expandHome('/opt/cache', '/home/runner')).toBe('/opt/cache');
    expect(expandHome('a/~/b', '/home/runner')).toBe('a/~/b');
  });

  test('defaults to the real home directory', () => {
    expect(expandHome('~/x')).toBe(path.join(os.homedir(), 'x'));
  });
});

describe('buildKeys()', () => {
  test('puts the OS, the path hash and the file hash in the key', () => {
    const keys = buildKeys('Linux', ['/a'], 'f'.repeat(64));
    expect(keys.primary).toMatch(KEY_FORMAT);
  });

  test('falls back to the same prefix without the file hash', () => {
    const keys = buildKeys('Linux', ['/a'], 'abc');
    expect(keys.restore).toEqual([keys.primary.slice(0, -'abc'.length)]);
  });

  test('uses a static suffix when there is no file hash', () => {
    expect(buildKeys('macOS', ['/a'], '').primary).toMatch(STATIC_SUFFIX);
  });

  test('differs per path list and ignores path order', () => {
    const one = buildKeys('Linux', ['/a'], 'x').primary;
    const two = buildKeys('Linux', ['/a', '/b'], 'x').primary;
    const swapped = buildKeys('Linux', ['/b', '/a'], 'x').primary;
    expect(one).not.toBe(two);
    expect(two).toBe(swapped);
  });

  test('differs per runner OS', () => {
    expect(buildKeys('Linux', ['/a'], 'x').primary).not.toBe(
      buildKeys('Windows', ['/a'], 'x').primary,
    );
  });
});

describe('with files on disk', () => {
  let dir = '';

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'path-cache-')));
    await writeFile(path.join(dir, 'pom.xml'), '<project/>');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('hashKeyFiles() hashes matching files and changes with content', async () => {
    const first = await hashKeyFiles(['pom.xml'], dir);
    await writeFile(path.join(dir, 'pom.xml'), '<project>x</project>');
    const second = await hashKeyFiles(['pom.xml'], dir);
    expect(first).toMatch(SHA256);
    expect(second).not.toBe(first);
  });

  test('hashKeyFiles() returns an empty string without globs or matches', async () => {
    expect(await hashKeyFiles([], dir)).toBe('');
    expect(await hashKeyFiles(['nothing-here.xml'], dir)).toBe('');
  });

  test('existingDirectories() keeps only directories that exist', async () => {
    const missing = path.join(dir, 'missing');
    const file = path.join(dir, 'pom.xml');
    expect(await existingDirectories([dir, missing, file])).toEqual([dir]);
  });
});
