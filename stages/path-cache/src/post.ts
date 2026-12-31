/**
 * @file Save step of the path-cache stage. It saves the groups that save when
 * the job succeeds, unless the exact key was already restored.
 */
import { savePost } from './entry.js';

/* istanbul ignore next */
// noinspection JSUnusedGlobalSymbols
// eslint-disable-next-line unicorn/prefer-top-level-await -- CJS bundle output rejects top-level await
export default (async () => {
  await savePost((group) => !group.saveOnFailure);
})();
