/**
 * @file Pre step of the path-cache-always stage. It records the groups that
 * the path-cache stage restored.
 */
import { handOverMain } from '../../path-cache/src/entry.js';

/* istanbul ignore next */
// noinspection JSUnusedGlobalSymbols
handOverMain();

export default true;
