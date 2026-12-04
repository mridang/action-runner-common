import { fileURLToPath } from 'node:url';
import { includeIgnoreFile } from '@eslint/compat';
import mridangPlugin from '@mridang/eslint-defaults';

export default [
  includeIgnoreFile(fileURLToPath(new URL('.gitignore', import.meta.url))),
  ...mridangPlugin.configs.recommended,
  {
    // eslint-plugin-sonarjs 4.2.3 applies this rule to every file, including
    // source and config files, so it is turned off for the whole project.
    rules: { 'sonarjs/no-empty-test-file': 'off' },
  },
];
