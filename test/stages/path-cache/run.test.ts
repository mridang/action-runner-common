/**
 * @file Tests for the restore and save logic in stages/path-cache/src/run.ts,
 * with a fake cache service.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  restoreGroups,
  saveGroups,
} from '../../../stages/path-cache/src/run.js';
import type {
  CacheApi,
  Logger,
  RestoredGroup,
} from '../../../stages/path-cache/src/run.js';
import type { CacheGroup } from '../../../stages/path-cache/src/groups.js';

/** Records what the fake cache service saw. */
interface Fake {
  api: CacheApi;
  restored: { paths: string[]; key: string; restoreKeys?: string[] }[];
  saved: { paths: string[]; key: string }[];
  infos: string[];
  warnings: string[];
  log: Logger;
}

/**
 * Makes a fake cache service.
 * @param options - What the fake restore returns and the fake save returns.
 * @returns The fake and its records.
 */
function fake(
  options: {
    hit?: (key: string, restoreKeys?: string[]) => string | undefined;
    saveId?: number;
    throwOn?: 'restore' | 'save';
  } = {},
): Fake {
  const state: Fake = {
    restored: [],
    saved: [],
    infos: [],
    warnings: [],
    api: {
      restoreCache: async (paths, key, restoreKeys) => {
        if (options.throwOn === 'restore') {
          throw new Error('boom');
        }
        state.restored.push({ paths, key, restoreKeys });
        return options.hit?.(key, restoreKeys);
      },
      saveCache: async (paths, key) => {
        if (options.throwOn === 'save') {
          throw new Error('reserve failed');
        }
        state.saved.push({ paths, key });
        return options.saveId ?? 7;
      },
    },
    log: {
      info: (message) => state.infos.push(message),
      warning: (message) => state.warnings.push(message),
    },
  };
  return state;
}

const ENV = { os: 'Linux', arch: 'X64', workspace: os.tmpdir() };

// eslint-disable-next-line sonarjs/max-lines-per-function -- one suite shares the directory fixture
describe('with a directory on disk', () => {
  let dir = '';
  let small = '';
  let empty = '';
  let big = '';

  /**
   * Makes a group.
   * @param extra - Fields to override.
   * @returns The group.
   */
  function group(extra: Partial<CacheGroup> = {}): CacheGroup {
    return {
      name: 'g',
      paths: [big, small, path.join(dir, 'missing')],
      keyFiles: [],
      version: '1',
      restoreKeys: [],
      readOnly: false,
      minSize: 0,
      saveOnFailure: false,
      ...extra,
    };
  }

  /**
   * Restores a group with a miss, so that it is ready to save.
   * @param target - The group.
   * @returns The restored group.
   */
  function missed(target: CacheGroup): RestoredGroup {
    return { ...target, primary: 'g-Linux-X64-v1', status: 'miss' };
  }

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'run-cache-')));
    big = path.join(dir, 'big');
    small = path.join(dir, 'small');
    empty = path.join(dir, 'empty');
    await mkdir(big);
    await mkdir(small);
    await mkdir(empty);
    await writeFile(path.join(big, 'f'), 'x'.repeat(2000));
    await writeFile(path.join(small, 'f'), 'y');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('restore and save use the identical path list, missing paths included', async () => {
    const service = fake();
    const [restored] = await restoreGroups(
      [group()],
      ENV,
      service.api,
      service.log,
    );
    await saveGroups([restored], () => true, service.api, service.log);
    expect(service.restored[0].paths).toEqual(group().paths);
    expect(service.saved[0].paths).toEqual(service.restored[0].paths);
    expect(service.saved[0].key).toBe(service.restored[0].key);
  });

  test('reports exact, partial and miss', async () => {
    const exact = fake({ hit: (key) => key });
    const partial = fake({ hit: (_key, keys) => keys?.[0] ?? 'x' });
    const miss = fake();
    const withKeys = group({ restoreKeys: ['g-old-'] });
    const [one] = await restoreGroups([group()], ENV, exact.api, exact.log);
    expect(one.status).toBe('exact');
    const [two] = await restoreGroups(
      [withKeys],
      ENV,
      partial.api,
      partial.log,
    );
    expect(two.status).toBe('partial');
    const [three] = await restoreGroups([group()], ENV, miss.api, miss.log);
    expect(three.status).toBe('miss');
  });

  test('an exact hit saves nothing', async () => {
    const service = fake({ hit: (key) => key });
    const restored = await restoreGroups(
      [group()],
      ENV,
      service.api,
      service.log,
    );
    const results = await saveGroups(
      restored,
      () => true,
      service.api,
      service.log,
    );
    expect(service.saved).toEqual([]);
    expect(results[0].outcome).toBe('skipped (exact hit)');
  });

  test('a partial hit saves under the new exact key', async () => {
    const service = fake({ hit: (_key, keys) => keys?.[0] ?? 'x' });
    const restored = await restoreGroups(
      [group({ restoreKeys: ['g-old-'] })],
      ENV,
      service.api,
      service.log,
    );
    await saveGroups(restored, () => true, service.api, service.log);
    expect(service.saved).toHaveLength(1);
  });

  test('saveCache returning -1 is a warning, never "Cache saved"', async () => {
    const service = fake({ saveId: -1 });
    const results = await saveGroups(
      [missed(group())],
      () => true,
      service.api,
      service.log,
    );
    expect(results[0].saved).toBe(false);
    expect(service.warnings.join('\n')).toContain('g-Linux-X64-v1');
    expect(service.infos.join('\n')).not.toContain('Cache saved');
  });

  test('a saved cache is logged with its id', async () => {
    const service = fake({ saveId: 42 });
    const results = await saveGroups(
      [missed(group())],
      () => true,
      service.api,
      service.log,
    );
    expect(results[0].saved).toBe(true);
    expect(service.infos.join('\n')).toContain('Cache saved (id=42)');
  });

  test('read-only groups restore but never save', async () => {
    const service = fake();
    const results = await saveGroups(
      [missed(group({ readOnly: true }))],
      () => true,
      service.api,
      service.log,
    );
    expect(service.saved).toEqual([]);
    expect(results[0].outcome).toContain('read-only');
  });

  test('a group with nothing on disk is skipped with a note', async () => {
    const service = fake();
    const results = await saveGroups(
      [missed(group({ paths: [path.join(dir, 'missing')] }))],
      () => true,
      service.api,
      service.log,
    );
    expect(service.saved).toEqual([]);
    expect(results[0].outcome).toBe('skipped (nothing to save)');
    expect(service.infos.join('\n')).toContain('[g]');
  });

  test('the stub guard skips a cache below min-size and saves one above', async () => {
    const service = fake();
    const stub = await saveGroups(
      [missed(group({ paths: [small], minSize: 1000 }))],
      () => true,
      service.api,
      service.log,
    );
    expect(service.saved).toEqual([]);
    expect(stub[0].outcome).toBe('skipped (below min-size)');
    await saveGroups(
      [missed(group({ paths: [big], minSize: 1000 }))],
      () => true,
      service.api,
      service.log,
    );
    expect(service.saved).toHaveLength(1);
  });

  test('save-on-failure groups are handled only by the step that picks them', async () => {
    const service = fake();
    const groups = [
      missed(group({ name: 'a', saveOnFailure: false })),
      missed(group({ name: 'b', saveOnFailure: true })),
    ];
    const onSuccess = await saveGroups(
      groups,
      (entry) => !entry.saveOnFailure,
      service.api,
      service.log,
    );
    const always = await saveGroups(
      groups,
      (entry) => entry.saveOnFailure,
      service.api,
      service.log,
    );
    expect(onSuccess.map((entry) => entry.name)).toEqual(['a']);
    expect(always.map((entry) => entry.name)).toEqual(['b']);
  });

  test('cache errors are warnings and one bad group does not stop the next', async () => {
    const restoring = fake({ throwOn: 'restore' });
    const restored = await restoreGroups(
      [group({ name: 'a' }), group({ name: 'b' })],
      ENV,
      restoring.api,
      restoring.log,
    );
    expect(restored.map((entry) => entry.status)).toEqual(['miss', 'miss']);
    expect(restoring.warnings).toHaveLength(2);
    const saving = fake({ throwOn: 'save' });
    const results = await saveGroups(
      [missed(group({ name: 'a' })), missed(group({ name: 'b' }))],
      () => true,
      saving.api,
      saving.log,
    );
    expect(results).toHaveLength(2);
    expect(saving.warnings).toHaveLength(2);
  });

  test('a group without paths is skipped', async () => {
    const service = fake();
    const restored = await restoreGroups(
      [group({ paths: [] })],
      ENV,
      service.api,
      service.log,
    );
    expect(service.restored).toEqual([]);
    expect(restored[0].status).toBe('miss');
  });
});
