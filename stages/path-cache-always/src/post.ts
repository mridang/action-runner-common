/**
 * @file Save step of the path-cache-always stage. It runs whether the job
 * succeeded or failed and saves the groups that set save-on-failure.
 */
import { savePost } from '../../path-cache/src/entry.js';

/* istanbul ignore next */
// noinspection JSUnusedGlobalSymbols
// eslint-disable-next-line unicorn/prefer-top-level-await -- CJS bundle output rejects top-level await
export default (async () => {
  await savePost((group) => group.saveOnFailure);
})();
