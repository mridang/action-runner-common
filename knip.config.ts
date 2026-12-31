/**
 * @file Knip configuration that declares the stage entrypoints.
 */
export default {
  entry: [
    'stages/docker-cache/src/main.ts',
    'stages/docker-cache/src/post.ts',
    'stages/path-cache/src/main.ts',
    'stages/path-cache/src/post.ts',
    'stages/path-cache-always/src/main.ts',
    'stages/path-cache-always/src/post.ts',
  ],
  ignoreDependencies: [/^@semantic-release\//u, 'semantic-release-major-tag'],
};
