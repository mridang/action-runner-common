/**
 * @file Restore step of the path-cache stage. It works out the cache keys of
 * every group and restores them.
 */
import { restoreMain } from './entry.js';

/* istanbul ignore next */
// noinspection JSUnusedGlobalSymbols
// eslint-disable-next-line unicorn/prefer-top-level-await -- CJS bundle output rejects top-level await
export default (async () => {
  await restoreMain();
})();
