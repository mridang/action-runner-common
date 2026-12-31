/**
 * @file Tests for the helpers in stages/path-cache/src/library.ts.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  anchorGlob,
  expandHome,
  expandPattern,
  expandPatterns,
  hashKeyFiles,
  parseList,
  parseSize,
  slugify,
  totalSize,
} from '../../../stages/path-cache/src/library.js';

const COMMA_OR_LINE = /[\n,]+/u;
const PATH_ORDER = new Intl.Collator('en');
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

describe('expandPattern()', () => {
  test('expands ~ in includes and excludes', () => {
    expect(expandPattern('~/.cache', '/h')).toBe(path.join('/h', '.cache'));
    expect(expandPattern('!~/.cache/go-build', '/h')).toBe(
      `!${path.join('/h', '.cache', 'go-build')}`,
    );
  });

  test('leaves globs alone', () => {
    expect(expandPattern('/a/**/b', '/h')).toBe('/a/**/b');
  });
});

describe('parseSize()', () => {
  test('reads bytes and units', () => {
    expect(parseSize('1048576')).toBe(1_048_576);
    expect(parseSize('1MiB')).toBe(1_048_576);
    expect(parseSize('2 kb')).toBe(2048);
    expect(parseSize('1.5g')).toBe(1_610_612_736);
  });

  test('treats empty or invalid text as no minimum', () => {
    expect(parseSize('')).toBe(0);
    expect(parseSize('big')).toBe(0);
  });
});

describe('slugify()', () => {
  test('replaces unsafe characters with a dash', () => {
    expect(slugify('CI — Build & Test')).toBe('CI-Build-Test');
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

  test('expandPatterns() matches a bare directory and its contents', async () => {
    const sub = path.join(dir, 'cache');
    await mkdir(path.join(sub, 'a'), { recursive: true });
    await writeFile(path.join(sub, 'a', 'x.bin'), 'x');
    const matched = await expandPatterns([sub]);
    expect(matched).toContain(path.join(sub, 'a', 'x.bin'));
  });

  test('expandPatterns() supports * and ** globs', async () => {
    const sub = path.join(dir, 'globs');
    await mkdir(path.join(sub, 'deep', 'er'), { recursive: true });
    await writeFile(path.join(sub, 'one.jar'), '1');
    await writeFile(path.join(sub, 'deep', 'er', 'two.jar'), '2');
    await writeFile(path.join(sub, 'deep', 'er', 'two.txt'), '3');
    const matched = await expandPatterns([`${sub}/**/*.jar`]);
    expect(matched.toSorted(PATH_ORDER.compare)).toEqual([
      path.join(sub, 'deep', 'er', 'two.jar'),
      path.join(sub, 'one.jar'),
    ]);
  });

  test('expandPatterns() applies ! excludes in order', async () => {
    const sub = path.join(dir, 'excl');
    await mkdir(path.join(sub, 'keep'), { recursive: true });
    await mkdir(path.join(sub, 'doc'), { recursive: true });
    await writeFile(path.join(sub, 'keep', 'k.txt'), 'k');
    await writeFile(path.join(sub, 'doc', 'd.txt'), 'd');
    const matched = await expandPatterns([sub, `!${sub}/doc`]);
    expect(matched).toContain(path.join(sub, 'keep', 'k.txt'));
    expect(matched.some((entry) => entry.includes(`${path.sep}doc`))).toBe(
      false,
    );
  });

  test('expandPatterns() is empty for a missing path or only excludes', async () => {
    expect(await expandPatterns([path.join(dir, 'missing')])).toEqual([]);
    expect(await expandPatterns([`!${dir}`])).toEqual([]);
  });

  test('hashKeyFiles() honours a ! exclude', async () => {
    await writeFile(path.join(dir, 'a.lock'), 'a');
    await writeFile(path.join(dir, 'b.lock'), 'b');
    const both = await hashKeyFiles(['*.lock'], dir);
    const one = await hashKeyFiles(['*.lock', '!b.lock'], dir);
    const only = await hashKeyFiles(['a.lock'], dir);
    expect(one).not.toBe(both);
    expect(one).toBe(only);
  });

  test('totalSize() adds up regular files only', async () => {
    const sub = path.join(dir, 'size');
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, 'a'), '12345');
    await writeFile(path.join(sub, 'b'), '123');
    const matched = await expandPatterns([sub]);
    expect(await totalSize(matched)).toBe(8);
    expect(await totalSize([path.join(sub, 'gone')])).toBe(0);
  });
});

describe('expandPatterns() with an exclusion for another group', () => {
  test('leaves out a directory that another group claims', async () => {
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'claimed-')),
    );
    await mkdir(path.join(root, 'go', 'mod'), { recursive: true });
    await mkdir(path.join(root, 'tool'), { recursive: true });
    await writeFile(path.join(root, 'go', 'mod', 'a.txt'), 'a');
    await writeFile(path.join(root, 'tool', 'b.txt'), 'b');
    const matched = await expandPatterns([root, `!${root}/go*`]);
    await rm(root, { recursive: true, force: true });
    expect(matched).toContain(path.join(root, 'tool', 'b.txt'));
    expect(matched.some((entry) => entry.includes(`${path.sep}go`))).toBe(
      false,
    );
  });
});
